import { describe, expect, it } from 'vitest';
import { CONSENT_URL_TIMEOUT_MS, fetchConsentUrl, resolveLoginPageUrl } from '../src/auth/consent-url';
import { HttpRequest, HttpResponse, HttpTransport } from '../src/api/http';
import { CliError } from '../src/lib/errors';

const API = 'https://api.example.test';
const ENV = { apiUrl: API, siteUrl: 'https://site.example.test' };

function transportReturning(res: HttpResponse | (() => never), calls: HttpRequest[] = []): HttpTransport {
    return async (req) => {
        calls.push(req);
        if (typeof res === 'function') return res();
        return res;
    };
}

const ok = (data: any): HttpResponse => ({ status: 200, headers: {}, data: { success: true, data } });
const URLS = { tr: 'https://app.example.test/tr/auth/cli', en: 'https://app.example.test/en/auth/cli' };

describe('consent-url (#351)', () => {
    it('uses the backend URL for the language and requests it with a short timeout', async () => {
        const calls: HttpRequest[] = [];
        expect(await resolveLoginPageUrl(ENV, 'en', transportReturning(ok(URLS), calls))).toBe(URLS.en);
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ method: 'GET', url: `${API}/cli-auth/consent-url`, timeoutMs: CONSENT_URL_TIMEOUT_MS });
        expect(calls[0].headers?.Authorization).toBeUndefined();
    });

    it('does not ask the backend when the environment sets auth_url', async () => {
        const calls: HttpRequest[] = [];
        const url = await resolveLoginPageUrl({ ...ENV, authUrl: 'https://custom.example/auth/cli' }, 'tr', transportReturning(ok(URLS), calls));
        expect(url).toBe('https://custom.example/auth/cli');
        expect(calls).toHaveLength(0);
    });

    it('falls back to the current derivation when the endpoint is missing, returns an error or the network fails', async () => {
        const fallback = 'https://site.example.test/tr/auth/cli';
        const notFound: HttpResponse = { status: 404, headers: {}, data: { success: false, type: 'not_found', message: 'x' } };
        expect(await resolveLoginPageUrl(ENV, 'tr', transportReturning(notFound))).toBe(fallback);
        expect(await resolveLoginPageUrl(ENV, 'tr', transportReturning(() => { throw new CliError('network_error', 'x'); }))).toBe(fallback);
        expect(await resolveLoginPageUrl(ENV, 'tr', transportReturning(ok(null)))).toBe(fallback);
        expect(await resolveLoginPageUrl(ENV, 'tr', transportReturning({ status: 200, headers: {}, data: '<html>' }))).toBe(fallback);
    });

    it('rejects unsafe URLs', async () => {
        for (const bad of ['http://evil.example/tr/auth/cli', 'javascript:alert(1)', 'https://user:pass@app.example/tr/auth/cli', 'not a url', 42]) {
            expect(await fetchConsentUrl(transportReturning(ok({ tr: bad, en: bad })), API, 'tr')).toBeUndefined();
        }
        expect(await fetchConsentUrl(transportReturning(ok({ tr: 'http://localhost:3000/tr/auth/cli' })), API, 'tr')).toBe('http://localhost:3000/tr/auth/cli');
    });

    it('uses the other language URL when the requested language is missing', async () => {
        expect(await fetchConsentUrl(transportReturning(ok({ tr: URLS.tr })), API, 'en')).toBe(URLS.tr);
    });
});
