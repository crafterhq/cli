import { afterAll, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import * as fs from 'fs-extra';
import ThemePush from '../src/commands/theme/push';
import ThemeDev from '../src/commands/theme/dev';
import { makeTempDir, writeFiles } from './helpers';

/** Builds the command without oclif parsing; the API is faked and calls are recorded */
function setup<T extends ThemePush | ThemeDev>(Cmd: new (argv: string[], config: any) => T, flags: Record<string, unknown>, remoteFiles: string[]) {
    const calls: string[] = [];
    const fakeApi = {
        get: vi.fn(async (url: string) => {
            calls.push(`GET ${url}`);
            return { rev: 1, files: remoteFiles.map((p) => ({ path: p, sha256: 'x', size: 1 })) };
        }),
        post: vi.fn(async (url: string, body: any) => {
            calls.push(`POST ${url}`);
            if (url.endsWith('/diff')) {
                const local = Object.keys(body.files);
                return { rev: 1, upload: local, delete: remoteFiles.filter((p) => !local.includes(p)), unchanged: 0, ignored: [] };
            }
            return { rev: 2, deleted: [], reverted: [], notFound: [] };
        }),
        put: vi.fn(async (url: string) => {
            calls.push(`PUT ${url}`);
            return { rev: 2, written: [] };
        }),
    };
    const cmd = new Cmd([], {} as any) as any;
    cmd.flags = { interactive: false, force: false, nodelete: false, 'allow-live': false, ...flags };
    cmd.environment = async () => ({ apiUrl: 'https://api.example.com', siteUrl: '', appUrl: '', ignore: [], only: [] });
    cmd.api = async () => fakeApi;
    cmd.resolveStore = async () => 'w1';
    cmd.resolveTheme = async () => ({ id: 't1', name: 'Starter v2', role: 'unpublished', rev: 1 });
    cmd.info = () => undefined;
    const quiet: any = { text: '', start: () => quiet, stop: () => quiet, succeed: () => quiet, fail: () => quiet };
    cmd.spinner = () => quiet;
    return { cmd, calls };
}

const remote72 = Array.from({ length: 72 }, (_, i) => `sections/s${i}.liquid`);

describe('theme push / dev guards (command level)', () => {
    const dirs: string[] = [];
    afterAll(async () => {
        for (const d of dirs) await fs.remove(d);
    });

    it('push from the CLI repo is refused without any API call (incident replay)', async () => {
        const { cmd, calls } = setup(ThemePush, { path: path.resolve(__dirname, '..') }, remote72);
        await expect(cmd.run()).rejects.toMatchObject({ type: 'not_a_theme_folder' });
        expect(calls).toEqual([]);
    });

    it('dev from a non-theme folder is refused', async () => {
        const dir = await makeTempDir();
        dirs.push(dir);
        await writeFiles(dir, { 'index.ts': '' });
        const { cmd, calls } = setup(ThemeDev, { path: dir }, remote72);
        await expect(cmd.run()).rejects.toMatchObject({ type: 'not_a_theme_folder' });
        expect(calls).toEqual([]);
    });

    it('on mass delete in --no-interactive mode nothing is uploaded/deleted without --force; --force continues', async () => {
        const dir = await makeTempDir();
        dirs.push(dir);
        await writeFiles(dir, { 'layout/theme.liquid': '<html></html>', 'templates/index.json': '{}' });
        const blocked = setup(ThemePush, { path: dir }, remote72);
        await expect(blocked.cmd.run()).rejects.toMatchObject({ type: 'confirmation_required', details: { delete: 72, remoteTotal: 72 } });
        expect(blocked.calls.some((c) => c.startsWith('PUT') || c.endsWith('/delete'))).toBe(false);

        const forced = setup(ThemePush, { path: dir, force: true }, remote72);
        const res = await forced.cmd.run();
        expect(forced.calls.some((c) => c.startsWith('PUT'))).toBe(true);
        expect(forced.calls.some((c) => c.endsWith('/files/delete'))).toBe(true);
        expect(res.uploaded).toEqual(expect.arrayContaining(['layout/theme.liquid', 'templates/index.json']));
    });

    it('no confirmation needed with --nodelete', async () => {
        const dir = await makeTempDir();
        dirs.push(dir);
        await writeFiles(dir, { 'layout/theme.liquid': '', 'sections/a.liquid': '' });
        const { cmd, calls } = setup(ThemePush, { path: dir, nodelete: true }, remote72);
        await expect(cmd.run()).resolves.toBeDefined();
        expect(calls.some((c) => c.endsWith('/files/delete'))).toBe(false);
    });
});
