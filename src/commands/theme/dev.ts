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
import { getUploadSkipReason, describeSkipReason, isIgnoredPath, toThemeKey } from '../../utils/ignore';
import { DevPreview, themeApi } from '../../theme/api';
import { storeFlag } from '../../theme/flags';
import { assertThemeFolder } from '../../theme/guard';
import { selectLocalFiles, skippedLines } from '../../theme/local';
import { deleteRemoteFiles, hashLocalFiles, jsonError, LocalFile, planPush, sha256Hex, themeFileAbsPath, uploadFiles, findInvalidJson } from '../../theme/sync';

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
    };

    private stopping = false;

    async run() {
        // Running dev in the wrong folder replaces the development theme with unrelated files
        assertThemeFolder(this.projectDir);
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
