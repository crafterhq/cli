import { Flags } from '@oclif/core';
import chalk from 'chalk';
import chokidar from 'chokidar';
import * as fs from 'fs-extra';
import open from 'open';
import { BaseCommand } from '../../base-command';
import { CrafterApi } from '../../api/client';
import { CliError } from '../../lib/errors';
import { m } from '../../lib/i18n';
import { ChangeBatcher } from '../../dev/batcher';
import { decideReload, FileChange, reloadMessage } from '../../dev/hot-reload';
import { DevProxy, DevRenderError, formatDevError, ProxyState, startDevProxy } from '../../dev/proxy';
import { buildIgnoreMatcher, collectThemeFiles, getUploadSkipReason, describeSkipReason, isIgnoredPath, toThemeKey } from '../../utils/ignore';
import { resolveMarketplaceThemeId } from '../../marketplace/review';
import { isMarketplacePackageFile, marketplaceUploadApi, PreviewLink, previewRefreshDelayMs, syncMarketplaceTheme } from '../../marketplace/upload';
import { DevPreview, themeApi } from '../../theme/api';
import { storeFlag } from '../../theme/flags';
import { assertThemeFolder } from '../../theme/guard';
import { selectLocalFiles, skippedLines } from '../../theme/local';
import { deleteRemoteFiles, hashLocalFiles, jsonError, LocalFile, planPush, sha256Hex, themeFileAbsPath, uploadFiles, findInvalidJson } from '../../theme/sync';

/** More changes than this in one batch are re-sent as a single ZIP (marketplace mode) */
const MARKETPLACE_RESYNC_THRESHOLD = 15;

/** The preview token is refreshed this long before it expires */
const PREVIEW_REFRESH_BEFORE_MS = 5 * 60 * 1000;

export default class ThemeDev extends BaseCommand<typeof ThemeDev> {
    static description = m(
        'Gizli geliştirme temanızı mağazanın gerçek verisiyle önizler: değişen dosyaları yükler, yerel proxy ve sıcak yenileme sağlar.',
        'Preview your private development theme with the store\'s real data: uploads changed files and serves a local proxy with hot reload.',
    );

    static examples = ['<%= config.bin %> theme dev', '<%= config.bin %> theme dev --env dev --open', '<%= config.bin %> theme dev --store <websiteId> --port 9393'];

    static flags = {
        store: storeFlag,
        port: Flags.integer({ char: 'p', min: 1, max: 65535, description: m('Yerel önizleme portu (varsayılan 9292)', 'Local preview port (default 9292)') }),
        open: Flags.boolean({ char: 'o', description: m('Önizlemeyi tarayıcıda aç', 'Open the preview in the browser') }),
        ignore: Flags.string({ multiple: true, description: m('Bu desenlere uyan dosyaları eşitleme', 'Do not sync files matching these patterns') }),
        marketplace: Flags.boolean({
            description: m(
                'Mağaza yerine marketplace temanızın çalışma kopyasını eşitle: açılışta ZIP yükler, sonra değişen dosyaları gönderir (önizleme proxy\'si yok)',
                'Sync your marketplace theme\'s working copy instead of a store: uploads a ZIP at start, then sends changed files (no preview proxy)',
            ),
        }),
        theme: Flags.string({ char: 't', description: m('--marketplace ile: marketplace tema kimliği (varsayılan: crafter-manifest.json içindeki marketplaceThemeId)', 'With --marketplace: marketplace theme id (default: marketplaceThemeId in crafter-manifest.json)') }),
    };

    private stopping = false;

    async run() {
        // Running dev in the wrong folder replaces the development theme with unrelated files
        assertThemeFolder(this.projectDir);
        if (this.flags.marketplace) return this.runMarketplace();
        const env = await this.environment();
        const api = await this.api();
        const storeId = await this.resolveStore(this.flags.store);

        const spinner = this.spinner(m('Geliştirme oturumu açılıyor...', 'Opening the development session...')).start();
        const session = await themeApi.createSession(api, storeId).catch((e) => {
            spinner.fail();
            throw e;
        });
        const state: ProxyState & { expiresAt: number } = {
            storeUrl: session.storeUrl,
            token: session.preview.token,
            rev: session.rev,
            expiresAt: Date.parse(session.preview.expiresAt) || Date.now() + session.preview.expiresIn * 1000,
        };
        const setRev = (rev: number | undefined) => {
            if (typeof rev === 'number' && rev > state.rev) state.rev = rev;
        };

        // ── Initial sync: full hash diff, only missing/differing files ───────────
        spinner.text = m('Dosyalar karşılaştırılıyor...', 'Comparing files...');
        const selection = await selectLocalFiles(this.projectDir, env, { ignore: this.flags.ignore }, { includeManifest: true });
        const target = { websiteId: storeId, themeId: session.themeId };
        const known = new Map<string, string>();
        try {
            const local = await hashLocalFiles(this.projectDir, selection.files);
            const diff = await themeApi.diff(api, storeId, session.themeId, Object.fromEntries([...local].map(([k, f]) => [k, f.sha256])));
            setRev(diff.rev);
            const invalidJson = await findInvalidJson(this.projectDir, diff.upload);
            const plan = planPush({ local, diff, filter: selection.filter, skipUpload: new Set(invalidJson.keys()) });
            setRev(await uploadFiles(api, target, this.projectDir, plan.upload, (done, total) => {
                spinner.text = m(`Yükleniyor ${done}/${total}`, `Uploading ${done}/${total}`);
            }));
            if (plan.delete.length > 0) setRev((await deleteRemoteFiles(api, target, plan.delete)).rev);
            for (const [k, f] of local) if (!invalidJson.has(k)) known.set(k, f.sha256);
            spinner.succeed(m(`Eşitlendi: ${plan.upload.length} yüklendi, ${plan.delete.length} silindi, ${diff.unchanged} değişmedi (rev ${state.rev}).`, `Synced: ${plan.upload.length} uploaded, ${plan.delete.length} deleted, ${diff.unchanged} unchanged (rev ${state.rev}).`));
            skippedLines(selection.skipped).forEach((l) => this.info(l));
            for (const [file, err] of invalidJson) this.printJsonError(file, err);
        } catch (e) {
            spinner.fail();
            await themeApi.revokePreview(api, state.token).catch(() => undefined);
            throw e;
        }

        // ── Preview token refresh ───────────────────────────────────────────────
        let refreshTimer: NodeJS.Timeout | undefined;
        let refreshing: Promise<boolean> | null = null;
        const refreshPreview = (): Promise<boolean> => {
            if (!refreshing) {
                refreshing = (async () => {
                    try {
                        const next: DevPreview = await themeApi.refreshPreview(api, storeId, session.themeId);
                        const old = state.token;
                        state.token = next.token;
                        state.expiresAt = Date.parse(next.expiresAt) || Date.now() + next.expiresIn * 1000;
                        themeApi.revokePreview(api, old).catch(() => undefined);
                        schedule();
                        return true;
                    } catch (e: any) {
                        this.info(chalk.yellow(m(`Önizleme token'ı yenilenemedi: ${e?.message ?? e}`, `Could not refresh the preview token: ${e?.message ?? e}`)));
                        if (this.isSessionEnded(e)) void this.shutdown(api, () => state.token, e);
                        else refreshTimer = setTimeout(() => void refreshPreview(), 30_000);
                        return false;
                    } finally {
                        refreshing = null;
                    }
                })();
            }
            return refreshing;
        };
        const schedule = () => {
            if (refreshTimer) clearTimeout(refreshTimer);
            const delay = Math.max(10_000, state.expiresAt - Date.now() - PREVIEW_REFRESH_BEFORE_MS);
            refreshTimer = setTimeout(() => void refreshPreview(), delay);
        };
        schedule();

        // ── Proxy ───────────────────────────────────────────────────────────────
        const port = this.flags.port ?? env.port ?? 9292;
        let lastRenderErrors = '';
        let proxy: DevProxy;
        try {
            proxy = await startDevProxy({
                port,
                state: () => state,
                onUnauthorized: refreshPreview,
                onRenderErrors: (errors: DevRenderError[], path) => {
                    const text = errors.map(formatDevError).join('\n');
                    if (text === lastRenderErrors) return;
                    lastRenderErrors = text;
                    this.info(chalk.red(m(`Liquid hatası (${path}):`, `Liquid error (${path}):`)));
                    errors.forEach((e) => this.info(chalk.red(`  ${formatDevError(e)}`)));
                },
                onUpstreamError: (err) => this.info(chalk.yellow(m(`Mağazaya ulaşılamadı: ${err.message}`, `Storefront unreachable: ${err.message}`))),
            });
        } catch (e: any) {
            if (refreshTimer) clearTimeout(refreshTimer);
            await themeApi.revokePreview(api, state.token).catch(() => undefined);
            if (e?.code === 'EADDRINUSE') throw new CliError('port_in_use', m(`${port} portu kullanımda. --port ile başka bir port seçin.`, `Port ${port} is in use. Choose another one with --port.`));
            throw e;
        }

        this.log('');
        this.log(chalk.bold(m('Önizleme:', 'Preview:')) + ' ' + chalk.cyan.underline(proxy.url));
        this.log(chalk.dim(m(`Mağaza: ${session.storeUrl} · geliştirme teması ${session.themeId}`, `Store: ${session.storeUrl} · development theme ${session.themeId}`)));
        this.log(chalk.dim(m('Durdurmak için Ctrl+C.', 'Press Ctrl+C to stop.')));
        this.log('');
        if (this.flags.open) await open(proxy.url).catch(() => undefined);

        // ── Watcher: 100 ms debounce, batched writes/deletes ────────────────────
        const jsonErrors = new Set<string>();
        const batcher = new ChangeBatcher(async (changes) => {
            try {
                await this.applyChanges(api, target, changes, known, selection.filter, jsonErrors, setRev, () => state.rev, proxy);
            } catch (e: any) {
                if (this.isSessionEnded(e)) return this.shutdown(api, () => state.token, e);
                this.info(chalk.red(e?.message ?? String(e)));
            }
        }, 100);
        const watcher = chokidar.watch(this.projectDir, {
            ignoreInitial: true,
            persistent: true,
            ignored: (p: string) => {
                const key = toThemeKey(this.projectDir, p);
                if (!key || key.startsWith('..')) return false;
                return isIgnoredPath(key) || selection.ignore.ignores(key);
            },
            awaitWriteFinish: { stabilityThreshold: 50, pollInterval: 20 },
        });
        const onEvent = (kind: 'write' | 'delete') => (p: string) => batcher.add(toThemeKey(this.projectDir, p), kind);
        watcher.on('add', onEvent('write')).on('change', onEvent('write')).on('unlink', onEvent('delete'));
        watcher.on('error', (err) => this.info(chalk.yellow(String(err))));

        this.cleanup = async () => {
            if (refreshTimer) clearTimeout(refreshTimer);
            await watcher.close().catch(() => undefined);
            await proxy.close().catch(() => undefined);
        };
        const onSignal = () => void this.shutdown(api, () => state.token);
        process.once('SIGINT', onSignal);
        process.once('SIGTERM', onSignal);

        await new Promise<void>((resolve) => {
            this.done = resolve;
        });
    }

    /**
     * `--marketplace`: keeps the marketplace theme's working copy (dev/) in step with the folder. The backend has no preview of
     * that copy, so there is no proxy. Small changes go through PUT/DELETE :id/file, a large burst (branch switch, formatter
     * run) is re-sent as one ZIP.
     */
    private async runMarketplace(): Promise<void> {
        const env = await this.environment();
        const themeId = await resolveMarketplaceThemeId(this.projectDir, this.flags.theme);
        const api = await this.api();
        const extraIgnore = [...env.ignore, ...(this.flags.ignore ?? [])];
        const ignore = buildIgnoreMatcher(this.projectDir, extraIgnore);

        const spinner = this.spinner(m('Tema paketleniyor...', 'Packing the theme...')).start();
        const known = new Map<string, string>();
        let preview: PreviewLink | null = null;
        try {
            const res = await syncMarketplaceTheme(api, themeId, this.projectDir, { ignore: extraIgnore, onStatus: (t) => (spinner.text = t) });
            spinner.succeed(m(`Marketplace teması ${themeId}: ${res.files} dosya yüklendi.`, `Marketplace theme ${themeId}: ${res.files} files uploaded.`));
            skippedLines(res.skipped).forEach((l) => this.info(l));
            if (res.previewUrl) preview = { url: res.previewUrl, expiresAt: res.previewExpiresAt };
        } catch (e) {
            spinner.fail();
            throw e;
        }
        // Preview of the working copy (2-hour signed link): printed now, renewed a few minutes before it expires
        let previewTimer: NodeJS.Timeout | undefined;
        let stopped = false;
        const showPreview = (link: PreviewLink) => {
            this.log(chalk.bold(m('Önizleme:', 'Preview:')) + ' ' + chalk.cyan.underline(link.url));
            if (link.expiresAt) this.log(chalk.dim(m(`Bağlantı ${new Date(link.expiresAt).toLocaleTimeString()} saatine kadar geçerli; otomatik yenilenir.`, `The link is valid until ${new Date(link.expiresAt).toLocaleTimeString()}; it renews itself.`)));
        };
        const schedulePreview = (link: PreviewLink | null) => {
            if (stopped) return;
            previewTimer = setTimeout(async () => {
                try {
                    const next = await marketplaceUploadApi.devPreview(api, themeId);
                    showPreview(next);
                    schedulePreview(next);
                } catch (e: any) {
                    this.info(chalk.yellow(m(`Önizleme bağlantısı yenilenemedi: ${e?.message ?? e}`, `Could not renew the preview link: ${e?.message ?? e}`)));
                    schedulePreview(null);
                }
            }, link ? previewRefreshDelayMs(link.expiresAt) : 60_000);
        };
        if (!preview) preview = await marketplaceUploadApi.devPreview(api, themeId).catch((e: any) => {
            this.info(chalk.yellow(m(`Önizleme bağlantısı alınamadı: ${e?.message ?? e}`, `No preview link: ${e?.message ?? e}`)));
            return null;
        });
        if (preview) showPreview(preview);
        if (preview) schedulePreview(preview);

        const initial = await selectMarketplaceHashes(this.projectDir, extraIgnore);
        for (const [k, sha] of initial) known.set(k, sha);

        const resync = async () => {
            const res = await syncMarketplaceTheme(api, themeId, this.projectDir, { ignore: extraIgnore });
            known.clear();
            for (const [k, sha] of await selectMarketplaceHashes(this.projectDir, extraIgnore)) known.set(k, sha);
            this.info(`${chalk.green('↑')} ${m(`${res.files} dosya yeniden yüklendi`, `${res.files} files re-uploaded`)}`);
        };
        const batcher = new ChangeBatcher(async (changes) => {
            try {
                if (changes.length > MARKETPLACE_RESYNC_THRESHOLD) return await resync();
                for (const change of changes) {
                    const key = change.path;
                    if (!isMarketplacePackageFile(key, ignore)) continue;
                    let buf: Buffer | null = null;
                    if (change.kind === 'write') buf = await fs.readFile(themeFileAbsPath(this.projectDir, key)).catch(() => null);
                    if (!buf) {
                        if (known.delete(key)) {
                            await marketplaceUploadApi.deleteFile(api, themeId, key);
                            this.info(`${chalk.red('✕')} ${key}`);
                        }
                        continue;
                    }
                    const reason = getUploadSkipReason(key, buf.length);
                    if (reason) {
                        this.info(chalk.yellow(m(`Atlandı: ${key} (${describeSkipReason(reason)})`, `Skipped: ${key} (${describeSkipReason(reason)})`)));
                        continue;
                    }
                    if (key.endsWith('.json')) {
                        const err = jsonError(buf.toString('utf8'));
                        if (err) {
                            this.printJsonError(key, err);
                            continue;
                        }
                    }
                    const sha = sha256Hex(buf);
                    if (known.get(key) === sha) continue;
                    await marketplaceUploadApi.putFile(api, themeId, key, buf);
                    known.set(key, sha);
                    this.info(`${chalk.green('↑')} ${key}`);
                }
            } catch (e: any) {
                if (this.isSessionEnded(e)) {
                    this.info(chalk.red(e.message ?? String(e)));
                    process.exitCode = 1;
                    this.done?.();
                    return;
                }
                this.info(chalk.red(e?.message ?? String(e)));
            }
        }, 300);

        const watcher = chokidar.watch(this.projectDir, {
            ignoreInitial: true,
            persistent: true,
            ignored: (p: string) => {
                const key = toThemeKey(this.projectDir, p);
                if (!key || key.startsWith('..')) return false;
                // Folders are walked unless a dot folder or an ignored folder; files are decided in the batch
                return isIgnoredPath(key);
            },
            awaitWriteFinish: { stabilityThreshold: 50, pollInterval: 20 },
        });
        const onEvent = (kind: 'write' | 'delete') => (p: string) => batcher.add(toThemeKey(this.projectDir, p), kind);
        watcher.on('add', onEvent('write')).on('change', onEvent('write')).on('unlink', onEvent('delete'));
        watcher.on('error', (err) => this.info(chalk.yellow(String(err))));

        this.log('');
        this.log(chalk.bold(m('Eşitleniyor:', 'Watching:')) + ` ${this.projectDir} -> marketplace ${themeId}`);
        this.log(chalk.dim(m('Değişen dosyalar çalışma kopyasına gönderilir. Sürüm göndermek için "crafter publish". Durdurmak için Ctrl+C.', 'Changed files go to the working copy. Submit a version with "crafter publish". Press Ctrl+C to stop.')));
        this.log('');

        const stop = async () => {
            stopped = true;
            if (previewTimer) clearTimeout(previewTimer);
            await batcher.close().catch(() => undefined);
            await watcher.close().catch(() => undefined);
            this.done?.();
        };
        process.once('SIGINT', () => void stop());
        process.once('SIGTERM', () => void stop());
        await new Promise<void>((resolve) => {
            this.done = resolve;
        });
    }

    private cleanup?: () => Promise<void>;
    private done?: () => void;

    private isSessionEnded(e: any): boolean {
        return e?.type === 'login_required' || e?.type === 'ci_token_invalid';
    }

    /** Shutdown: stops the watcher and proxy, revokes the preview token */
    private async shutdown(api: CrafterApi, token: () => string, reason?: any): Promise<void> {
        if (this.stopping) return;
        this.stopping = true;
        this.info('');
        this.info(m('Kapatılıyor; önizleme token\'ı iptal ediliyor...', 'Stopping; revoking the preview token...'));
        await this.cleanup?.();
        if (!reason) await themeApi.revokePreview(api, token()).catch(() => undefined);
        if (reason) {
            this.info(chalk.red(reason.message ?? String(reason)));
            process.exitCode = 1;
        }
        this.done?.();
    }

    private printJsonError(file: string, err: string) {
        this.info(chalk.red(m(`Geçersiz JSON (yüklenmedi): ${file}: ${err}`, `Invalid JSON (not uploaded): ${file}: ${err}`)));
    }

    private async applyChanges(
        api: CrafterApi,
        target: { websiteId: string; themeId: string },
        changes: FileChange[],
        known: Map<string, string>,
        filter: (key: string) => boolean,
        jsonErrors: Set<string>,
        setRev: (rev: number | undefined) => void,
        getRev: () => number,
        proxy: DevProxy,
    ): Promise<void> {
        const writes: LocalFile[] = [];
        const deletes: string[] = [];
        const applied: FileChange[] = [];
        for (const change of changes) {
            const key = change.path;
            if (!filter(key)) continue;
            const abs = themeFileAbsPath(this.projectDir, key);
            let buf: Buffer | null = null;
            if (change.kind === 'write') {
                try {
                    buf = await fs.readFile(abs);
                } catch {
                    buf = null;
                }
            }
            if (!buf) {
                if (known.has(key)) {
                    deletes.push(key);
                    applied.push({ path: key, kind: 'delete' });
                }
                jsonErrors.delete(key);
                continue;
            }
            const reason = getUploadSkipReason(key, buf.length);
            if (reason) {
                this.info(chalk.yellow(m(`Atlandı: ${key} (${describeSkipReason(reason)})`, `Skipped: ${key} (${describeSkipReason(reason)})`)));
                continue;
            }
            if (key.endsWith('.json')) {
                const err = jsonError(buf.toString('utf8'));
                if (err) {
                    jsonErrors.add(key);
                    this.printJsonError(key, err);
                    proxy.broadcast({ type: 'error', message: `${key}: ${err}` });
                    continue;
                }
                jsonErrors.delete(key);
            }
            const sha = sha256Hex(buf);
            if (known.get(key) === sha) continue;
            writes.push({ path: key, sha256: sha, size: buf.length });
            applied.push({ path: key, kind: 'write' });
        }
        if (writes.length === 0 && deletes.length === 0) return;

        const started = Date.now();
        if (writes.length > 0) {
            setRev(await uploadFiles(api, target, this.projectDir, writes));
            for (const f of writes) known.set(f.path, f.sha256);
        }
        if (deletes.length > 0) {
            setRev((await deleteRemoteFiles(api, target, deletes)).rev);
            for (const k of deletes) known.delete(k);
        }
        const ms = Date.now() - started;
        for (const f of writes) this.info(`${chalk.green('↑')} ${f.path} ${chalk.dim(`${ms} ms`)}`);
        for (const k of deletes) this.info(`${chalk.red('✕')} ${k}`);
        if (jsonErrors.size === 0) proxy.broadcast({ type: 'clear-error' });
        const msg = reloadMessage(decideReload(applied), getRev());
        if (msg) proxy.broadcast(msg);
    }
}

/** sha256 of every file the marketplace package contains (what the server's working copy holds after a sync) */
async function selectMarketplaceHashes(projectDir: string, extraIgnore: string[]): Promise<Map<string, string>> {
    const { files } = await collectThemeFiles(projectDir, { includeLocalOnly: true, includeListing: true, ignore: buildIgnoreMatcher(projectDir, extraIgnore) });
    const hashes = await hashLocalFiles(projectDir, files);
    return new Map([...hashes].map(([k, f]) => [k, f.sha256]));
}
