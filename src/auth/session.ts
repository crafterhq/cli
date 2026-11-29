import * as path from 'path';
import { HttpTransport, joinUrl, unwrap } from '../api/http';
import { ApiError, CliError, loginRequired } from '../lib/errors';
import { m } from '../lib/i18n';
import { withLock } from './lock';
import { CLI_CLIENT_ID } from './pkce';
import { CredentialStore, StoredSession, StoreSummary, crafterConfigDir } from './token-store';

/** Contract 1.2: POST /cli-auth/token response */
export interface TokenResponse {
    access_token: string;
    token_type: string;
    expires_in: number;
    refresh_token: string;
    refresh_expires_in: number;
    scope: string;
    grant: { id: string; kind: string; expiresAt?: string };
    user: { id: string; username: string | null };
    stores: StoreSummary[];
}

export interface TokenProvider {
    /** Returns a valid access token (refreshing under the lock if needed) */
    getAccessToken(): Promise<string>;
    /** Refreshes once when the server says `cli_token_invalid`; null if it cannot refresh */
    refreshAfterFailure(failedToken: string): Promise<string | null>;
    /** Whether CRAFTER_TOKEN (CI) is in use */
    isCiToken?(): boolean;
    /** Removes a server-revoked session locally */
    forget?(): Promise<void>;
}

/** The access token is refreshed this long before it expires */
export const REFRESH_MARGIN_MS = 60_000;
export const CI_TOKEN_ENV = 'CRAFTER_TOKEN';
export const DEVELOPER_TOKEN_PREFIX = 'crft_pat_';
/** Maximum retries on `refresh_in_progress` */
export const REFRESH_IN_PROGRESS_RETRIES = 3;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function sessionFromTokenResponse(apiUrl: string, data: TokenResponse, now = Date.now()): StoredSession {
    if (!data?.access_token || !data?.refresh_token) {
        throw new CliError('login_failed', m('Sunucudan token alınamadı.', 'The server did not return a token.'));
    }
    return {
        apiUrl,
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        accessExpiresAt: now + Math.max(0, Number(data.expires_in) || 0) * 1000,
        refreshExpiresAt: now + Math.max(0, Number(data.refresh_expires_in) || 0) * 1000,
        scope: data.scope ?? '',
        grant: data.grant,
        user: data.user,
        stores: Array.isArray(data.stores) ? data.stores : [],
    };
}

export async function exchangeAuthorizationCode(
    transport: HttpTransport,
    apiUrl: string,
    p: { code: string; codeVerifier: string; redirectUri: string },
): Promise<TokenResponse> {
    const res = await transport({
        method: 'POST',
        url: joinUrl(apiUrl, '/cli-auth/token'),
        body: { grant_type: 'authorization_code', client_id: CLI_CLIENT_ID, code: p.code, code_verifier: p.codeVerifier, redirect_uri: p.redirectUri },
    });
    return unwrap<TokenResponse>(res);
}

/** Contract 1.3: returns 200 even for an unknown token */
export async function revokeToken(transport: HttpTransport, apiUrl: string, token: string): Promise<void> {
    unwrap(await transport({ method: 'POST', url: joinUrl(apiUrl, '/cli-auth/revoke'), body: { token } }));
}

/** CRAFTER_TOKEN (CI): only developer tokens (crft_pat_) are accepted */
export function readCiToken(env: NodeJS.ProcessEnv = process.env): string | undefined {
    const raw = env[CI_TOKEN_ENV]?.trim();
    if (!raw) return undefined;
    if (!raw.startsWith(DEVELOPER_TOKEN_PREFIX)) {
        throw new CliError(
            'ci_token_invalid',
            m(`${CI_TOKEN_ENV} bir geliştirici token'ı (crft_pat_…) olmalı. Hesabınızdaki "Geliştirici token'ları" ekranından oluşturabilirsiniz.`,
                `${CI_TOKEN_ENV} must be a developer token (crft_pat_…). Create one under "Developer tokens" in your account.`),
        );
    }
    return raw;
}

export interface AuthSessionOptions {
    apiUrl: string;
    transport: HttpTransport;
    store?: CredentialStore;
    lockPath?: string;
    env?: NodeJS.ProcessEnv;
    now?: () => number;
    /** Delay after refresh_in_progress (shortened in tests) */
    retryDelayMs?: number;
}

/**
 * CLI session: provides the access token and refreshes it when it is about to expire.
 * Refreshes are serialized across processes with a single file lock, and the stored session is re-read after acquiring it:
 * if another process (e.g. a second `theme dev`) just refreshed, its token is used and the old refresh token
 * is not sent twice. The server's 10 s reuse tolerance is only for exceptions such as dropped connections;
 * normal use does not rely on it (reuse after 10 s revokes the whole session).
 */
export class AuthSession implements TokenProvider {
    readonly apiUrl: string;
    private readonly transport: HttpTransport;
    readonly store: CredentialStore;
    private readonly lockPath: string;
    private readonly env: NodeJS.ProcessEnv;
    private readonly now: () => number;
    private readonly retryDelayMs: number;
    private inFlight: Promise<string> | null = null;

    constructor(o: AuthSessionOptions) {
        this.apiUrl = o.apiUrl;
        this.transport = o.transport;
        this.store = o.store ?? new CredentialStore();
        this.lockPath = o.lockPath ?? path.join(crafterConfigDir(o.env), 'refresh.lock');
        this.env = o.env ?? process.env;
        this.now = o.now ?? Date.now;
        this.retryDelayMs = o.retryDelayMs ?? 1000;
    }

    get ciToken(): string | undefined {
        return readCiToken(this.env);
    }

    isCiToken(): boolean {
        return Boolean(this.ciToken);
    }

    async forget(): Promise<void> {
        if (!this.ciToken) await this.store.remove(this.apiUrl);
    }

    async getAccessToken(): Promise<string> {
        const ci = this.ciToken;
        if (ci) return ci;
        const s = await this.store.load(this.apiUrl);
        if (!s) throw loginRequired();
        if (s.accessExpiresAt - this.now() > REFRESH_MARGIN_MS) return s.accessToken;
        return this.refresh(s.accessToken);
    }

    async refreshAfterFailure(failedToken: string): Promise<string | null> {
        if (this.ciToken) return null;
        return this.refresh(failedToken, true);
    }

    /** Concurrent calls in one process share a single refresh; a file lock covers other processes */
    refresh(staleAccessToken: string, force = false): Promise<string> {
        if (!this.inFlight) {
            this.inFlight = withLock(this.lockPath, () => this.refreshLocked(staleAccessToken, force)).finally(() => {
                this.inFlight = null;
            });
        }
        return this.inFlight;
    }

    private async refreshLocked(staleAccessToken: string, force: boolean): Promise<string> {
        const s = await this.store.load(this.apiUrl);
        if (!s) throw loginRequired();
        const fresh = s.accessExpiresAt - this.now() > REFRESH_MARGIN_MS;
        // Another process refreshed: use its token
        if (s.accessToken !== staleAccessToken && fresh) return s.accessToken;
        if (!force && fresh) return s.accessToken;
        if (s.refreshExpiresAt <= this.now()) {
            await this.store.remove(this.apiUrl);
            throw loginRequired(m('Oturumun süresi doldu.', 'Your session has expired.'));
        }
        let data: TokenResponse | undefined;
        for (let attempt = 0; !data; attempt++) {
            try {
                data = unwrap<TokenResponse>(
                    await this.transport({
                        method: 'POST',
                        url: joinUrl(this.apiUrl, '/cli-auth/token'),
                        body: { grant_type: 'refresh_token', client_id: CLI_CLIENT_ID, refresh_token: s.refreshToken },
                    }),
                );
            } catch (e) {
                // The first refresh of this token is still running on the server (10 s tolerance): family not revoked, retry shortly
                if (e instanceof ApiError && e.detailCode === 'refresh_in_progress' && attempt < REFRESH_IN_PROGRESS_RETRIES) {
                    await sleep(this.retryDelayMs);
                    continue;
                }
                if (e instanceof ApiError && (e.type === 'cli_auth_invalid_grant' || e.type === 'cli_token_invalid')) {
                    // Revoked (logout, password reset, sign out everywhere, 2FA reset) or expired session
                    await this.store.remove(this.apiUrl);
                    throw loginRequired(e.message);
                }
                throw e;
            }
        }
        const next = sessionFromTokenResponse(this.apiUrl, data, this.now());
        await this.store.save(next);
        return next.accessToken;
    }
}
