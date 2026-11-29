import * as http from 'http';
import * as https from 'https';
import { AddressInfo } from 'net';
import { URL } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { HOT_RELOAD_CLIENT, HOT_RELOAD_SCRIPT_PATH, HOT_RELOAD_WS_PATH, HotReloadMessage, injectHotReload } from './hot-reload';

/**
 * localhost proxy (contract section 5): forwards requests to the store URL.
 * - Adds the `x-crafter-preview: <token>` and `x-crafter-dev-rev: <rev>` headers and `?crafter_dev_rev=<rev>` (to bypass
 *   the CDN). rev is always the last rev known from the server; the storefront renders the page with its own rev.
 * - Strips the Domain attribute from Set-Cookie and rewrites absolute redirects to the store to the local address.
 * - Injects the hot reload script into HTML responses.
 */

export const PREVIEW_HEADER = 'x-crafter-preview';
export const DEV_REV_HEADER = 'x-crafter-dev-rev';
export const DEV_REV_PARAM = 'crafter_dev_rev';
export const PREVIEW_PARAM = 'preview_token';
export const DEV_ERRORS_HEADER = 'x-crafter-dev-errors';

const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-connection'];

export function upstreamPath(reqUrl: string, rev: number): string {
    const url = new URL(reqUrl || '/', 'http://local');
    // Preview params from the client are ignored: the token only goes in the header, rev only comes from the server
    url.searchParams.delete(PREVIEW_PARAM);
    url.searchParams.set(DEV_REV_PARAM, String(rev));
    return url.pathname + url.search;
}

export function upstreamHeaders(
    incoming: http.IncomingHttpHeaders,
    o: { storeUrl: string; token: string; rev: number; localOrigin?: string },
): http.OutgoingHttpHeaders {
    const store = new URL(o.storeUrl);
    const out: http.OutgoingHttpHeaders = {};
    for (const [key, value] of Object.entries(incoming)) {
        const k = key.toLowerCase();
        if (value === undefined || HOP_BY_HOP.includes(k)) continue;
        if (k === 'host' || k === 'accept-encoding' || k === PREVIEW_HEADER || k === DEV_REV_HEADER) continue;
        out[k] = value;
    }
    out.host = store.host;
    // Request an uncompressed response so the script can be injected into HTML (local connection)
    out['accept-encoding'] = 'identity';
    for (const k of ['origin', 'referer']) {
        const v = out[k];
        if (typeof v === 'string' && o.localOrigin && v.startsWith(o.localOrigin)) out[k] = store.origin + v.slice(o.localOrigin.length);
    }
    out[PREVIEW_HEADER] = o.token;
    out[DEV_REV_HEADER] = String(o.rev);
    return out;
}

/** Strips the Domain attribute from Set-Cookie (so the cookie is set on localhost) */
export function rewriteSetCookie(value: string): string {
    return value
        .split(';')
        .filter((part) => !/^\s*domain\s*=/i.test(part))
        .join(';');
}

/** Makes absolute redirects to the store relative and strips preview params. Other hosts are left unchanged. */
export function rewriteLocation(location: string, storeUrl: string): string {
    let url: URL;
    try {
        url = new URL(location, storeUrl);
    } catch {
        return location;
    }
    const store = new URL(storeUrl);
    const isAbsolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(location) || location.startsWith('//');
    if (isAbsolute && url.hostname !== store.hostname) return location;
    url.searchParams.delete(PREVIEW_PARAM);
    url.searchParams.delete(DEV_REV_PARAM);
    return url.pathname + url.search + url.hash;
}

export function downstreamHeaders(upstream: http.IncomingHttpHeaders, storeUrl: string, modifiedBody: boolean): http.OutgoingHttpHeaders {
    const out: http.OutgoingHttpHeaders = {};
    for (const [key, value] of Object.entries(upstream)) {
        const k = key.toLowerCase();
        if (value === undefined || HOP_BY_HOP.includes(k)) continue;
        if (modifiedBody && (k === 'content-length' || k === 'content-encoding' || k === 'etag')) continue;
        if (k === 'set-cookie') {
            out[k] = (Array.isArray(value) ? value : [value]).map(rewriteSetCookie);
        } else if (k === 'location' && typeof value === 'string') {
            out[k] = rewriteLocation(value, storeUrl);
        } else {
            out[k] = value;
        }
    }
    return out;
}

export interface DevRenderError {
    file: string | null;
    line: number | null;
    column: number | null;
    message: string;
    sectionId?: string;
    sectionType?: string;
}

function decodeScriptJson(html: string, id: string): any {
    const re = new RegExp(`<script type="application/json" id="${id}">([\\s\\S]*?)</script>`);
    const match = re.exec(html);
    if (!match) return undefined;
    try {
        return JSON.parse(match[1]);
    } catch {
        return undefined;
    }
}

/** Extracts the machine-readable JSON from the storefront's dev error overlay (page error or section errors) */
export function extractDevErrors(html: string): DevRenderError[] {
    const page = decodeScriptJson(html, 'crafter-dev-error');
    if (page?.error) return [page.error];
    const sections = decodeScriptJson(html, 'crafter-dev-errors');
    return Array.isArray(sections) ? sections : [];
}

export function formatDevError(e: DevRenderError): string {
    const loc = [e.file ?? '?', e.line ?? null, e.column ?? null].filter((x) => x !== null).join(':');
    const section = e.sectionId ? ` [${e.sectionType ?? 'section'}#${e.sectionId}]` : '';
    return `${loc}${section} ${e.message}`;
}

export interface ProxyState {
    storeUrl: string;
    token: string;
    rev: number;
}

export interface DevProxyOptions {
    port: number;
    host?: string;
    state: () => ProxyState;
    /** Storefront returned 401 (token expired/revoked): fetch a new token and retry the GET once */
    onUnauthorized: () => Promise<boolean>;
    onRenderErrors?: (errors: DevRenderError[], path: string) => void;
    onUpstreamError?: (err: Error) => void;
}

export interface DevProxy {
    url: string;
    broadcast(msg: HotReloadMessage): void;
    close(): Promise<void>;
}

function forward(target: URL, method: string, path: string, headers: http.OutgoingHttpHeaders, body: Buffer | null): Promise<http.IncomingMessage> {
    const lib = target.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
        const req = lib.request(
            { protocol: target.protocol, hostname: target.hostname, port: target.port || undefined, method, path, headers, servername: target.hostname },
            resolve,
        );
        req.on('error', reject);
        req.setTimeout(60_000, () => req.destroy(new Error('upstream timeout')));
        if (body && body.length > 0) req.write(body);
        req.end();
    });
}

function readBody(stream: NodeJS.ReadableStream): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        stream.on('data', (c: Buffer) => chunks.push(c));
        stream.on('end', () => resolve(Buffer.concat(chunks)));
        stream.on('error', reject);
    });
}

export async function startDevProxy(o: DevProxyOptions): Promise<DevProxy> {
    const host = o.host ?? '127.0.0.1';
    const wss = new WebSocketServer({ noServer: true });

    const server = http.createServer(async (req, res) => {
        try {
            const path = req.url || '/';
            if (path === HOT_RELOAD_SCRIPT_PATH) {
                res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
                res.end(HOT_RELOAD_CLIENT);
                return;
            }
            const method = req.method || 'GET';
            const body = method === 'GET' || method === 'HEAD' ? null : await readBody(req);
            const localOrigin = `http://${req.headers.host ?? `${host}:${o.port}`}`;

            const send = () => {
                const s = o.state();
                const target = new URL(s.storeUrl);
                return forward(target, method, upstreamPath(path, s.rev), upstreamHeaders(req.headers, { ...s, localOrigin }), body);
            };
            let up = await send();
            if (up.statusCode === 401 && (method === 'GET' || method === 'HEAD')) {
                up.resume();
                if (await o.onUnauthorized()) up = await send();
            }

            const storeUrl = o.state().storeUrl;
            const contentType = String(up.headers['content-type'] ?? '');
            if (contentType.includes('text/html') && method !== 'HEAD') {
                const html = (await readBody(up)).toString('utf8');
                if (up.headers[DEV_ERRORS_HEADER] || (up.statusCode ?? 200) >= 500) {
                    const errors = extractDevErrors(html);
                    if (errors.length > 0) o.onRenderErrors?.(errors, path);
                }
                const out = Buffer.from(injectHotReload(html), 'utf8');
                const headers = downstreamHeaders(up.headers, storeUrl, true);
                headers['content-length'] = String(out.length);
                res.writeHead(up.statusCode ?? 200, headers);
                res.end(out);
                return;
            }
            res.writeHead(up.statusCode ?? 200, downstreamHeaders(up.headers, storeUrl, false));
            up.pipe(res);
        } catch (err: any) {
            o.onUpstreamError?.(err);
            if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Crafter dev proxy: storefront unreachable');
        }
    });

    server.on('upgrade', (req, socket, head) => {
        if ((req.url || '').split('?')[0] !== HOT_RELOAD_WS_PATH) {
            socket.destroy();
            return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    });

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(o.port, host, () => resolve());
    });
    const port = (server.address() as AddressInfo).port;

    return {
        url: `http://${host}:${port}`,
        broadcast(msg) {
            const data = JSON.stringify(msg);
            wss.clients.forEach((c) => {
                if (c.readyState === WebSocket.OPEN) c.send(data);
            });
        },
        close: () =>
            new Promise<void>((resolve) => {
                wss.clients.forEach((c) => c.terminate());
                wss.close();
                server.close(() => resolve());
                server.closeAllConnections?.();
            }),
    };
}
