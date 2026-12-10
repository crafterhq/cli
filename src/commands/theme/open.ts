import { Flags } from '@oclif/core';
import chalk from 'chalk';
import open from 'open';
import { BaseCommand } from '../../base-command';
import { StoreSummary } from '../../auth/token-store';
import { m } from '../../lib/i18n';
import { storeFlag, themeFlag } from '../../theme/flags';
import { resolveMarketplaceThemeId } from '../../marketplace/review';
import { marketplaceUploadApi } from '../../marketplace/upload';

export default class ThemeOpen extends BaseCommand<typeof ThemeOpen> {
    static description = m(
        'Temayı tarayıcıda açar: canlı tema → mağaza, diğerleri → yönetim panelindeki tema editörü. Geliştirme teması için "crafter theme dev" kullanın.',
        'Open a theme in the browser: live theme → storefront, others → the theme editor in the dashboard. Use "crafter theme dev" for the development theme.',
    );
    static flags = {
        store: storeFlag,
        theme: themeFlag,
        editor: Flags.boolean({ description: m('Canlı temada da editörü aç', 'Open the editor for the live theme too') }),
        marketplace: Flags.boolean({ description: m('Marketplace temanızın çalışma kopyasını örnek verilerle önizle (2 saatlik bağlantı; --theme marketplace tema kimliği)', 'Preview your marketplace theme\'s working copy with sample data (2-hour link; --theme is the marketplace theme id)') }),
        dataset: Flags.string({ description: m('--marketplace ile örnek veri seti adı', 'With --marketplace: sample dataset name') }),
        'no-browser': Flags.boolean({ description: m('Yalnızca adresi yaz', 'Only print the URL') }),
    };

    async run() {
        if (this.flags.marketplace) {
            const themeId = await resolveMarketplaceThemeId(this.projectDir, this.flags.theme);
            const link = await marketplaceUploadApi.devPreview(await this.api(), themeId, this.flags.dataset);
            this.log(chalk.cyan(link.url));
            if (link.expiresAt) this.info(chalk.dim(m(`Bağlantı ${new Date(link.expiresAt).toLocaleString()} tarihine kadar geçerli.`, `The link is valid until ${new Date(link.expiresAt).toLocaleString()}.`)));
            if (!this.flags['no-browser'] && !this.jsonEnabled()) await open(link.url).catch(() => undefined);
            return { target: 'marketplace', themeId, url: link.url, expiresAt: link.expiresAt };
        }
        const env = await this.environment();
        const storeId = await this.resolveStore(this.flags.store);
        const theme = await this.resolveTheme(storeId, this.flags.theme);
        if (theme.role === 'development') {
            this.log(m('Geliştirme temasını önizlemek için "crafter theme dev --open" çalıştırın.', 'To preview the development theme, run "crafter theme dev --open".'));
            return { theme, url: null };
        }
        let url: string;
        if (theme.role === 'live' && !this.flags.editor) {
            const stores: StoreSummary[] = await this.allowedStores();
            url = stores.find((s) => s.id === storeId)?.url ?? `${env.appUrl}/editor/${encodeURIComponent(theme.id)}`;
        } else {
            url = `${env.appUrl}/editor/${encodeURIComponent(theme.id)}`;
        }
        this.log(chalk.cyan(url));
        if (!this.flags['no-browser'] && !this.jsonEnabled()) await open(url).catch(() => undefined);
        return { theme, url };
    }
}
