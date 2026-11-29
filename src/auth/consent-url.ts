import { HttpTransport, joinUrl, unwrap } from '../api/http';
import { loginPageUrl } from './pkce';

/** The consent-url request must not stall login: short timeout, the derived URL is used on error */
export const CONSENT_URL_TIMEOUT_MS = 5_000;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Only https (http://localhost for local development) is accepted; URLs with user info are rejected */
function safePageUrl(value: unknown): string | undefined {
    if (typeof value !== 'string' || !value.trim()) return undefined;
    let url: URL;
    try {
        url = new URL(value.trim());
    } catch {
        return undefined;
    }
    if (url.username || url.password) return undefined;
    if (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) return url.toString();
    return undefined;
}

/**
 * Consent page reported by the backend (#351): GET /cli-auth/consent-url → { success, data: { tr, en } }.
 * Source is the backend's APP_URL (or the site URL). Returns undefined if the endpoint is missing, the response is malformed, or on network errors.
 */
export async function fetchConsentUrl(transport: HttpTransport, apiUrl: string, locale: 'tr' | 'en'): Promise<string | undefined> {
    try {
        const res = await transport({ method: 'GET', url: joinUrl(apiUrl, '/cli-auth/consent-url'), timeoutMs: CONSENT_URL_TIMEOUT_MS });
        const data = unwrap<Record<string, unknown> | null>(res);
        if (!data || typeof data !== 'object') return undefined;
        return safePageUrl(data[locale]) ?? safePageUrl(data.tr) ?? safePageUrl(data.en);
    } catch {
        return undefined;
    }
}

/**
 * URL of the login consent page. Priority:
 * 1. the env's `auth_url` / CRAFTER_AUTH_URL (explicit full URL)
 * 2. the backend's GET /cli-auth/consent-url response (consent page in the app)
 * 3. the current derivation: `<site>/<locale>/auth/cli`
 */
export async function resolveLoginPageUrl(
    env: { apiUrl: string; siteUrl: string; authUrl?: string },
    locale: 'tr' | 'en',
    transport: HttpTransport,
): Promise<string> {
    if (env.authUrl) return env.authUrl;
    return (await fetchConsentUrl(transport, env.apiUrl, locale)) ?? loginPageUrl(env, locale);
}
