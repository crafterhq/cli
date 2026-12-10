import { Flags } from '@oclif/core';
import chalk from 'chalk';
import { BaseCommand } from '../../base-command';
import { CliError } from '../../lib/errors';
import { m } from '../../lib/i18n';
import { LOCAL_ONLY_FILES } from '../../utils/ignore';
import { themeApi, ThemeSummary } from '../../theme/api';
import { forceFlag, storeFlag, themeFlag } from '../../theme/flags';
import { assertLiveWriteAllowed, assertThemeFolder, confirmBulkDelete } from '../../theme/guard';
import { selectLocalFiles, skippedLines } from '../../theme/local';
import { resolveMarketplaceThemeId } from '../../marketplace/review';
import { syncMarketplaceTheme } from '../../marketplace/upload';
import { deleteRemoteFiles, findInvalidJson, hashLocalFiles, LIMITS, planPush, uploadFiles } from '../../theme/sync';

export default class ThemePush extends BaseCommand<typeof ThemePush> {
    static description = m(
        'Yerel dosyaları mağaza temasına gönderir (hash farkı: yalnızca değişenler). Canlı temaya yazmak için --allow-live ve onay gerekir.',
        'Upload local files to a store theme (hash diff: only changed files). Writing to the live theme needs --allow-live and a confirmation. With --marketplace the whole folder is uploaded to your marketplace theme\'s working copy instead.',
    );

    static examples = [
        '<%= config.bin %> theme push --theme development',
        '<%= config.bin %> theme push --theme <id> --only "sections/*" --only templates/index.json',
        '<%= config.bin %> theme push --theme live --allow-live',
        '<%= config.bin %> theme push --theme live --allow-live --force --no-interactive',
        '<%= config.bin %> theme push --theme <id> --path ./my-theme --nodelete',
        '<%= config.bin %> theme push --marketplace',
        '<%= config.bin %> theme push --marketplace --theme <marketplaceThemeId>',
    ];

    static flags = {
        store: storeFlag,
        theme: themeFlag,
        only: Flags.string({ multiple: true, description: m('Yalnızca bu desenlere uyan dosyalar (glob ya da klasör)', 'Only files matching these patterns (glob or folder)') }),
        ignore: Flags.string({ multiple: true, description: m('Bu desenlere uyan dosyaları atla (.crafterignore\'a ek)', 'Skip files matching these patterns (in addition to .crafterignore)') }),
        'allow-live': Flags.boolean({ description: m('Canlı temaya yazmaya izin ver', 'Allow writing to the live theme') }),
        nodelete: Flags.boolean({ description: m('Sunucuda olup yerelde olmayan dosyaları silme', 'Do not delete remote files that are missing locally') }),
        create: Flags.string({ description: m('Bu adla yeni (yayında olmayan) tema oluştur ve ona gönder', 'Create a new unpublished theme with this name and push to it'), exclusive: ['theme'] }),
        force: forceFlag,
        marketplace: Flags.boolean({
            description: m(
                'Marketplace temanıza yükle (ZIP, onaysız çalışma kopyası). Tema kimliği --theme ile ya da crafter-manifest.json içindeki marketplaceThemeId ile verilir',
                'Upload to your marketplace theme (ZIP into its unapproved working copy). The theme id comes from --theme or marketplaceThemeId in crafter-manifest.json',
            ),
        }),
    };

    async run() {
        // Pushing from the wrong folder deletes the theme's real files: first verify the folder is a theme
        assertThemeFolder(this.projectDir);
        if (this.flags.marketplace) return this.pushMarketplace();
        const env = await this.environment();
        const api = await this.api();
        const storeId = await this.resolveStore(this.flags.store);
        let theme: ThemeSummary;
        if (this.flags.create) {
            theme = await themeApi.create(api, storeId, this.flags.create);
            this.log(chalk.green(m(`Tema oluşturuldu: ${theme.name} (${theme.id})`, `Theme created: ${theme.name} (${theme.id})`)));
        } else {
            theme = await this.resolveTheme(storeId, this.flags.theme, { createDevelopment: true });
        }
        const allowLive = await assertLiveWriteAllowed({
            theme,
            allowLive: this.flags['allow-live'],
            force: this.flags.force,
            interactive: this.interactive,
            confirm: (msg) => this.confirm(msg),
            action: 'push',
        });

        // The manifest is a regular file only in the development theme; the server never syncs it for store themes
        const selection = await selectLocalFiles(this.projectDir, env, this.flags, { includeManifest: theme.role === 'development' });
        skippedLines(selection.skipped).forEach((l) => this.info(l));
        if (selection.files.length > LIMITS.diffEntries) {
            throw new CliError('theme_dev_too_many_files', m(`Çok fazla dosya (${selection.files.length}); sınır ${LIMITS.diffEntries}.`, `Too many files (${selection.files.length}); the limit is ${LIMITS.diffEntries}.`));
        }

        const spinner = this.spinner(m('Dosyalar karşılaştırılıyor...', 'Comparing files...')).start();
        try {
            const local = await hashLocalFiles(this.projectDir, selection.files);
            const diff = await themeApi.diff(api, storeId, theme.id, Object.fromEntries([...local].map(([k, f]) => [k, f.sha256])));
            const invalidJson = await findInvalidJson(this.projectDir, diff.upload);
            const plan = planPush({
                local,
                diff,
                filter: (k) => selection.filter(k) && (theme.role === 'development' || !LOCAL_ONLY_FILES.includes(k)),
                noDelete: this.flags.nodelete,
                skipUpload: new Set(invalidJson.keys()),
            });
            if (plan.delete.length > 0) {
                // Bulk delete confirmation is obtained before anything is uploaded
                const remote = await themeApi.listFiles(api, storeId, theme.id);
                spinner.stop();
                await confirmBulkDelete({
                    themeName: theme.name,
                    paths: plan.delete,
                    remoteTotal: remote.files.length,
                    force: this.flags.force,
                    interactive: this.interactive,
                    confirm: (msg) => this.confirm(msg),
                });
                spinner.start();
            }
            const target = { websiteId: storeId, themeId: theme.id, allowLive };
            let rev = diff.rev;
            if (plan.upload.length > 0) {
                rev = (await uploadFiles(api, target, this.projectDir, plan.upload, (done, total) => {
                    spinner.text = m(`Yükleniyor ${done}/${total}`, `Uploading ${done}/${total}`);
                })) ?? rev;
            }
            let deleted: string[] = [];
            if (plan.delete.length > 0) {
                spinner.text = m(`Siliniyor (${plan.delete.length})`, `Deleting (${plan.delete.length})`);
                const res = await deleteRemoteFiles(api, target, plan.delete);
                rev = res.rev ?? rev;
                deleted = [...res.result.deleted, ...res.result.reverted];
            }
            spinner.succeed(
                m(`"${theme.name}": ${plan.upload.length} yüklendi, ${deleted.length} silindi, ${diff.unchanged} değişmedi (rev ${rev}).`,
                    `"${theme.name}": ${plan.upload.length} uploaded, ${deleted.length} deleted, ${diff.unchanged} unchanged (rev ${rev}).`),
            );
            for (const [file, err] of invalidJson) this.info(chalk.red(m(`Geçersiz JSON, yüklenmedi: ${file}: ${err}`, `Invalid JSON, not uploaded: ${file}: ${err}`)));
            if (invalidJson.size > 0) process.exitCode = 1;
            return {
                theme: { id: theme.id, name: theme.name, role: theme.role },
                rev,
                uploaded: plan.upload.map((f) => f.path),
                deleted,
                unchanged: diff.unchanged,
                invalidJson: Object.fromEntries(invalidJson),
            };
        } catch (e) {
            spinner.fail();
            throw e;
        }
    }

    /** `--marketplace`: zips the folder and replaces the marketplace theme's working copy (dev/) with it */
    private async pushMarketplace() {
        const unsupported = (['only', 'nodelete', 'create', 'allow-live', 'store'] as const).filter((f) => (this.flags as any)[f]);
        if (unsupported.length > 0) {
            throw new CliError('invalid_flags', m(`--marketplace ile kullanılamaz: ${unsupported.map((f) => `--${f}`).join(', ')}`, `Cannot be combined with --marketplace: ${unsupported.map((f) => `--${f}`).join(', ')}`));
        }
        const env = await this.environment();
        const themeId = await resolveMarketplaceThemeId(this.projectDir, this.flags.theme);
        const api = await this.api();
        const spinner = this.spinner(m('Tema paketleniyor...', 'Packing the theme...')).start();
        try {
            const res = await syncMarketplaceTheme(api, themeId, this.projectDir, { ignore: [...env.ignore, ...(this.flags.ignore ?? [])], onStatus: (t) => (spinner.text = t) });
            spinner.succeed(m(`Marketplace teması ${themeId}: ${res.files} dosya yüklendi (${Math.max(1, Math.round(res.zipBytes / 1024))} KB).`, `Marketplace theme ${themeId}: ${res.files} files uploaded (${Math.max(1, Math.round(res.zipBytes / 1024))} KB).`));
            skippedLines(res.skipped).forEach((l) => this.info(l));
            if (res.previewUrl) this.log(chalk.bold(m('Önizleme:', 'Preview:')) + ' ' + chalk.cyan.underline(res.previewUrl));
            else this.log(chalk.dim(m('Bu dosyalar temanın onaysız çalışma kopyasında; sürüm göndermek için "crafter publish".', 'These files are in the theme\'s unapproved working copy; submit a version with "crafter publish".')));
            return { target: 'marketplace', themeId, files: res.files, zipBytes: res.zipBytes, skipped: res.skipped, uploadedFiles: res.uploadedFiles, deletedFiles: res.deletedFiles, previewUrl: res.previewUrl, previewExpiresAt: res.previewExpiresAt };
        } catch (e) {
            spinner.fail();
            throw e;
        }
    }
}
