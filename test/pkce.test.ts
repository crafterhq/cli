import { describe, expect, it } from 'vitest';
import * as http from 'http';
import {
    buildAuthorizeUrl,
    codeChallengeS256,
    generateCodeVerifier,
    generateState,
    isValidState,
    isValidVerifier,
    loginPageUrl,
    parseScopes,
    safeEqual,
} from '../src/auth/pkce';
import { startLoopbackServer } from '../src/auth/loopback';

function get(url: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            let body = '';
            res.on('data', (c) => (body += c));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        }).on('error', reject);
    });
}

describe('PKCE and state', () => {
    it('produces the same code_challenge as the RFC 7636 example vector', () => {
        expect(codeChallengeS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    });

    it('verifier is 43 allowed characters; challenge is 43 characters without padding', () => {
        for (let i = 0; i < 20; i++) {
            const v = generateCodeVerifier();
            expect(v).toHaveLength(43);
            expect(isValidVerifier(v)).toBe(true);
            const c = codeChallengeS256(v);
            expect(c).toHaveLength(43);
            expect(c).not.toContain('=');
        }
    });

    it('state follows the contract and differs every time', () => {
        const a = generateState();
        const b = generateState();
        expect(isValidState(a)).toBe(true);
        expect(a).not.toBe(b);
    });

    it('safeEqual returns true only on exact equality', () => {
        expect(safeEqual('abc', 'abc')).toBe(true);
        expect(safeEqual('abc', 'abd')).toBe(false);
        expect(safeEqual('abc', 'abcd')).toBe(false);
        expect(safeEqual(null, 'abc')).toBe(false);
    });

    it('the consent URL carries the contract parameters', () => {
        const url = new URL(
            buildAuthorizeUrl({
                pageUrl: loginPageUrl({ siteUrl: 'https://crafter.example' }, 'tr'),
                redirectUri: 'http://127.0.0.1:53123/callback',
                codeChallenge: 'x'.repeat(43),
                state: 's'.repeat(20),
                store: 'w1',
            }),
        );
        expect(url.origin + url.pathname).toBe('https://crafter.example/tr/auth/cli');
        expect(url.searchParams.get('response_type')).toBe('code');
        expect(url.searchParams.get('client_id')).toBe('crafter-cli');
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
        expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:53123/callback');
        expect(url.searchParams.get('scope')).toBe('themes:read themes:write marketplace:read marketplace:submit marketplace:write');
        expect(url.searchParams.get('store')).toBe('w1');
    });

    it('uses auth_url from the environment as the login page (no hardcoded domain)', () => {
        expect(loginPageUrl({ siteUrl: 'https://crafter.example', authUrl: 'https://app.example/auth/cli' }, 'en')).toBe('https://app.example/auth/cli');
    });

    it('rejects an unknown scope and returns the default when empty', () => {
        expect(parseScopes(undefined)).toEqual(['themes:read', 'themes:write', 'marketplace:read', 'marketplace:submit', 'marketplace:write']);
        expect(parseScopes(['marketplace:write'])).toEqual(['marketplace:write']);
        expect(parseScopes(['themes:read themes:publish'])).toEqual(['themes:read', 'themes:publish']);
        expect(() => parseScopes(['admin'])).toThrow();
    });
});

describe('loopback server', () => {
    it('listens only on 127.0.0.1, returns the code for the right state, then closes', async () => {
        const state = generateState();
        const lb = await startLoopbackServer(state, { timeoutMs: 5000 });
        expect(lb.redirectUri).toBe(`http://127.0.0.1:${lb.port}/callback`);
        expect((await get(`http://127.0.0.1:${lb.port}/favicon.ico`)).status).toBe(404);
        const res = await get(`${lb.redirectUri}?code=crft_ac_x&state=${state}`);
        expect(res.status).toBe(200);
        await expect(lb.waitForCode()).resolves.toEqual({ code: 'crft_ac_x' });
        // Single use: a second request gets a connection error
        await new Promise((r) => setTimeout(r, 50));
        await expect(get(`${lb.redirectUri}?code=again&state=${state}`)).rejects.toThrow();
    });

    it('ignores the code and errors on a state mismatch', async () => {
        const lb = await startLoopbackServer(generateState(), { timeoutMs: 5000 });
        const res = await get(`${lb.redirectUri}?code=crft_ac_x&state=${generateState()}`);
        expect(res.status).toBe(400);
        expect(res.body).not.toContain('crft_ac_x');
        await expect(lb.waitForCode()).rejects.toMatchObject({ type: 'login_state_mismatch' });
    });

    it('a denial in the browser comes back as access_denied', async () => {
        const state = generateState();
        const lb = await startLoopbackServer(state, { timeoutMs: 5000 });
        await get(`${lb.redirectUri}?error=access_denied&state=${state}`);
        await expect(lb.waitForCode()).rejects.toMatchObject({ type: 'login_denied' });
    });

    it('errors on timeout', async () => {
        const lb = await startLoopbackServer(generateState(), { timeoutMs: 30 });
        await expect(lb.waitForCode()).rejects.toMatchObject({ type: 'login_timeout' });
    });
});
