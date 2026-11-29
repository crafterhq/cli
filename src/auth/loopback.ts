import * as http from 'http';
import { AddressInfo } from 'net';
import { URL } from 'url';
import { safeEqual } from './pkce';
import { CliError } from '../lib/errors';
import { m } from '../lib/i18n';

/**
 * Single-use local server that waits for the browser login callback.
 * - Binds to 127.0.0.1 only.
 * - Only GET /callback is accepted; state is compared in constant time.
 * - Closes after the first /callback request (successful or not). Default timeout is 5 min.
 */

export interface LoopbackResult {
    code: string;
}

export interface LoopbackServer {
    port: number;
    redirectUri: string;
    /** Waits for /callback; throws on state mismatch or denial */
    waitForCode(): Promise<LoopbackResult>;
    close(): void;
}

function page(title: string, body: string): string {
    const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Crafter CLI</title></head>` +
        `<body style="font-family:system-ui,sans-serif;max-width:560px;margin:64px auto;padding:0 16px;line-height:1.5">` +
        `<h1>${esc(title)}</h1><p>${esc(body)}</p></body></html>`;
}

export async function startLoopbackServer(expectedState: string, options: { timeoutMs?: number } = {}): Promise<LoopbackServer> {
    const host = '127.0.0.1';
    const timeoutMs = options.timeoutMs ?? 5 * 60 * 1000;

    let settle: { resolve: (r: LoopbackResult) => void; reject: (e: Error) => void } | undefined;
    let outcome: { ok: LoopbackResult } | { err: Error } | undefined;
    let used = false;

    const finish = (result: { ok: LoopbackResult } | { err: Error }) => {
        if (outcome) return;
        outcome = result;
        if (settle) {
            if ('ok' in result) settle.resolve(result.ok);
            else settle.reject(result.err);
        }
    };

    const server = http.createServer((req, res) => {
        const url = new URL(req.url || '/', `http://${host}`);
        if (req.method !== 'GET' || url.pathname !== '/callback' || used) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
            return;
        }
        used = true;
        const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', Connection: 'close' };
        const state = url.searchParams.get('state');
        const code = url.searchParams.get('code');
        const error = url.searchParams.get('error');

        if (!safeEqual(state, expectedState)) {
            res.writeHead(400, headers);
            res.end(page(m('Giriş başarısız', 'Login failed'), m('İstek doğrulanamadı (state). Terminale dönüp yeniden deneyin.', 'The request could not be verified (state). Go back to the terminal and try again.')));
            finish({ err: new CliError('login_state_mismatch', m('Giriş doğrulanamadı (state uyuşmuyor). Yeniden deneyin.', 'Login could not be verified (state mismatch). Please try again.')) });
        } else if (error) {
            res.writeHead(200, headers);
            res.end(page(m('Giriş reddedildi', 'Login denied'), m('Bu sekmeyi kapatabilirsiniz.', 'You can close this tab.')));
            finish({ err: new CliError('login_denied', error === 'access_denied' ? m('Giriş tarayıcıda reddedildi.', 'Login was denied in the browser.') : m(`Giriş başarısız: ${error}`, `Login failed: ${error}`)) });
        } else if (!code) {
            res.writeHead(400, headers);
            res.end(page(m('Giriş başarısız', 'Login failed'), m('Yetki kodu gelmedi.', 'No authorization code was received.')));
            finish({ err: new CliError('login_failed', m('Yetki kodu gelmedi.', 'No authorization code was received.')) });
        } else {
            res.writeHead(200, headers);
            res.end(page(m('Giriş tamamlandı', 'Logged in'), m('Terminale dönebilirsiniz. Bu sekmeyi kapatabilirsiniz.', 'You can go back to the terminal and close this tab.')));
            finish({ ok: { code } });
        }
        // Single use: the server closes once the response is sent
        res.on('finish', () => close());
    });

    let timer: NodeJS.Timeout | undefined;
    const close = () => {
        if (timer) clearTimeout(timer);
        server.close();
        server.closeAllConnections?.();
    };

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, host, () => resolve());
    });
    const port = (server.address() as AddressInfo).port;

    timer = setTimeout(() => {
        finish({ err: new CliError('login_timeout', m('Giriş zaman aşımına uğradı (5 dk). Yeniden deneyin.', 'Login timed out (5 min). Please try again.')) });
        close();
    }, timeoutMs);
    timer.unref?.();

    return {
        port,
        redirectUri: `http://127.0.0.1:${port}/callback`,
        waitForCode: () =>
            new Promise<LoopbackResult>((resolve, reject) => {
                if (outcome) return 'ok' in outcome ? resolve(outcome.ok) : reject(outcome.err);
                settle = { resolve, reject };
            }),
        close,
    };
}
