import { Flags } from '@oclif/core';
import chalk from 'chalk';
import * as fs from 'fs-extra';
import * as path from 'path';
import { BaseCommand } from '../../base-command';
import { m } from '../../lib/i18n';
import { MANIFEST_FILE } from '../../utils/manifest';
import { buildIgnoreMatcher, matchesPattern } from '../../utils/ignore';
import { pullMarketplaceTheme } from '../../marketplace/pull';
import { resolveMarketplaceThemeId } from '../../marketplace/review';
import { themeApi } from '../../theme/api';
import { forceFlag, storeFlag, themeFlag } from '../../theme/flags';
import { assertThemeFolder } from '../../theme/guard';
import { isSafeRelativeKey, selectLocalFiles } from '../../theme/local';
import { chunkBySize, hashLocalFiles, LIMITS, planPull, sha256Hex, themeFileAbsPath } from '../../theme/sync';

export default class ThemePull extends BaseCommand<typeof ThemePull> {
    static description = m(
        'Tema dosyalarını sunucudan indirir (hash farkı: yalnızca farklı olanlar). Editörde yapılan değişiklikleri koda çekmek için: --only "templates/*.json".',
        'Download theme files from the server (hash diff: only differing files). To bring editor changes into code: --only "templates/*.json".',
    );

    static examples = ['<%= config.bin %> theme pull --theme live', '<%= config.bin %> theme pull --theme development --only "templates/*.json"'];

    static flags = {
        store: storeFlag,
        theme: themeFlag,
        only: Flags.string({ multiple: true, description: m('Yalnızca bu desenlere uyan dosyalar', 'Only files matching these patterns') }),
        ignore: Flags.string({ multiple: true, description: m('Bu desenlere uyan dosyaları atla', 'Skip files matching these patterns') }),
        delete: Flags.boolean({ description: m('Sunucuda olmayan yerel dosyaları sil', 'Delete local files that are not on the server') }),
        // Reading the live theme is allowed; the flag is accepted so the same command line as push works
        'allow-live': Flags.boolean({ hidden: true }),
        force: forceFlag,
        marketplace: Flags.boolean({ description: m('Marketplace temasının çalışma kopyasını indir (--theme marketplace tema kimliğidir)', 'Download the marketplace theme\'s working copy (--theme is the marketplace theme id)') }),
    };

    async run() {
        if (this.flags.marketplace) return this.pullMarketplace();
        // Never pulls into the CLI repo; since --delete removes local files the folder must be a theme (first pull into an empty folder is allowed)
        assertThemeFolder(this.projectDir, { requireTheme: this.flags.delete });
        const env = await this.environment();
        const api = await this.api();
        const storeId = await this.resolveStore(this.flags.store);
        const theme = await this.resolveTheme(storeId, this.flags.theme);

        const spinner = this.spinner(m('Dosyalar karşılaştırılıyor...', 'Comparing files...')).start();
        const remote = await themeApi.listFiles(api, storeId, theme.id);
        const selection = await selectLocalFiles(this.projectDir, env, this.flags, { includeManifest: true });
        const local = await hashLocalFiles(this.projectDir, selection.files);
        const unsafe = remote.files.filter((f) => !isSafeRelativeKey(f.path)).map((f) => f.path);
        const plan = planPull(remote.files.filter((f) => isSafeRelativeKey(f.path)), local, selection.filter, this.flags.delete);

        const written: string[] = [];
        const skipped: string[] = [];
        for (const part of chunkBySize(plan.download, LIMITS.readPaths, LIMITS.batchBytes)) {
            spinner.text = m(`İndiriliyor ${written.length}/${plan.download.length}`, `Downloading ${written.length}/${plan.download.length}`);
            const res = await themeApi.read(api, storeId, theme.id, part.map((f) => f.path));
            for (const file of res.files) {
                if (!isSafeRelativeKey(file.path)) continue;
                const buf = Buffer.from(file.content, 'base64');
                if (file.sha256 && sha256Hex(buf) !== file.sha256) {
                    skipped.push(file.path);
                    continue;
                }
                const abs = themeFileAbsPath(this.projectDir, file.path);
                // crafter-manifest.json is the theme's identity: it changes only with confirmation
                if (file.path === MANIFEST_FILE && (await fs.pathExists(abs))) {
                    spinner.stop();
                    const ok = this.flags.force || (await this.confirm(m(`${MANIFEST_FILE} sunucudakiyle farklı. Üzerine yazılsın mı?`, `${MANIFEST_FILE} differs from the server. Overwrite it?`)));
                    spinner.start();
                    if (!ok) {
                        skipped.push(file.path);
                        continue;
                    }
                }
                await fs.ensureDir(path.dirname(abs));
                await fs.writeFile(abs, buf);
                written.push(file.path);
            }
        }

        let removed: string[] = [];
        if (plan.deleteLocal.length > 0) {
            spinner.stop();
            const ok = this.flags.force || (await this.confirm(m(`Sunucuda olmayan ${plan.deleteLocal.length} yerel dosya silinsin mi?`, `Delete ${plan.deleteLocal.length} local file(s) that are not on the server?`)));
            if (ok) {
                for (const key of plan.deleteLocal) await fs.remove(themeFileAbsPath(this.projectDir, key));
                removed = plan.deleteLocal;
            }
            spinner.start();
        }
        spinner.succeed(m(`"${theme.name}": ${written.length} indirildi, ${removed.length} silindi (rev ${remote.rev}).`, `"${theme.name}": ${written.length} downloaded, ${removed.length} deleted (rev ${remote.rev}).`));
        for (const p of skipped) this.info(chalk.yellow(m(`Atlandı: ${p}`, `Skipped: ${p}`)));
        for (const p of unsafe) this.info(chalk.yellow(m(`Güvensiz yol, yazılmadı: ${p}`, `Unsafe path, not written: ${p}`)));
        return { theme: { id: theme.id, name: theme.name, role: theme.role }, rev: remote.rev, downloaded: written, deleted: removed, skipped };
    }

    /** `--marketplace`: downloads the marketplace theme's working copy (dev/) */
    private async pullMarketplace() {
        assertThemeFolder(this.projectDir);
        const env = await this.environment();
        const themeId = await resolveMarketplaceThemeId(this.projectDir, this.flags.theme);
        const api = await this.api();
        const only = this.flags.only ?? [];
        const ignore = buildIgnoreMatcher(this.projectDir, [...env.ignore, ...(this.flags.ignore ?? [])]);
        const spinner = this.spinner(m('Dosyalar listeleniyor...', 'Listing files...')).start();
        try {
            const res = await pullMarketplaceTheme(api, themeId, this.projectDir, {
                ignore,
                only: only.length > 0 ? (k) => only.some((p) => matchesPattern(k, p)) : undefined,
                overwriteManifest: this.flags.force,
                onProgress: (done, total) => (spinner.text = m(`İndiriliyor ${done}/${total}`, `Downloading ${done}/${total}`)),
            });
            spinner.succeed(m(`Marketplace teması ${themeId}: ${res.downloaded.length} indirildi, ${res.unchanged.length} değişmedi.`, `Marketplace theme ${themeId}: ${res.downloaded.length} downloaded, ${res.unchanged.length} unchanged.`));
            for (const p of res.skipped) this.info(chalk.yellow(m(`Atlandı: ${p}${p === MANIFEST_FILE ? ' (yerel dosya korunur; üzerine yazmak için --force)' : ''}`, `Skipped: ${p}${p === MANIFEST_FILE ? ' (local file kept; use --force to overwrite)' : ''}`)));
            for (const p of res.unsafe) this.info(chalk.yellow(m(`Güvensiz yol, yazılmadı: ${p}`, `Unsafe path, not written: ${p}`)));
            return { target: 'marketplace', themeId, ...res };
        } catch (e) {
            spinner.fail();
            throw e;
        }
    }
}
