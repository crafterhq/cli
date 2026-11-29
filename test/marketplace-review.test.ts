import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as path from 'path';
import * as fs from 'fs-extra';
import { CrafterApi } from '../src/api/client';
import { HttpRequest, HttpResponse } from '../src/api/http';
import Publish from '../src/commands/publish';
import Status from '../src/commands/status';
import Versions from '../src/commands/versions';
import ThemeSubmit from '../src/commands/theme/submit';
import ThemeShare, { previewLink, storeOrigin } from '../src/commands/theme/share';
import { normalizeReviewState, parseTheme, REVIEW_EXIT_CODES, resolveMarketplaceThemeId, watchReview } from '../src/marketplace/review';
import { makeTempDir, writeFiles } from './helpers';

const API = 'https://api.example.com';

const ok = (data: any, status = 200): HttpResponse => ({ status, headers: {}, data });
const fail = (status: number, type: string, details?: any): HttpResponse => ({ status, headers: {}, data: { success: false, type, message: 'server text', details } });

/** Author view of GET /marketplace/themes/:id as the backend returns it */
function themeBody(versions: any[], extra: Record<string, unknown> = {}) {
    return { id: 'mt1', name: 'Aurora', status: 'published', latestPublishedVersion: '1.0.0', versions, ...extra };
}

/** Mocked HTTP: routes are matched on "METHOD path"; every request is recorded */
function mockHttp(routes: Record<string, (req: HttpRequest) => HttpResponse | HttpResponse[]>, opts: { ci?: boolean } = {}) {
    const seen: HttpRequest[] = [];
    const queues = new Map<string, HttpResponse[]>();
    const transport = async (req: HttpRequest): Promise<HttpResponse> => {
        seen.push(req);
        const key = `${req.method} ${new URL(req.url).pathname}`;
        const handler = routes[key];
        if (!handler) return fail(404, 'not_found');
        const queued = queues.get(key);
        if (queued && queued.length > 0) return queued.length > 1 ? queued.shift()! : queued[0];
        const res = handler(req);
        if (Array.isArray(res)) {
            queues.set(key, [...res]);
            return queues.get(key)!.length > 1 ? queues.get(key)!.shift()! : res[0];
        }
        return res;
    };
    const auth = {
        getAccessToken: async () => (opts.ci ? 'crft_pat_ci' : 'crft_at_x'),
        refreshAfterFailure: async () => null,
        isCiToken: () => Boolean(opts.ci),
    };
    return { api: new CrafterApi({ apiUrl: API, auth, transport }), seen };
}

function setup<T>(Cmd: new (argv: string[], config: any) => T, o: { api: CrafterApi; flags?: Record<string, unknown>; args?: Record<string, unknown>; dir: string }) {
    const out: string[] = [];
    const cmd = new Cmd([], {} as any) as any;
    cmd.flags = { interactive: false, interval: 10, timeout: 60, path: o.dir, ...o.flags };
    cmd.args = { ...o.args };
    cmd.api = async () => o.api;
    cmd.log = (msg = '') => out.push(String(msg));
    cmd.info = (msg = '') => out.push(String(msg));
    const quiet: any = { text: '', start: () => quiet, stop: () => quiet, succeed: () => quiet, fail: () => quiet };
    cmd.spinner = () => quiet;
    const sleeps: number[] = [];
    cmd.sleep = async (ms: number) => {
        sleeps.push(ms);
    };
    return { cmd, out, sleeps };
}

describe('marketplace review parsing', () => {
    it('maps server statuses to review states', () => {
        expect(normalizeReviewState('pending_review')).toBe('pending');
        expect(normalizeReviewState('published')).toBe('approved');
        expect(normalizeReviewState('rejected')).toBe('rejected');
        expect(normalizeReviewState('changes_requested')).toBe('changes_requested');
        expect(normalizeReviewState('weird')).toBe('unknown');
        expect(REVIEW_EXIT_CODES).toEqual({ approved: 0, pending: 10, rejected: 11, changes_requested: 12, unknown: 13 });
    });

    it('sorts versions newest first and turns the review note into a reviewer comment', () => {
        const theme = parseTheme(
            themeBody([
                { version: '1.0.0', status: 'published', createdAt: '2026-11-01T10:00:00Z', reviewedAt: '2026-11-02T10:00:00Z', reviewNote: null },
                { version: '1.1.0', status: 'rejected', createdAt: '2026-11-20T10:00:00Z', reviewedAt: '2026-11-21T10:00:00Z', reviewNote: 'Add to cart is broken.', fileHashes: { a: 'b' } },
            ]),
            'mt1',
        );
        expect(theme.versions.map((v) => v.version)).toEqual(['1.1.0', '1.0.0']);
        expect(theme.versions[0].comments).toEqual([{ author: 'reviewer', body: 'Add to cart is broken.', createdAt: '2026-11-21T10:00:00.000Z' }]);
        expect(theme.versions[1].comments).toEqual([]);
    });

    it('refuses a response without versions (anonymous view) instead of showing "no versions"', () => {
        expect(() => parseTheme({ id: 'mt1', name: 'Aurora', status: 'published' }, 'mt1')).toThrow(expect.objectContaining({ type: 'marketplace_review_unavailable' }));
    });

    it('resolves the marketplace theme id from the flag or crafter-manifest.json', async () => {
        const dir = await makeTempDir();
        await expect(resolveMarketplaceThemeId(dir)).rejects.toMatchObject({ type: 'theme_required' });
        await writeFiles(dir, { 'crafter-manifest.json': JSON.stringify({ marketplaceThemeId: 'mt9' }) });
        expect(await resolveMarketplaceThemeId(dir)).toBe('mt9');
        expect(await resolveMarketplaceThemeId(dir, 'mt2')).toBe('mt2');
        await fs.remove(dir);
    });
});

describe('watchReview backoff', () => {
    it('waits longer each time up to the cap and stops at the decision', async () => {
        const states = ['pending_review', 'pending_review', 'pending_review', 'pending_review', 'published'];
        let i = 0;
        const sleeps: number[] = [];
        const result = await watchReview(async () => parseTheme(themeBody([{ version: '2.0.0', status: states[i++] }]), 'mt1'), '2.0.0', {
            initialDelayMs: 10_000,
            maxDelayMs: 25_000,
            factor: 2,
            sleep: async (ms) => {
                sleeps.push(ms);
            },
        });
        expect(sleeps).toEqual([10_000, 20_000, 25_000, 25_000]);
        expect(result).toMatchObject({ timedOut: false, polls: 5, version: { state: 'approved' } });
    });

    it('retries transient errors and reports a timeout while still pending', async () => {
        let now = 0;
        let calls = 0;
        const result = await watchReview(
            async () => {
                calls++;
                if (calls === 2) throw Object.assign(new (await import('../src/lib/errors')).CliError('network_error', 'down'), {});
                return parseTheme(themeBody([{ version: '2.0.0', status: 'pending_review' }]), 'mt1');
            },
            '2.0.0',
            {
                initialDelayMs: 1000,
                timeoutMs: 5000,
                now: () => now,
                sleep: async (ms) => {
                    now += ms;
                },
            },
        );
        expect(result.timedOut).toBe(true);
        expect(result.version.state).toBe('pending');
    });

    it('does not retry errors that waiting cannot fix', async () => {
        const { CliError } = await import('../src/lib/errors');
        await expect(
            watchReview(async () => {
                throw new CliError('marketplace_review_unavailable', 'no');
            }, '1.0.0', { sleep: async () => undefined }),
        ).rejects.toMatchObject({ type: 'marketplace_review_unavailable' });
    });
});

describe('review commands (mocked HTTP)', () => {
    const dirs: string[] = [];
    let dir: string;
    beforeEach(async () => {
        dir = await makeTempDir();
        dirs.push(dir);
        await writeFiles(dir, { 'crafter-manifest.json': JSON.stringify({ marketplaceThemeId: 'mt1', themeVersion: '1.2.0' }) });
        process.exitCode = undefined;
    });
    afterEach(() => {
        process.exitCode = undefined;
    });
    afterAll(async () => {
        for (const d of dirs) await fs.remove(d);
    });

    it('publish submits the version, then shows the pending state; exit code 0 without --watch', async () => {
        const { api, seen } = mockHttp({
            'POST /marketplace/themes/mt1/publish': () => ok({ success: true, message: 'ok' }),
            'GET /marketplace/themes/mt1': () => ok(themeBody([{ version: '1.2.0', status: 'pending_review', createdAt: '2026-11-27T09:00:00Z' }])),
        });
        const { cmd, out } = setup(Publish, { api, dir, flags: { message: 'New header' } });
        const res = await cmd.run();
        const post = seen.find((r) => r.method === 'POST')!;
        expect(post.body).toEqual({ version: '1.2.0', releaseNotes: 'New header' });
        expect(post.headers?.Authorization).toBe('Bearer crft_at_x');
        expect(res).toMatchObject({ submitted: true, version: '1.2.0', state: 'pending', exitCode: 0 });
        expect(out.join('\n')).toContain('pending review');
        expect(process.exitCode).toBeUndefined();
    });

    it('publish --watch polls until rejected, shows the reviewer comment and exits 11', async () => {
        const { api, seen } = mockHttp({
            'POST /marketplace/themes/mt1/publish': () => ok({ success: true }),
            'GET /marketplace/themes/mt1': () => [
                ok(themeBody([{ version: '1.3.0', status: 'pending_review' }])),
                ok(themeBody([{ version: '1.3.0', status: 'pending_review' }])),
                ok(themeBody([{ version: '1.3.0', status: 'rejected', reviewNote: 'Images are missing alt text.', reviewedAt: '2026-11-27T12:00:00Z' }])),
            ],
        });
        const { cmd, out, sleeps } = setup(Publish, { api, dir, flags: { version: '1.3.0', watch: true } });
        const res = await cmd.run();
        expect(seen.filter((r) => r.method === 'GET')).toHaveLength(3);
        expect(sleeps).toEqual([10_000, 15_000]);
        expect(res).toMatchObject({ state: 'rejected', exitCode: 11, comments: [{ body: 'Images are missing alt text.' }] });
        expect(out.join('\n')).toContain('Images are missing alt text.');
        expect(process.exitCode).toBe(11);
    });

    it('publish maps a duplicate version to a clear error', async () => {
        const { api } = mockHttp({ 'POST /marketplace/themes/mt1/publish': () => fail(409, 'theme_version_already_exists') });
        const { cmd } = setup(Publish, { api, dir, flags: { version: '1.0.0' } });
        await expect(cmd.run()).rejects.toMatchObject({ type: 'theme_version_already_exists', message: expect.stringContaining('1.0.0') });
    });

    it('publish without a version and without a manifest version fails in non-interactive mode', async () => {
        await writeFiles(dir, { 'crafter-manifest.json': JSON.stringify({ marketplaceThemeId: 'mt1' }) });
        const { api, seen } = mockHttp({});
        const { cmd } = setup(Publish, { api, dir });
        await expect(cmd.run()).rejects.toMatchObject({ type: 'version_required' });
        expect(seen).toEqual([]);
    });

    it('theme submit behaves like publish', async () => {
        const { api, seen } = mockHttp({
            'POST /marketplace/themes/mt1/publish': () => ok({ success: true }),
            'GET /marketplace/themes/mt1': () => ok(themeBody([{ version: '1.2.0', status: 'pending_review' }])),
        });
        const { cmd } = setup(ThemeSubmit, { api, dir });
        await cmd.run();
        expect(seen.map((r) => r.method)).toEqual(['POST', 'GET']);
    });

    it('a CLI token rejected by the marketplace endpoint is reported as unsupported, not as a bad CI token', async () => {
        const { api } = mockHttp({ 'POST /marketplace/themes/mt1/publish': () => fail(401, 'invalid_access_token') }, { ci: true });
        const { cmd } = setup(Publish, { api, dir, flags: { version: '1.2.0' } });
        await expect(cmd.run()).rejects.toMatchObject({ type: 'marketplace_review_unavailable' });
    });

    it('status shows the newest version by default and sets the exit code for each state', async () => {
        for (const [status, code] of [
            ['published', undefined],
            ['pending_review', 10],
            ['rejected', 11],
            ['changes_requested', 12],
        ] as const) {
            process.exitCode = undefined;
            const { api } = mockHttp({
                'GET /marketplace/themes/mt1': () =>
                    ok(
                        themeBody([
                            { version: '1.0.0', status: 'published', createdAt: '2026-11-01T00:00:00Z' },
                            { version: '1.1.0', status, createdAt: '2026-11-25T00:00:00Z' },
                        ]),
                    ),
            });
            const { cmd } = setup(Status, { api, dir });
            const res = await cmd.run();
            expect(res.version).toBe('1.1.0');
            expect(process.exitCode).toBe(code);
            expect(res.exitCode).toBe(code ?? 0);
        }
    });

    it('status <version> reads that version; an unknown version is an error', async () => {
        const { api } = mockHttp({ 'GET /marketplace/themes/mt1': () => ok(themeBody([{ version: '1.0.0', status: 'published', reviewNote: 'Looks great.' }])) });
        const { cmd, out } = setup(Status, { api, dir, args: { version: '1.0.0' } });
        expect(await cmd.run()).toMatchObject({ version: '1.0.0', state: 'approved', comments: [{ body: 'Looks great.' }] });
        expect(out.join('\n')).toContain('Looks great.');
        const missing = setup(Status, { api, dir, args: { version: '9.9.9' } });
        await expect(missing.cmd.run()).rejects.toMatchObject({ type: 'theme_version_not_found' });
    });

    it('status --watch gives up after the timeout with exit code 10', async () => {
        const { api } = mockHttp({ 'GET /marketplace/themes/mt1': () => ok(themeBody([{ version: '1.0.0', status: 'pending_review' }])) });
        const { cmd, out } = setup(Status, { api, dir, flags: { watch: true, timeout: 1, interval: 30 } });
        let now = 0;
        const realNow = Date.now;
        Date.now = () => now;
        cmd.sleep = async (ms: number) => {
            now += ms;
        };
        try {
            const res = await cmd.run();
            expect(res).toMatchObject({ timedOut: true, state: 'pending', exitCode: 10 });
            expect(out.join('\n')).toContain('Stopped waiting');
        } finally {
            Date.now = realNow;
        }
    });

    it('status reports the anonymous (public) theme view as unavailable review data', async () => {
        const { api } = mockHttp({ 'GET /marketplace/themes/mt1': () => ok({ id: 'mt1', name: 'Aurora', status: 'published' }) });
        const { cmd } = setup(Status, { api, dir });
        await expect(cmd.run()).rejects.toMatchObject({ type: 'marketplace_review_unavailable' });
    });

    it('versions lists every version with status, dates and comments', async () => {
        const { api } = mockHttp({
            'GET /marketplace/themes/mt1': () =>
                ok(
                    themeBody([
                        { version: '1.0.0', status: 'published', createdAt: '2026-11-01T00:00:00Z', reviewedAt: '2026-11-02T00:00:00Z' },
                        { version: '1.1.0', status: 'rejected', createdAt: '2026-11-20T00:00:00Z', reviewNote: 'Broken footer links.' },
                        { version: '1.2.0', status: 'pending_review', createdAt: '2026-11-26T00:00:00Z' },
                    ]),
                ),
        });
        const { cmd, out } = setup(Versions, { api, dir });
        const res = await cmd.run();
        expect(res.versions.map((v: any) => [v.version, v.state])).toEqual([
            ['1.2.0', 'pending'],
            ['1.1.0', 'rejected'],
            ['1.0.0', 'approved'],
        ]);
        expect(res.theme.latestPublishedVersion).toBe('1.0.0');
        const text = out.join('\n');
        expect(text).toContain('Broken footer links.');
        expect(text).toContain('(live)');
        expect(process.exitCode).toBeUndefined();
    });

    it('versions with no submissions prints a hint', async () => {
        const { api } = mockHttp({ 'GET /marketplace/themes/mt1': () => ok(themeBody([])) });
        const { cmd, out } = setup(Versions, { api, dir });
        expect((await cmd.run()).versions).toEqual([]);
        expect(out.join('\n')).toContain('no submitted versions');
    });
});

describe('theme share (preview link)', () => {
    it('builds the link with the preview token on the store origin', () => {
        expect(storeOrigin('shop.example.com')).toBe('https://shop.example.com');
        expect(storeOrigin('http://shop.example.com/x')).toBe('https://shop.example.com');
        expect(storeOrigin('')).toBeNull();
        expect(previewLink('https://shop.example.com', '/products?sort=new', 'tok')).toBe('https://shop.example.com/products?sort=new&preview_token=tok');
    });

    it('mints a preview token for the development theme', async () => {
        const { api, seen } = mockHttp({
            'GET /v2/theme-dev/stores/w1/themes': () => ok({ success: true, data: [{ id: 'dev1', name: 'Development theme', role: 'development', rev: 3 }] }),
            'POST /v2/theme-dev/sessions/dev1/preview-token': () => ok({ success: true, data: { token: 'ptok', expiresAt: '2026-11-27T13:00:00Z', expiresIn: 3600 } }),
        });
        const { cmd, out } = setup(ThemeShare, { api, dir: path.resolve('.'), flags: { page: '/' } });
        cmd.resolveStore = async () => 'w1';
        cmd.allowedStores = async () => [{ id: 'w1', name: 'Shop', url: 'shop.example.com' }];
        const res = await cmd.run();
        expect(seen.find((r) => r.method === 'POST')?.body).toEqual({ websiteId: 'w1' });
        expect(res.url).toBe('https://shop.example.com/?preview_token=ptok');
        expect(out[0]).toBe('https://shop.example.com/?preview_token=ptok');
    });

    it('fails without a development theme', async () => {
        const { api } = mockHttp({ 'GET /v2/theme-dev/stores/w1/themes': () => ok({ success: true, data: [] }) });
        const { cmd } = setup(ThemeShare, { api, dir: path.resolve('.') });
        cmd.resolveStore = async () => 'w1';
        await expect(cmd.run()).rejects.toMatchObject({ type: 'theme_not_found' });
    });
});
