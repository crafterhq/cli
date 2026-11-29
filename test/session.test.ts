import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { CredentialStore, SecretBackend, StoredSession } from '../src/auth/token-store';
import { AuthSession, readCiToken } from '../src/auth/session';
import { acquireLock } from '../src/auth/lock';
import { CrafterApi } from '../src/api/client';
import { HttpRequest, HttpResponse } from '../src/api/http';
import { makeTempDir } from './helpers';

const API = 'https://api.example.test';
const isWindows = process.platform === 'win32';
let dir: string;

beforeEach(async () => {
    dir = await makeTempDir();
});
afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    vi.useRealTimers();
});

function session(overrides: Partial<StoredSession> = {}): StoredSession {
    return {
        apiUrl: API,
        accessToken: 'crft_at_old',
        refreshToken: 'crft_rt_old',
        accessExpiresAt: Date.now() - 1000,
        refreshExpiresAt: Date.now() + 86_400_000,
        scope: 'themes:read themes:write',
        user: { id: 'u1', username: 'ornek' },
        stores: [{ id: 'w1', name: 'Örnek', url: 'https://ornek.example' }],
        ...overrides,
    };
}

const ok = (data: any): HttpResponse => ({ status: 200, headers: {}, data: { success: true, data } });
const fail = (status: number, type: string, details?: any): HttpResponse => ({ status, headers: {}, data: { success: false, type, message: 'x', details } });

function tokenPair(n: number) {
    return { access_token: `crft_at_${n}`, token_type: 'Bearer', expires_in: 3600, refresh_token: `crft_rt_${n}`, refresh_expires_in: 2592000, scope: 'themes:read', grant: { id: 'g', kind: 'cli' }, user: { id: 'u1', username: 'ornek' }, stores: [] };
}

describe('token storage', () => {
    it.skipIf(isWindows)('dosya saklamada 0600 izinle yazar ve geri okur', async () => {
        const store = new CredentialStore({ dir, mode: 'file' });
        expect(await store.save(session())).toBe('file');
        expect(fs.statSync(store.file).mode & 0o777).toBe(0o600);
        expect(fs.statSync(dir).mode & 0o777).toBeLessThanOrEqual(0o700);
        expect((await store.load(API))?.refreshToken).toBe('crft_rt_old');
        await store.remove(API);
        expect(await store.load(API)).toBeNull();
    });

    it('secrets are not written to the file when a keychain is available', async () => {
        const secrets = new Map<string, string>();
        const keychain: SecretBackend = {
            name: 'keychain',
            get: async (a) => secrets.get(a) ?? null,
            set: async (a, v) => void secrets.set(a, v),
            delete: async (a) => void secrets.delete(a),
        };
        const store = new CredentialStore({ dir, mode: 'auto', keychain });
        expect(await store.save(session())).toBe('keychain');
        const onDisk = fs.readFileSync(store.file, 'utf8');
        expect(onDisk).not.toContain('crft_rt_old');
        expect(onDisk).not.toContain('crft_at_old');
        expect((await store.load(API))?.accessToken).toBe('crft_at_old');
        await store.remove(API);
        expect(secrets.size).toBe(0);
    });

    it('falls back to a 0600 file when the keychain fails', async () => {
        const keychain: SecretBackend = {
            name: 'keychain',
            get: async () => null,
            set: async () => {
                throw new Error('no secret service');
            },
            delete: async () => undefined,
        };
        const store = new CredentialStore({ dir, mode: 'auto', keychain });
        expect(await store.save(session())).toBe('file');
        expect((await store.load(API))?.refreshToken).toBe('crft_rt_old');
    });
});

describe('refresh lock', () => {
    it('when two processes refresh at once the refresh token is sent only once', async () => {
        const store = new CredentialStore({ dir, mode: 'file' });
        await store.save(session());
        const sent: string[] = [];
        const transport = async (req: HttpRequest) => {
            sent.push((req.body as any).refresh_token);
            await new Promise((r) => setTimeout(r, 30));
            return ok(tokenPair(sent.length));
        };
        const lockPath = path.join(dir, 'refresh.lock');
        // Separate AuthSession instances stand for separate processes (no in-process sharing, only the file lock)
        const a = new AuthSession({ apiUrl: API, transport, store: new CredentialStore({ dir, mode: 'file' }), lockPath, env: {} });
        const b = new AuthSession({ apiUrl: API, transport, store: new CredentialStore({ dir, mode: 'file' }), lockPath, env: {} });
        const [ta, tb] = await Promise.all([a.getAccessToken(), b.getAccessToken()]);
        expect(sent).toEqual(['crft_rt_old']);
        expect(ta).toBe('crft_at_1');
        expect(tb).toBe('crft_at_1');
        expect((await store.load(API))?.refreshToken).toBe('crft_rt_1');
        expect(fs.existsSync(lockPath)).toBe(false);
    });

    it('concurrent requests in one process share a single refresh', async () => {
        await new CredentialStore({ dir, mode: 'file' }).save(session());
        const transport = vi.fn(async () => ok(tokenPair(1)));
        const s = new AuthSession({ apiUrl: API, transport, store: new CredentialStore({ dir, mode: 'file' }), lockPath: path.join(dir, 'l'), env: {} });
        await Promise.all([s.getAccessToken(), s.getAccessToken(), s.getAccessToken()]);
        expect(transport).toHaveBeenCalledTimes(1);
    });

    it('on refresh_in_progress retries shortly without revoking the token family', async () => {
        const store = new CredentialStore({ dir, mode: 'file' });
        await store.save(session());
        const transport = vi
            .fn<(req: HttpRequest) => Promise<HttpResponse>>()
            .mockResolvedValueOnce(fail(400, 'cli_auth_invalid_grant', { code: 'refresh_in_progress' }))
            .mockResolvedValueOnce(ok(tokenPair(2)));
        const s = new AuthSession({ apiUrl: API, transport, store, lockPath: path.join(dir, 'l'), env: {}, retryDelayMs: 1 });
        expect(await s.getAccessToken()).toBe('crft_at_2');
        expect(transport).toHaveBeenCalledTimes(2);
    });

    it('on a revoked session (invalid_grant) clears stored credentials and asks for login', async () => {
        const store = new CredentialStore({ dir, mode: 'file' });
        await store.save(session());
        const transport = async () => fail(400, 'cli_auth_invalid_grant', { code: 'refresh_token_reused' });
        const s = new AuthSession({ apiUrl: API, transport, store, lockPath: path.join(dir, 'l'), env: {} });
        await expect(s.getAccessToken()).rejects.toMatchObject({ type: 'login_required' });
        expect(await store.load(API)).toBeNull();
    });

    it('does not refresh an unexpired access token', async () => {
        const store = new CredentialStore({ dir, mode: 'file' });
        await store.save(session({ accessExpiresAt: Date.now() + 3_600_000 }));
        const transport = vi.fn();
        const s = new AuthSession({ apiUrl: API, transport, store, lockPath: path.join(dir, 'l'), env: {} });
        expect(await s.getAccessToken()).toBe('crft_at_old');
        expect(transport).not.toHaveBeenCalled();
    });

    it('a stale lock (owner process gone) is taken over', async () => {
        const lockPath = path.join(dir, 'stale.lock');
        fs.writeFileSync(lockPath, '999999999:0:x');
        const release = await acquireLock(lockPath, { timeoutMs: 1000 });
        expect(fs.readFileSync(lockPath, 'utf8')).toContain(`${process.pid}:`);
        release();
        expect(fs.existsSync(lockPath)).toBe(false);
    });

    it('a second acquirer waits while the lock is held', async () => {
        const lockPath = path.join(dir, 'held.lock');
        const release = await acquireLock(lockPath);
        let second = false;
        const p = acquireLock(lockPath, { retryMs: 5 }).then((r) => {
            second = true;
            r();
        });
        await new Promise((r) => setTimeout(r, 40));
        expect(second).toBe(false);
        release();
        await p;
        expect(second).toBe(true);
    });
});

describe('CI token and API client', () => {
    it('CRAFTER_TOKEN is accepted only with the crft_pat_ prefix', () => {
        expect(readCiToken({ CRAFTER_TOKEN: 'crft_pat_abc' })).toBe('crft_pat_abc');
        expect(readCiToken({})).toBeUndefined();
        expect(() => readCiToken({ CRAFTER_TOKEN: 'crft_at_abc' })).toThrow(/crft_pat_/);
    });

    it('the CI token is sent as Bearer with no login needed; 401 gives a clear error', async () => {
        const seen: HttpRequest[] = [];
        const transport = async (req: HttpRequest) => {
            seen.push(req);
            return seen.length === 1 ? ok({ fine: true }) : fail(401, 'cli_token_invalid');
        };
        const auth = new AuthSession({ apiUrl: API, transport, store: new CredentialStore({ dir, mode: 'file' }), env: { CRAFTER_TOKEN: 'crft_pat_ci' } });
        const api = new CrafterApi({ apiUrl: API, auth, transport });
        expect(await api.get('/cli-auth/me')).toEqual({ fine: true });
        expect(seen[0].headers?.Authorization).toBe('Bearer crft_pat_ci');
        await expect(api.get('/cli-auth/me')).rejects.toMatchObject({ type: 'ci_token_invalid' });
    });

    it('on cli_token_invalid refreshes once and retries', async () => {
        const store = new CredentialStore({ dir, mode: 'file' });
        await store.save(session({ accessExpiresAt: Date.now() + 3_600_000 }));
        const calls: string[] = [];
        const transport = async (req: HttpRequest): Promise<HttpResponse> => {
            if (req.url.endsWith('/cli-auth/token')) return ok(tokenPair(7));
            calls.push(String(req.headers?.Authorization));
            return calls.length === 1 ? fail(401, 'cli_token_invalid') : ok({ done: true });
        };
        const auth = new AuthSession({ apiUrl: API, transport, store, lockPath: path.join(dir, 'l'), env: {} });
        const api = new CrafterApi({ apiUrl: API, auth, transport });
        expect(await api.get('/x')).toEqual({ done: true });
        expect(calls).toEqual(['Bearer crft_at_old', 'Bearer crft_at_7']);
    });

    it('a session revoked on the server (password reset etc.) is cleared locally and login is required', async () => {
        const store = new CredentialStore({ dir, mode: 'file' });
        await store.save(session({ accessExpiresAt: Date.now() + 3_600_000 }));
        const transport = async (req: HttpRequest): Promise<HttpResponse> =>
            req.url.endsWith('/cli-auth/token') ? fail(400, 'cli_auth_invalid_grant') : fail(401, 'cli_token_invalid');
        const auth = new AuthSession({ apiUrl: API, transport, store, lockPath: path.join(dir, 'l'), env: {} });
        const api = new CrafterApi({ apiUrl: API, auth, transport });
        await expect(api.get('/x')).rejects.toMatchObject({ type: 'login_required' });
        expect(await store.load(API)).toBeNull();
    });

    it('error messages contain no tokens', async () => {
        const store = new CredentialStore({ dir, mode: 'file' });
        await store.save(session({ accessExpiresAt: Date.now() + 3_600_000 }));
        const transport = async () => fail(403, 'cli_token_scope_missing', { required: ['themes:publish'] });
        const api = new CrafterApi({ apiUrl: API, auth: new AuthSession({ apiUrl: API, transport, store, env: {} }), transport });
        const err: any = await api.get('/x').catch((e) => e);
        expect(err.type).toBe('cli_token_scope_missing');
        expect(err.message).toContain('themes:publish');
        expect(err.message).not.toContain('crft_');
    });
});
