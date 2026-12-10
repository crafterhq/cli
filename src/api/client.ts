import { CI_TOKEN_ENV, TokenProvider } from '../auth/session';
import { ApiError, CliError, loginRequired } from '../lib/errors';
import { m } from '../lib/i18n';
import { HttpRequest, HttpTransport, axiosTransport, joinUrl, unwrap } from './http';

/**
 * Client for CLI-token-protected endpoints. On `cli_token_invalid` (401) it refreshes once and retries.
 */
export class CrafterApi {
    readonly apiUrl: string;
    readonly transport: HttpTransport;
    private readonly auth: TokenProvider;

    constructor(o: { apiUrl: string; auth: TokenProvider; transport?: HttpTransport }) {
        this.apiUrl = o.apiUrl;
        this.auth = o.auth;
        this.transport = o.transport ?? axiosTransport;
    }

    async request<T = any>(method: HttpRequest['method'], path: string, body?: unknown, query?: Record<string, string>, headers?: Record<string, string>): Promise<T> {
        let url = joinUrl(this.apiUrl, path);
        if (query) {
            const qs = new URLSearchParams(query).toString();
            if (qs) url += `?${qs}`;
        }
        const send = (token: string) => this.transport({ method, url, body, headers: { ...headers, Authorization: `Bearer ${token}` } });

        const token = await this.auth.getAccessToken();
        let res = await send(token);
        if (res.status === 401 && (res.data?.type === 'cli_token_invalid' || !res.data?.type)) {
            const next = await this.auth.refreshAfterFailure(token);
            if (next) res = await send(next);
        }
        // Only a rejected CLI token means the CI token is bad; other 401 types (e.g. an endpoint that does not accept CLI tokens) are reported as they are
        if (res.status === 401 && this.auth.isCiToken?.() && (!res.data?.type || res.data.type === 'cli_token_invalid')) {
            throw new CliError(
                'ci_token_invalid',
                m(`${CI_TOKEN_ENV} geçersiz, süresi dolmuş ya da iptal edilmiş (ör. şifre sıfırlama ya da tüm oturumları kapatma sonrası). Hesabınızdaki "Geliştirici token'ları" ekranından yeni bir token oluşturun.`,
                    `${CI_TOKEN_ENV} is invalid, expired or revoked (for example after a password reset or "revoke all sessions"). Create a new token under "Developer tokens" in your account.`),
                { status: 401 },
            );
        }
        if (res.status === 401 && res.data?.type === 'cli_token_invalid') {
            // Session was revoked on the server: clear stored data and ask to log in again
            await this.auth.forget?.();
            throw loginRequired(m('Oturumunuz sonlandırılmış.', 'Your session was ended.'));
        }
        return unwrap<T>(res);
    }

    get<T = any>(path: string, query?: Record<string, string>) {
        return this.request<T>('GET', path, undefined, query);
    }
    post<T = any>(path: string, body?: unknown) {
        return this.request<T>('POST', path, body ?? {});
    }
    /** multipart/form-data upload of one file (the body is a prebuilt Buffer, see utils/multipart.ts) */
    postMultipart<T = any>(path: string, form: { body: Buffer; contentType: string }) {
        return this.request<T>('POST', path, form.body, undefined, { 'Content-Type': form.contentType });
    }
    put<T = any>(path: string, body?: unknown) {
        return this.request<T>('PUT', path, body);
    }
    patch<T = any>(path: string, body?: unknown) {
        return this.request<T>('PATCH', path, body);
    }
    delete<T = any>(path: string, query?: Record<string, string>) {
        return this.request<T>('DELETE', path, undefined, query);
    }
}

export function isApiError(e: unknown, type?: string): e is ApiError {
    return e instanceof ApiError && (type === undefined || e.type === type);
}
