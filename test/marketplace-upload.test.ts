import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs-extra';
import { CrafterApi } from '../src/api/client';
import { HttpRequest, HttpResponse } from '../src/api/http';
import Publish from '../src/commands/publish';
import { createHash } from 'crypto';
import { loginCommandFor } from '../src/auth/pkce';
import { describeApiError } from '../src/lib/errors';
import { hasMarketplaceThemeId, marketplaceReadiness, PUBLISH_BLOCKING, readinessOffenses } from '../src/marketplace/readiness';
import { mapLimit, pullMarketplaceTheme } from '../src/marketplace/pull';
import { buildMarketplaceBundle, isMarketplacePackageFile, marketplaceUploadApi, previewRefreshDelayMs, syncMarketplaceTheme } from '../src/marketplace/upload';
import { buildIgnoreMatcher, IgnoreMatcher } from '../src/utils/ignore';
import { buildMultipartFile } from '../src/utils/multipart';
import listZipEntries from './zip-reader';
import { makeTempDir, writeFiles } from './helpers';

const API = 'https://api.example.com';
const ok = (data: any, status = 200): HttpResponse => ({ status, headers: {}, data });
const fail = (status: number, type: string, details?: any): HttpResponse => ({ status, headers: {}, data: { success: false, type, message: 'server text', details } });

function mockApi(routes: Record<string, (req: HttpRequest) => HttpResponse>) {
    const seen: HttpRequest[] = [];
    const transport = async (req: HttpRequest): Promise<HttpResponse> => {
        seen.push(req);
        const handler = routes[`${req.method} ${new URL(req.url).pathname}`];
        return handler ? handler(req) : fail(404, 'not_found');
    };
    const auth = { getAccessToken: async () => 'crft_at_x', refreshAfterFailure: async () => null };
    return { api: new CrafterApi({ apiUrl: API, auth, transport }), seen };
}

const THEME = {
    'crafter-manifest.json': JSON.stringify({ marketplaceThemeId: 'mt1', themeVersion: '1.2.0' }),
    'layout/theme.liquid': '<html></html>',
    'assets/theme.css': 'body{}',
    'CHANGELOG.md': '# Changelog\n\n## 1.2.0\n- New header\n',
    'listing/en.md': '---\ntagline: Aurora\n---\n## Overview\n',
    'listing/screenshots/cover.png': 'png',
};

const dirs: string[] = [];
let dir: string;
beforeEach(async () => {
    dir = await makeTempDir();
    dirs.push(dir);
});
afterEach(() => {
    process.exitCode = undefined;
});
afterAll(async () => {
    for (const d of dirs) await fs.remove(d);
});

describe('scopes', () => {
    it('builds the exact login command: default scopes plus the required ones', () => {
        expect(loginCommandFor(['themes:publish'])).toBe('crafter login --scope themes:read themes:write marketplace:read marketplace:submit marketplace:write themes:publish');
        expect(loginCommandFor(['marketplace:write'])).toBe('crafter login --scope themes:read themes:write marketplace:read marketplace:submit marketplace:write');
    });

    it('a missing-scope error prints that command', () => {
        const text = describeApiError(403, 'cli_token_scope_missing', undefined, { required: ['marketplace:write'] });
        expect(text).toContain('marketplace:write');
        expect(text).toContain('crafter login --scope themes:read themes:write marketplace:read marketplace:submit marketplace:write');
    });
});

describe('marketplace zip (ignore rules)', () => {
    it('includes the manifest, listing and CHANGELOG, honours .crafterignore and drops dotfiles and non-package listing files', async () => {
        await writeFiles(dir, {
            ...THEME,
            '.crafterignore': 'assets/*.map\nsrc/\nCHANGELOG.md\nlisting/\n',
            'assets/theme.css.map': 'map',
            'src/app.js': 'x',
            '.env': 'SECRET=1',
            'listing/README.md': 'not a listing',
            'crafter.theme.toml': 'x',
            'old.zip': 'zip',
        });
        const bundle = await buildMarketplaceBundle(dir);
        expect(listZipEntries(bundle.zip).sort()).toEqual(
            ['CHANGELOG.md', 'assets/theme.css', 'crafter-manifest.json', 'layout/theme.liquid', 'listing/en.md', 'listing/screenshots/cover.png'].sort(),
        );
        expect(bundle.files).toHaveLength(6);
    });

    it('applies extra ignore patterns and fails when nothing is left', async () => {
        await writeFiles(dir, { 'layout/theme.liquid': 'x' });
        await expect(buildMarketplaceBundle(dir, ['layout/'])).rejects.toMatchObject({ type: 'no_theme_files' });
    });

    it('decides watcher paths like the zip walk', () => {
        const ignore = new IgnoreMatcher(['CHANGELOG.md', 'listing/', 'src/']);
        expect(isMarketplacePackageFile('CHANGELOG.md', ignore)).toBe(true);
        expect(isMarketplacePackageFile('listing/en.md', ignore)).toBe(true);
        expect(isMarketplacePackageFile('listing/README.md', ignore)).toBe(false);
        expect(isMarketplacePackageFile('src/app.js', ignore)).toBe(false);
        expect(isMarketplacePackageFile('.env', ignore)).toBe(false);
        expect(isMarketplacePackageFile('crafter-manifest.json', ignore)).toBe(true);
    });
});

describe('marketplace upload requests', () => {
    it('builds a multipart body with one file field', () => {
        const form = buildMultipartFile('file', 'theme.zip', 'application/zip', Buffer.from('ZIPDATA'));
        expect(form.contentType).toMatch(/^multipart\/form-data; boundary=/);
        const text = form.body.toString('utf8');
        expect(text).toContain('name="file"; filename="theme.zip"');
        expect(text).toContain('Content-Type: application/zip');
        expect(text).toContain('ZIPDATA');
    });

    it('POSTs the zip to /sync with the multipart content type and reports counts and preview url', async () => {
        await writeFiles(dir, THEME);
        const { api, seen } = mockApi({ 'POST /marketplace/themes/mt1/sync': () => ok({ success: true, message: 'synced', uploadedFiles: 6, deletedFiles: 1, preview: { url: 'https://preview.example/mt1', expiresAt: '2026-12-10T12:00:00.000Z' } }) });
        const res = await syncMarketplaceTheme(api, 'mt1', dir);
        const req = seen[0];
        expect(req.headers?.['Content-Type']).toMatch(/^multipart\/form-data; boundary=/);
        expect(req.headers?.Authorization).toBe('Bearer crft_at_x');
        expect(Buffer.isBuffer(req.body)).toBe(true);
        expect(res).toMatchObject({ files: 6, uploadedFiles: 6, deletedFiles: 1, previewUrl: 'https://preview.example/mt1', previewExpiresAt: '2026-12-10T12:00:00.000Z' });
    });

    it('previewUrl is null when the server returns none', async () => {
        await writeFiles(dir, THEME);
        const { api } = mockApi({ 'POST /marketplace/themes/mt1/sync': () => ok({ success: true, message: 'synced' }) });
        expect((await syncMarketplaceTheme(api, 'mt1', dir)).previewUrl).toBeNull();
    });

    it('sends single files as base64 and deletes by key', async () => {
        const { api, seen } = mockApi({
            'PUT /marketplace/themes/mt1/file': () => ok({ success: true }),
            'DELETE /marketplace/themes/mt1/file': () => ok({ success: true }),
        });
        await marketplaceUploadApi.putFile(api, 'mt1', 'assets/a.css', Buffer.from('a{}'));
        await marketplaceUploadApi.deleteFile(api, 'mt1', 'assets/a.css');
        expect(seen[0].body).toEqual({ key: 'assets/a.css', content: Buffer.from('a{}').toString('base64'), encoding: 'base64' });
        expect(seen[1].body).toEqual({ key: 'assets/a.css' });
    });

    it('maps a missing scope and a foreign theme to clear errors', async () => {
        await writeFiles(dir, THEME);
        const scope = mockApi({ 'POST /marketplace/themes/mt1/sync': () => fail(403, 'cli_token_scope_missing', { required: ['marketplace:write'] }) });
        await expect(syncMarketplaceTheme(scope.api, 'mt1', dir)).rejects.toThrow(/crafter login --scope .*marketplace:write/);
        const missing = mockApi({ 'POST /marketplace/themes/mt1/sync': () => fail(404, 'theme_not_found') });
        await expect(syncMarketplaceTheme(missing.api, 'mt1', dir)).rejects.toMatchObject({ type: 'theme_not_found' });
    });
});

describe('marketplace readiness', () => {
    it('reports nothing for a complete package', async () => {
        await writeFiles(dir, THEME);
        expect(await marketplaceReadiness(dir)).toEqual([]);
    });

    it('reports every missing piece', async () => {
        await writeFiles(dir, { 'layout/theme.liquid': 'x', 'crafter-manifest.json': JSON.stringify({ themeVersion: '1.2.0' }) });
        const codes = (await marketplaceReadiness(dir)).map((i) => i.code).sort();
        expect(codes).toEqual(['changelog_missing', 'listing_en_missing', 'marketplace_theme_id_missing', 'screenshots_missing']);
    });

    it('checks that CHANGELOG.md mentions the manifest version and that screenshots are images', async () => {
        await writeFiles(dir, { ...THEME, 'CHANGELOG.md': '# Changelog\n\n## 1.1.0\n' });
        await fs.remove(`${dir}/listing/screenshots/cover.png`);
        await writeFiles(dir, { 'listing/screenshots/notes.txt': 'x' });
        const codes = (await marketplaceReadiness(dir)).map((i) => i.code).sort();
        expect(codes).toEqual(['changelog_version_missing', 'screenshots_missing']);
    });

    it('theme check findings are warnings, or errors with --marketplace', async () => {
        await writeFiles(dir, { 'layout/theme.liquid': 'x' });
        const warnings = await readinessOffenses(dir, false);
        expect(warnings.length).toBe(4);
        expect(new Set(warnings.map((o) => o.severity))).toEqual(new Set(['warning']));
        expect(new Set((await readinessOffenses(dir, true)).map((o) => o.severity))).toEqual(new Set(['error']));
        expect(warnings.map((o) => o.file).sort()).toEqual(['CHANGELOG.md', 'crafter-manifest.json', 'listing/en.md', 'listing/screenshots']);
    });

    it('theme check stays silent for store-only themes: the gate is marketplaceThemeId in the manifest', async () => {
        await writeFiles(dir, { 'crafter-manifest.json': JSON.stringify({ themeVersion: '1.0.0' }) });
        expect(await hasMarketplaceThemeId(dir)).toBe(false);
        await writeFiles(dir, { 'crafter-manifest.json': JSON.stringify({ marketplaceThemeId: 'mt1' }) });
        expect(await hasMarketplaceThemeId(dir)).toBe(true);
    });

    it('maps the backend error types of the write endpoints', async () => {
        await writeFiles(dir, THEME);
        for (const [type, status, expected] of [['forbidden', 403, 'marketplace_write_forbidden'], ['theme_zip_empty', 400, 'theme_zip_empty'], ['file_size_exceeded', 413, 'file_size_exceeded']] as const) {
            const { api } = mockApi({ 'POST /marketplace/themes/mt1/sync': () => fail(status, type) });
            await expect(syncMarketplaceTheme(api, 'mt1', dir)).rejects.toMatchObject({ type: expected });
        }
    });

    it('only the changelog and the English listing block a submission', () => {
        expect(PUBLISH_BLOCKING).toEqual(['changelog_missing', 'listing_en_missing']);
    });
});

describe('publish uploads first', () => {
    function setup(api: CrafterApi, flags: Record<string, unknown>) {
        const out: string[] = [];
        const cmd = new Publish([], {} as any) as any;
        cmd.flags = { interactive: false, interval: 10, timeout: 60, path: dir, upload: true, ...flags };
        cmd.args = {};
        cmd.api = async () => api;
        cmd.log = (m = '') => out.push(String(m));
        cmd.info = (m = '') => out.push(String(m));
        const quiet: any = { text: '', start: () => quiet, stop: () => quiet, succeed: () => quiet, fail: () => quiet };
        cmd.spinner = () => quiet;
        return { cmd, out };
    }
    const routes = () => ({
        'POST /marketplace/themes/mt1/sync': () => ok({ success: true }),
        'POST /marketplace/themes/mt1/publish': () => ok({ success: true }),
        'GET /marketplace/themes/mt1': () => ok({ id: 'mt1', name: 'Aurora', status: 'published', versions: [{ version: '1.2.0', status: 'pending_review', createdAt: '2026-12-10T09:00:00Z' }] }),
    });

    it('syncs the folder, then submits the version', async () => {
        await writeFiles(dir, THEME);
        const { api, seen } = mockApi(routes());
        const { cmd } = setup(api, {});
        await cmd.run();
        expect(seen.map((r) => `${r.method} ${new URL(r.url).pathname}`).slice(0, 2)).toEqual(['POST /marketplace/themes/mt1/sync', 'POST /marketplace/themes/mt1/publish']);
    });

    it('--no-upload skips the sync', async () => {
        await writeFiles(dir, { 'crafter-manifest.json': THEME['crafter-manifest.json'] });
        const { api, seen } = mockApi(routes());
        const { cmd } = setup(api, { upload: false });
        await cmd.run();
        expect(seen.some((r) => r.url.endsWith('/sync'))).toBe(false);
    });

    it('stops before uploading when CHANGELOG.md or listing/en.md is missing', async () => {
        await writeFiles(dir, { 'crafter-manifest.json': THEME['crafter-manifest.json'], 'layout/theme.liquid': 'x' });
        const { api, seen } = mockApi(routes());
        const { cmd } = setup(api, {});
        await expect(cmd.run()).rejects.toMatchObject({ type: 'marketplace_not_ready', message: expect.stringMatching(/CHANGELOG\.md.*listing\/en\.md|listing\/en\.md.*CHANGELOG\.md/s) });
        expect(seen).toHaveLength(0);
    });
});

describe('theme pull --marketplace', () => {
    const md5 = (t: string) => createHash('md5').update(t).digest('hex');
    const file = (content: string, etag?: string) => () => ok({ key: '', encoding: 'base64', content: Buffer.from(content).toString('base64'), size: Buffer.byteLength(content), ...(etag ? { etag: `"${etag}"` } : {}) });

    it('downloads new and changed files, skips files whose MD5 equals the ETag, keeps the local manifest and honours ignore rules', async () => {
        await writeFiles(dir, { 'assets/same.css': 'same', 'assets/old.css': 'old', 'crafter-manifest.json': '{"local":true}' });
        const reads: string[] = [];
        const { api } = mockApi({
            'GET /marketplace/themes/mt1/files': () => ok({ success: true, files: ['assets/same.css', 'assets/old.css', 'layout/theme.liquid', 'crafter-manifest.json', 'src/app.js', '../evil.css', '.env'] }),
            'GET /marketplace/themes/mt1/file': (req) => {
                const key = new URL(req.url).searchParams.get('key')!;
                reads.push(key);
                const content = { 'assets/same.css': 'same', 'assets/old.css': 'new', 'layout/theme.liquid': '<html>' }[key] as string;
                return file(content, md5(content))();
            },
        });
        await fs.writeFile(`${dir}/.crafterignore`, 'src/\n');
        const res = await pullMarketplaceTheme(api, 'mt1', dir, { ignore: buildIgnoreMatcher(dir) });
        expect(res.downloaded).toEqual(['assets/old.css', 'layout/theme.liquid']);
        expect(res.unchanged).toEqual(['assets/same.css']);
        expect(res.skipped).toEqual(['crafter-manifest.json']);
        // Hidden files (.env) and paths outside the folder are never written: both are reported as unsafe
        expect(res.unsafe).toEqual(['../evil.css', '.env']);
        expect(reads.sort()).toEqual(['assets/old.css', 'assets/same.css', 'layout/theme.liquid']);
        expect(await fs.readFile(`${dir}/assets/old.css`, 'utf8')).toBe('new');
        expect(await fs.readFile(`${dir}/crafter-manifest.json`, 'utf8')).toBe('{"local":true}');
    });

    it('limits concurrency', async () => {
        let inFlight = 0;
        let peak = 0;
        const items = Array.from({ length: 12 }, (_, i) => i);
        await mapLimit(items, 4, async () => {
            peak = Math.max(peak, ++inFlight);
            await new Promise((r) => setTimeout(r, 5));
            inFlight--;
        });
        expect(peak).toBe(4);
    });

    it('maps a missing file to theme_file_read_error', async () => {
        const { api } = mockApi({ 'GET /marketplace/themes/mt1/file': () => fail(404, 'theme_file_read_error') });
        await expect(marketplaceUploadApi.readFile(api, 'mt1', 'a.css')).rejects.toMatchObject({ type: 'theme_file_read_error' });
    });
});

describe('dev preview', () => {
    it('requests a link and parses url and expiry', async () => {
        const { api, seen } = mockApi({ 'POST /marketplace/themes/mt1/dev-preview': () => ok({ url: 'https://p.example/?themeId=mt1&review_token=x', expiresAt: '2026-12-10T12:00:00.000Z' }) });
        const link = await marketplaceUploadApi.devPreview(api, 'mt1', 'default');
        expect(link).toEqual({ url: 'https://p.example/?themeId=mt1&review_token=x', expiresAt: '2026-12-10T12:00:00.000Z' });
        expect(seen[0].body).toEqual({ dataset: 'default' });
    });

    it('503 becomes theme_preview_unavailable', async () => {
        const { api } = mockApi({ 'POST /marketplace/themes/mt1/dev-preview': () => fail(503, 'theme_preview_unavailable') });
        await expect(marketplaceUploadApi.devPreview(api, 'mt1')).rejects.toMatchObject({ type: 'theme_preview_unavailable' });
    });

    it('sync returns the preview object when present', async () => {
        await writeFiles(dir, THEME);
        const { api } = mockApi({ 'POST /marketplace/themes/mt1/sync': () => ok({ success: true, preview: { url: 'https://p.example/x', expiresAt: '2026-12-10T12:00:00.000Z' } }) });
        expect(await syncMarketplaceTheme(api, 'mt1', dir)).toMatchObject({ previewUrl: 'https://p.example/x', previewExpiresAt: '2026-12-10T12:00:00.000Z' });
    });

    it('refreshes a few minutes before expiry, never sooner than 30 s', () => {
        const now = Date.parse('2026-12-10T10:00:00Z');
        expect(previewRefreshDelayMs('2026-12-10T12:00:00Z', now)).toBe(115 * 60_000);
        expect(previewRefreshDelayMs('2026-12-10T10:01:00Z', now)).toBe(30_000);
        expect(previewRefreshDelayMs(null, now)).toBe(60 * 60_000);
    });
});
