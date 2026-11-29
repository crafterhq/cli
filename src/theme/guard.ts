import * as fs from 'fs';
import * as path from 'path';
import { CliError } from '../lib/errors';
import { m } from '../lib/i18n';
import { ThemeSummary } from './api';

export interface LiveGuardInput {
    theme: Pick<ThemeSummary, 'name' | 'role' | 'id'>;
    allowLive: boolean;
    force: boolean;
    interactive: boolean;
    confirm: (message: string) => Promise<boolean>;
    action: 'push' | 'delete-files';
}

/**
 * Live theme guard (client side; the server also requires allowLive + themes:publish).
 * - Not live: allowed, allowLive is not sent.
 * - Live: --allow-live is required. Interactive mode also asks for confirmation; --no-interactive needs --force instead.
 * Returns the `allowLive` value to put in the request.
 */
export async function assertLiveWriteAllowed(input: LiveGuardInput): Promise<boolean> {
    if (input.theme.role !== 'live') return false;
    if (!input.allowLive) {
        throw new CliError(
            'live_theme_protected',
            m(`"${input.theme.name}" mağazanın canlı teması. Canlı temaya yazmak için --allow-live kullanın.`,
                `"${input.theme.name}" is the store's live theme. Use --allow-live to write to the live theme.`),
        );
    }
    if (input.force) return true;
    if (!input.interactive) {
        throw new CliError(
            'confirmation_required',
            m('Etkileşimli olmayan modda canlı temaya yazmak için --allow-live ile birlikte --force da verilmeli.',
                'In non-interactive mode, writing to the live theme needs --force together with --allow-live.'),
        );
    }
    const ok = await input.confirm(
        m(`"${input.theme.name}" CANLI tema. Değişiklikler müşterilere hemen görünür. Devam edilsin mi?`,
            `"${input.theme.name}" is the LIVE theme. Changes are visible to customers right away. Continue?`),
    );
    if (!ok) throw new CliError('aborted', m('İşlem iptal edildi.', 'Cancelled.'));
    return true;
}

/** Confirmation for hard-to-undo actions such as delete/publish: --force in non-interactive mode */
export async function requireConfirmation(o: { force: boolean; interactive: boolean; message: string; confirm: (message: string) => Promise<boolean> }): Promise<void> {
    if (o.force) return;
    if (!o.interactive) {
        throw new CliError('confirmation_required', m('Etkileşimli olmayan modda onay için --force verin.', 'Pass --force to confirm in non-interactive mode.'));
    }
    if (!(await o.confirm(o.message))) throw new CliError('aborted', m('İşlem iptal edildi.', 'Cancelled.'));
}

// ── Folder guard ─────────────────────────────────────────────────────────

/** The CLI's own package name: push/dev from this folder would upload repo files to the theme and delete the theme's files */
export const CLI_PACKAGE_NAME = '@crafterhq/cli';
/** Previous npm name, still recognised so older checkouts of the CLI repo are refused too */
const CLI_PACKAGE_NAMES = [CLI_PACKAGE_NAME, '@crafter-cms/cli'];

export type ThemeFolderKind = 'theme' | 'cli_repo' | 'not_theme';

function exists(p: string): boolean {
    try {
        fs.statSync(p);
        return true;
    } catch {
        return false;
    }
}

function isDir(p: string): boolean {
    try {
        return fs.statSync(p).isDirectory();
    } catch {
        return false;
    }
}

/** Whether this is the CLI source folder: package.json name @crafterhq/cli (or the old @crafter-cms/cli), or a .git folder with the CLI source layout */
export function isCliRepo(dir: string): boolean {
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
        if (CLI_PACKAGE_NAMES.includes(pkg?.name)) return true;
    } catch {
        // package.json missing or invalid
    }
    return exists(path.join(dir, '.git')) && isDir(path.join(dir, 'src', 'commands', 'theme')) && exists(path.join(dir, 'src', 'base-command.ts'));
}

/** Theme folder: layout/theme.liquid and templates/ or sections/ */
export function looksLikeTheme(dir: string): boolean {
    return exists(path.join(dir, 'layout', 'theme.liquid')) && (isDir(path.join(dir, 'templates')) || isDir(path.join(dir, 'sections')));
}

export function inspectThemeFolder(dir: string): ThemeFolderKind {
    if (isCliRepo(dir)) return 'cli_repo';
    return looksLikeTheme(dir) ? 'theme' : 'not_theme';
}

/**
 * Keeps push/dev (and pull --delete) from running in the wrong folder: the CLI repo is always refused;
 * with requireTheme (default) the folder must also contain theme files. A first pull into an empty folder is allowed.
 */
export function assertThemeFolder(dir: string, opts: { requireTheme?: boolean } = {}): void {
    const resolved = path.resolve(dir);
    const kind = inspectThemeFolder(resolved);
    if (kind === 'cli_repo') {
        throw new CliError(
            'not_a_theme_folder',
            m(`Bu klasör bir tema değil: ${resolved}. --path ile tema klasörünü verin. (Burası Crafter CLI'ın kendi kaynak klasörü.)`,
                `This folder is not a theme: ${resolved}. Pass the theme folder with --path. (This is the Crafter CLI's own source folder.)`),
            { details: { path: resolved, reason: 'cli_repo' } },
        );
    }
    if (kind === 'not_theme' && opts.requireTheme !== false) {
        throw new CliError(
            'not_a_theme_folder',
            m(`Bu klasör bir tema değil: ${resolved}. --path ile tema klasörünü verin. (Gerekenler: layout/theme.liquid ve templates/ ya da sections/ klasörü.)`,
                `This folder is not a theme: ${resolved}. Pass the theme folder with --path. (Required: layout/theme.liquid and a templates/ or sections/ folder.)`),
            { details: { path: resolved, reason: 'not_theme' } },
        );
    }
}

// ── Bulk delete guard ────────────────────────────────────────────────────

export const BULK_DELETE_MAX_FILES = 20;
export const BULK_DELETE_MAX_RATIO = 0.3;

/** Whether a delete counts as bulk: more than 20 files or more than 30% of the files on the server */
export function isBulkDelete(deleteCount: number, remoteTotal: number): boolean {
    if (deleteCount <= 0) return false;
    if (deleteCount > BULK_DELETE_MAX_FILES) return true;
    return remoteTotal > 0 && deleteCount / remoteTotal > BULK_DELETE_MAX_RATIO;
}

export interface BulkDeleteInput {
    themeName: string;
    /** Remote files to delete */
    paths: string[];
    /** Total number of files on the server */
    remoteTotal: number;
    force: boolean;
    interactive: boolean;
    confirm: (message: string) => Promise<boolean>;
}

/**
 * Asks for confirmation when a push would bulk-delete remote files (called before anything is uploaded).
 * Interactive mode prompts, --no-interactive requires --force; declining aborts the whole operation.
 */
export async function confirmBulkDelete(input: BulkDeleteInput): Promise<void> {
    const count = input.paths.length;
    if (!isBulkDelete(count, input.remoteTotal) || input.force) return;
    const total = Math.max(input.remoteTotal, count);
    const pct = Math.round((count / total) * 100);
    const sample = input.paths.slice(0, 5).join(', ') + (count > 5 ? ', …' : '');
    const summary = m(
        `"${input.themeName}" temasından ${count} dosya silinecek (sunucudaki ${total} dosyanın %${pct}'i; yerelde olmayanlar: ${sample}).`,
        `${count} file(s) will be deleted from "${input.themeName}" (${pct}% of the ${total} files on the server; missing locally: ${sample}).`,
    );
    if (!input.interactive) {
        throw new CliError(
            'confirmation_required',
            `${summary} ${m('Doğru klasörde olduğunuzdan emin olun. Onaylamak için --force, silmeden göndermek için --nodelete verin.', 'Make sure you are in the right folder. Pass --force to confirm, or --nodelete to push without deleting.')}`,
            { details: { delete: count, remoteTotal: total } },
        );
    }
    const ok = await input.confirm(`${summary} ${m('Devam edilsin mi?', 'Continue?')}`);
    if (!ok) throw new CliError('aborted', m('İşlem iptal edildi; hiçbir dosya gönderilmedi. Silmeden göndermek için --nodelete kullanın.', 'Cancelled; nothing was uploaded. Use --nodelete to push without deleting.'));
}
