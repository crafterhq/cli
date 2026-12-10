import { createHash, randomBytes, timingSafeEqual } from 'crypto';

/**
 * PKCE (RFC 7636, S256) and state helpers. Contract: cli-v2-api.md 1.1.
 * - code_verifier: 43–128 chars, [A-Za-z0-9-._~], at least 32 bytes of randomness
 * - state: 16–512 chars, same character set
 * - code_challenge = base64url(sha256(code_verifier)), no padding, 43 chars
 */

const UNRESERVED = /^[A-Za-z0-9\-._~]+$/;

export const CLI_CLIENT_ID = 'crafter-cli';
/** A fresh login can push to store themes and upload/submit marketplace themes without extra flags */
export const DEFAULT_SCOPES = ['themes:read', 'themes:write', 'marketplace:read', 'marketplace:submit', 'marketplace:write'];
export const KNOWN_SCOPES = ['themes:read', 'themes:write', 'themes:publish', 'marketplace:submit', 'marketplace:read', 'marketplace:write'];

/** The exact login command that grants the default scopes plus the given extra ones */
export function loginCommandFor(required: string[]): string {
    const scopes = Array.from(new Set([...DEFAULT_SCOPES, ...required.filter(Boolean)]));
    return `crafter login --scope ${scopes.join(' ')}`;
}

function base64url(buf: Buffer): string {
    return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 32 bytes → 43-char base64url */
export function generateCodeVerifier(bytes = 32): string {
    if (bytes < 32 || bytes > 96) throw new Error('code_verifier must be 32-96 bytes');
    return base64url(randomBytes(bytes));
}

export function codeChallengeS256(verifier: string): string {
    return base64url(createHash('sha256').update(verifier, 'ascii').digest());
}

export function generateState(bytes = 24): string {
    return base64url(randomBytes(bytes));
}

export function isValidVerifier(value: string): boolean {
    return value.length >= 43 && value.length <= 128 && UNRESERVED.test(value);
}

export function isValidState(value: string): boolean {
    return value.length >= 16 && value.length <= 512 && UNRESERVED.test(value);
}

/** Constant-time comparison (length differences are also compared via a constant-time digest) */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const ha = createHash('sha256').update(a).digest();
    const hb = createHash('sha256').update(b).digest();
    return timingSafeEqual(ha, hb) && a.length === b.length;
}

export interface AuthorizeUrlParams {
    /** Full URL of the consent page (see loginPageUrl) */
    pageUrl: string;
    redirectUri: string;
    codeChallenge: string;
    state: string;
    scopes?: string[];
    store?: string;
}

/**
 * Consent page (offline fallback): the env's `auth_url` if set, otherwise `<site>/<locale>/auth/cli`.
 * Login first tries the URL reported by the backend (see consent-url.ts resolveLoginPageUrl).
 * The domain comes from the env config and is not hardcoded.
 */
export function loginPageUrl(env: { siteUrl: string; authUrl?: string }, locale: 'tr' | 'en'): string {
    if (env.authUrl) return env.authUrl;
    return `${env.siteUrl.replace(/\/+$/, '')}/${locale}/auth/cli`;
}

export function buildAuthorizeUrl(p: AuthorizeUrlParams): string {
    const url = new URL(p.pageUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', CLI_CLIENT_ID);
    url.searchParams.set('redirect_uri', p.redirectUri);
    url.searchParams.set('code_challenge', p.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('state', p.state);
    url.searchParams.set('scope', (p.scopes && p.scopes.length > 0 ? p.scopes : DEFAULT_SCOPES).join(' '));
    if (p.store) url.searchParams.set('store', p.store);
    return url.toString();
}

/** Parses space- or comma-separated scopes; an unknown scope throws */
export function parseScopes(values: string[] | undefined): string[] {
    const scopes = (values ?? []).flatMap((v) => v.split(/[\s,]+/)).map((s) => s.trim()).filter(Boolean);
    const unknown = scopes.filter((s) => !KNOWN_SCOPES.includes(s));
    if (unknown.length > 0) throw new Error(unknown.join(', '));
    return scopes.length > 0 ? Array.from(new Set(scopes)) : [...DEFAULT_SCOPES];
}
