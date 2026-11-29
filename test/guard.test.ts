import { afterAll, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import * as fs from 'fs-extra';
import { assertLiveWriteAllowed, assertThemeFolder, confirmBulkDelete, inspectThemeFolder, isBulkDelete, requireConfirmation } from '../src/theme/guard';
import { setLang, resetLang } from '../src/lib/i18n';
import { makeTempDir, writeFiles } from './helpers';

const live = { id: 't', name: 'Ana tema', role: 'live' as const };
const base = { action: 'push' as const, force: false, interactive: true, allowLive: false, confirm: vi.fn(async () => true) };

describe('live theme guard', () => {
    it('does not prompt or send allowLive for a non-live theme', async () => {
        const confirm = vi.fn();
        await expect(assertLiveWriteAllowed({ ...base, theme: { ...live, role: 'unpublished' }, confirm })).resolves.toBe(false);
        expect(confirm).not.toHaveBeenCalled();
    });

    it('refuses a live theme without --allow-live', async () => {
        await expect(assertLiveWriteAllowed({ ...base, theme: live })).rejects.toMatchObject({ type: 'live_theme_protected' });
    });

    it('with --allow-live in interactive mode it asks for confirmation; declining aborts', async () => {
        const yes = vi.fn(async () => true);
        await expect(assertLiveWriteAllowed({ ...base, theme: live, allowLive: true, confirm: yes })).resolves.toBe(true);
        expect(yes).toHaveBeenCalledOnce();
        await expect(assertLiveWriteAllowed({ ...base, theme: live, allowLive: true, confirm: async () => false })).rejects.toMatchObject({ type: 'aborted' });
    });

    it('in --no-interactive mode --allow-live alone is not enough, --force is required', async () => {
        await expect(assertLiveWriteAllowed({ ...base, theme: live, allowLive: true, interactive: false })).rejects.toMatchObject({ type: 'confirmation_required' });
        const confirm = vi.fn();
        await expect(assertLiveWriteAllowed({ ...base, theme: live, allowLive: true, interactive: false, force: true, confirm })).resolves.toBe(true);
        expect(confirm).not.toHaveBeenCalled();
    });

    it('delete/publish confirmation: --force when non-interactive', async () => {
        await expect(requireConfirmation({ force: false, interactive: false, message: 'x', confirm: async () => true })).rejects.toMatchObject({ type: 'confirmation_required' });
        await expect(requireConfirmation({ force: true, interactive: false, message: 'x', confirm: async () => false })).resolves.toBeUndefined();
    });
});

describe('folder guard (push/dev/pull --delete)', () => {
    const dirs: string[] = [];
    const tmp = async (files: Record<string, string>) => {
        const dir = await makeTempDir();
        dirs.push(dir);
        await writeFiles(dir, files);
        return dir;
    };
    afterAll(async () => {
        resetLang();
        for (const d of dirs) await fs.remove(d);
    });

    it('a folder with layout/theme.liquid and templates/ or sections/ is a theme', async () => {
        expect(inspectThemeFolder(await tmp({ 'layout/theme.liquid': '', 'templates/index.json': '{}' }))).toBe('theme');
        expect(inspectThemeFolder(await tmp({ 'layout/theme.liquid': '', 'sections/a.liquid': '' }))).toBe('theme');
        const dir = await tmp({ 'layout/theme.liquid': '', 'templates/index.json': '{}' });
        expect(() => assertThemeFolder(dir)).not.toThrow();
    });

    it('refuses with the path when theme files are missing', async () => {
        setLang('tr');
        const noLayout = await tmp({ 'templates/index.json': '{}' });
        expect(() => assertThemeFolder(noLayout)).toThrow(`Bu klasör bir tema değil: ${path.resolve(noLayout)}. --path ile tema klasörünü verin.`);
        const onlyLayout = await tmp({ 'layout/theme.liquid': '' });
        try {
            assertThemeFolder(onlyLayout);
            expect.unreachable();
        } catch (e: any) {
            expect(e.type).toBe('not_a_theme_folder');
            expect(e.details).toEqual({ path: path.resolve(onlyLayout), reason: 'not_theme' });
        }
        setLang('en');
        expect(() => assertThemeFolder(noLayout)).toThrow(`This folder is not a theme: ${path.resolve(noLayout)}. Pass the theme folder with --path.`);
    });

    it('the CLI repo (package.json name or .git + CLI sources) is refused even with theme files', async () => {
        const byName = await tmp({ 'package.json': JSON.stringify({ name: '@crafter-cms/cli' }), 'layout/theme.liquid': '', 'templates/x.json': '{}' });
        expect(inspectThemeFolder(byName)).toBe('cli_repo');
        const byNewName = await tmp({ 'package.json': JSON.stringify({ name: '@crafterhq/cli' }), 'layout/theme.liquid': '', 'templates/x.json': '{}' });
        expect(inspectThemeFolder(byNewName)).toBe('cli_repo');
        expect(() => assertThemeFolder(byName)).toThrow(expect.objectContaining({ type: 'not_a_theme_folder', details: { path: path.resolve(byName), reason: 'cli_repo' } }));
        const byGit = await tmp({ '.git/HEAD': 'ref: refs/heads/main', 'src/base-command.ts': '', 'src/commands/theme/push.ts': '' });
        expect(inspectThemeFolder(byGit)).toBe('cli_repo');
        // A theme with its own git repo is fine
        const themeRepo = await tmp({ '.git/HEAD': 'x', 'package.json': '{"name":"my-theme"}', 'layout/theme.liquid': '', 'sections/a.liquid': '' });
        expect(inspectThemeFolder(themeRepo)).toBe('theme');
    });

    it('this repo itself is refused (incident: push from the CLI folder)', () => {
        expect(inspectThemeFolder(path.resolve(__dirname, '..'))).toBe('cli_repo');
    });

    it('pull: requireTheme=false allows an empty folder but not the CLI repo', async () => {
        const empty = await tmp({});
        expect(() => assertThemeFolder(empty, { requireTheme: false })).not.toThrow();
        expect(() => assertThemeFolder(empty)).toThrow(expect.objectContaining({ type: 'not_a_theme_folder' }));
        expect(() => assertThemeFolder(path.resolve(__dirname, '..'), { requireTheme: false })).toThrow(expect.objectContaining({ type: 'not_a_theme_folder' }));
    });
});

describe('mass delete guard (push)', () => {
    const paths = (n: number) => Array.from({ length: n }, (_, i) => `snippets/s${i}.liquid`);
    const base = { themeName: 'Starter v2', force: false, interactive: true };

    it('thresholds: more than 20 files or more than 30% of remote files', () => {
        expect(isBulkDelete(0, 0)).toBe(false);
        expect(isBulkDelete(20, 1000)).toBe(false);
        expect(isBulkDelete(21, 1000)).toBe(true);
        expect(isBulkDelete(3, 10)).toBe(false);
        expect(isBulkDelete(4, 10)).toBe(true);
        expect(isBulkDelete(72, 72)).toBe(true);
    });

    it('does not prompt below the threshold', async () => {
        const confirm = vi.fn(async () => false);
        await expect(confirmBulkDelete({ ...base, paths: paths(2), remoteTotal: 72, confirm })).resolves.toBeUndefined();
        expect(confirm).not.toHaveBeenCalled();
    });

    it('in interactive mode asks for confirmation with counts; declining aborts the whole run', async () => {
        setLang('tr');
        const confirm = vi.fn(async () => false);
        await expect(confirmBulkDelete({ ...base, paths: paths(72), remoteTotal: 72, confirm })).rejects.toMatchObject({ type: 'aborted' });
        expect(confirm).toHaveBeenCalledOnce();
        const msg = confirm.mock.calls[0][0] as unknown as string;
        expect(msg).toContain('72 dosya silinecek');
        expect(msg).toContain('sunucudaki 72 dosyanın %100');
        await expect(confirmBulkDelete({ ...base, paths: paths(5), remoteTotal: 10, confirm: async () => true })).resolves.toBeUndefined();
        resetLang();
    });

    it('--no-interactive mode requires --force; the error includes the counts', async () => {
        setLang('en');
        const confirm = vi.fn(async () => true);
        const err = await confirmBulkDelete({ ...base, interactive: false, paths: paths(30), remoteTotal: 100, confirm }).catch((e) => e);
        expect(err).toMatchObject({ type: 'confirmation_required', details: { delete: 30, remoteTotal: 100 } });
        expect(err.message).toContain('30 file(s) will be deleted');
        expect(err.message).toContain('30% of the 100 files');
        expect(err.message).toContain('--force');
        expect(confirm).not.toHaveBeenCalled();
        await expect(confirmBulkDelete({ ...base, interactive: false, force: true, paths: paths(30), remoteTotal: 100, confirm })).resolves.toBeUndefined();
        resetLang();
    });
});
