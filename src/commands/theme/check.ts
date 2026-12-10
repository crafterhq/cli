import { Args, Flags } from '@oclif/core';
import * as path from 'path';
import chalk from 'chalk';
import { BaseCommand } from '../../base-command';
import { CliError } from '../../lib/errors';
import { m } from '../../lib/i18n';
import { runThemeCheck, type Offense } from '../../theme/check';
import { hasMarketplaceThemeId, readinessOffenses } from '../../marketplace/readiness';

export default class ThemeCheck extends BaseCommand<typeof ThemeCheck> {
    static description = m(
        'Temayı göndermeden denetler: Liquid sözdizimi, {% schema %} ve ayarlar, JSON şablonlar ve section grupları (editörle aynı kurallar), dil dosyaları, çevrilmeden yazılmış metinler, eksik snippet/bölüm/asset.',
        'Check the theme without uploading it: Liquid syntax, {% schema %} and settings, JSON templates and section groups (same rules as the editor), locales, hardcoded (untranslated) text, missing snippets/sections/assets.',
    );

    static examples = ['<%= config.bin %> theme check', '<%= config.bin %> theme check ./my-theme --fail-level warning', '<%= config.bin %> theme check --json'];

    static args = {
        dir: Args.string({ required: false, description: m('Tema klasörü (varsayılan: --path ya da bulunduğunuz klasör)', 'Theme folder (default: --path or the current folder)') }),
    };

    static flags = {
        'fail-level': Flags.string({ options: ['error', 'warning'], default: 'error', description: m('Bu seviyede bulgu varsa hata koduyla çık', 'Exit with an error code when findings at this level exist') }),
        marketplace: Flags.boolean({ description: m('Marketplace hazırlık bulgularını (CHANGELOG, listing/en.md, ekran görüntüleri, marketplaceThemeId) uyarı yerine hata say', 'Treat marketplace readiness findings (CHANGELOG, listing/en.md, screenshots, marketplaceThemeId) as errors instead of warnings') }),
    };

    async run() {
        const dir = this.args.dir ? path.resolve(this.args.dir) : this.projectDir;
        const result = await runThemeCheck(dir);
        // Marketplace readiness: warnings by default, errors with --marketplace
        // Store-only themes stay silent: findings appear with --marketplace or when the manifest names a marketplace theme
        if (this.flags.marketplace || (await hasMarketplaceThemeId(dir))) result.offenses.push(...(await readinessOffenses(dir, this.flags.marketplace)));
        const errors = result.offenses.filter((o) => o.severity === 'error');
        const warnings = result.offenses.filter((o) => o.severity === 'warning');
        const infos = result.offenses.filter((o) => o.severity === 'info');

        if (!this.jsonEnabled()) {
            const byFile = new Map<string, Offense[]>();
            for (const offense of result.offenses) byFile.set(offense.file, [...(byFile.get(offense.file) ?? []), offense]);
            for (const [file, list] of [...byFile.entries()].sort(([a], [b]) => a.localeCompare(b))) {
                this.log(chalk.bold(file));
                for (const o of list.sort((a, b) => (a.line ?? 0) - (b.line ?? 0))) {
                    const level =
                        o.severity === 'error'
                            ? chalk.red(m('hata', 'error'))
                            : o.severity === 'warning'
                              ? chalk.yellow(m('uyarı', 'warning'))
                              : chalk.cyan(m('bilgi', 'info'));
                    this.log(`  ${o.line ? chalk.dim(`${o.line}:`.padEnd(5)) : '     '}${level} ${o.message} ${chalk.dim(o.code)}`);
                }
            }
            const infoNote = infos.length > 0 ? m(`, ${infos.length} bilgi`, `, ${infos.length} info`) : '';
            const summary = m(`${result.files} dosya denetlendi: ${errors.length} hata, ${warnings.length} uyarı${infoNote}.`, `${result.files} files checked: ${errors.length} error(s), ${warnings.length} warning(s)${infoNote}.`);
            this.log(errors.length > 0 ? chalk.red(summary) : warnings.length > 0 ? chalk.yellow(summary) : chalk.green(summary));
        }

        const failed = errors.length > 0 || (this.flags['fail-level'] === 'warning' && warnings.length > 0);
        if (failed && this.jsonEnabled()) {
            throw new CliError('theme_check_failed', m('Tema denetiminden geçmedi.', 'Theme check failed.'), { details: { offenses: result.offenses } });
        }
        if (failed) this.exit(1);
        return { files: result.files, themeVersion: result.themeVersion, errors: errors.length, warnings: warnings.length, infos: infos.length, offenses: result.offenses };
    }
}
