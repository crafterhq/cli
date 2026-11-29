import { afterEach, describe, expect, it } from 'vitest';
import * as http from 'http';
import { AddressInfo } from 'net';
import {
    downstreamHeaders,
    extractDevErrors,
    formatDevError,
    rewriteLocation,
    rewriteSetCookie,
    startDevProxy,
    upstreamHeaders,
    upstreamPath,
} from '../src/dev/proxy';
import { HOT_RELOAD_SCRIPT_PATH, injectHotReload } from '../src/dev/hot-reload';

describe('proxy headers', () => {
    it('adds crafter_dev_rev to the request path and drops a client-supplied preview_token', () => {
        expect(upstreamPath('/products/x?a=1&preview_token=evil&crafter_dev_rev=1', 14)).toBe('/products/x?a=1&crafter_dev_rev=14');
    });

    it('preview token and rev go in headers, host is the store\'s, compression is off', () => {
        const h = upstreamHeaders(
            { host: '127.0.0.1:9292', 'accept-encoding': 'gzip', connection: 'keep-alive', 'x-crafter-preview': 'client-supplied', origin: 'http://127.0.0.1:9292', cookie: 'a=1' },
            { storeUrl: 'https://ornek.example', token: 'v2.tok', rev: 7, localOrigin: 'http://127.0.0.1:9292' },
        );
        expect(h.host).toBe('ornek.example');
        expect(h['x-crafter-preview']).toBe('v2.tok');
        expect(h['x-crafter-dev-rev']).toBe('7');
        expect(h['accept-encoding']).toBe('identity');
        expect(h.origin).toBe('https://ornek.example');
        expect(h.cookie).toBe('a=1');
        expect(h.connection).toBeUndefined();
    });

    it('Domain is stripped from Set-Cookie, other attributes stay', () => {
        expect(rewriteSetCookie('sid=1; Domain=.ornek.example; Path=/; HttpOnly; Secure')).toBe('sid=1; Path=/; HttpOnly; Secure');
        expect(rewriteSetCookie('sid=1; domain=ornek.example')).toBe('sid=1');
    });

    it('redirects to the store become local (relative); other hosts are unchanged', () => {
        expect(rewriteLocation('https://ornek.example/auth?next=%2F&preview_token=x&crafter_dev_rev=3', 'https://ornek.example')).toBe('/auth?next=%2F');
        expect(rewriteLocation('/account', 'https://ornek.example')).toBe('/account');
        expect(rewriteLocation('https://discord.com/oauth2', 'https://ornek.example')).toBe('https://discord.com/oauth2');
    });

    it('cookies and redirects are rewritten in response headers; length is dropped if the body changed', () => {
        const h = downstreamHeaders({ 'set-cookie': ['a=1; Domain=ornek.example'], location: 'https://ornek.example/x', 'content-length': '10', 'transfer-encoding': 'chunked' }, 'https://ornek.example', true);
        expect(h['set-cookie']).toEqual(['a=1']);
        expect(h.location).toBe('/x');
        expect(h['content-length']).toBeUndefined();
        expect(h['transfer-encoding']).toBeUndefined();
    });

    it('reads the JSON from the storefront dev error overlay', () => {
        const page = `<html><script type="application/json" id="crafter-dev-error">{"success":false,"type":"liquid_render_error","error":{"file":"sections/hero.liquid","line":12,"column":5,"message":"bad"}}</script></html>`;
        const [e] = extractDevErrors(page);
        expect(formatDevError(e)).toBe('sections/hero.liquid:12:5 bad');
        const sections = `<script type="application/json" id="crafter-dev-errors">[{"file":"sections/a.liquid","line":1,"column":2,"message":"x","sectionId":"a","sectionType":"hero"}]</script>`;
        expect(extractDevErrors(sections)).toHaveLength(1);
        expect(extractDevErrors('<html></html>')).toEqual([]);
    });

    it('the hot reload script is injected before </body>', () => {
        expect(injectHotReload('<body>x</body>')).toBe(`<body>x<script src="${HOT_RELOAD_SCRIPT_PATH}" defer></script></body>`);
    });
});

describe('proxy server (with a local fake store)', () => {
    const servers: http.Server[] = [];
    afterEach(() => servers.forEach((s) => s.close()));

    it('adds headers, refreshes the token and retries once on 401, injects the script into HTML', async () => {
        const seen: http.IncomingHttpHeaders[] = [];
        const urls: string[] = [];
        const upstream = http.createServer((req, res) => {
            seen.push(req.headers);
            urls.push(req.url ?? '');
            if (req.headers['x-crafter-preview'] === 'old') {
                res.writeHead(401, { 'content-type': 'text/plain' });
                return res.end('expired');
            }
            res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'sid=1; Domain=ornek.example; Path=/' });
            res.end('<html><body>ok</body></html>');
        });
        servers.push(upstream);
        await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
        const state = { storeUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`, token: 'old', rev: 5 };
        const proxy = await startDevProxy({
            port: 0,
            state: () => state,
            onUnauthorized: async () => {
                state.token = 'new';
                return true;
            },
        });
        try {
            const body = await new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((resolve, reject) => {
                http.get(`${proxy.url}/?q=1`, (res) => {
                    let text = '';
                    res.on('data', (c) => (text += c));
                    res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
                }).on('error', reject);
            });
            expect(body.status).toBe(200);
            expect(seen.map((h) => h['x-crafter-preview'])).toEqual(['old', 'new']);
            expect(seen[1]['x-crafter-dev-rev']).toBe('5');
            expect(urls[1]).toBe('/?q=1&crafter_dev_rev=5');
            expect(body.headers['set-cookie']).toEqual(['sid=1; Path=/']);
            expect(body.text).toContain(HOT_RELOAD_SCRIPT_PATH);
        } finally {
            await proxy.close();
        }
    });
});
