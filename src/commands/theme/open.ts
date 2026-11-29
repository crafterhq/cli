import { Flags } from '@oclif/core';
import chalk from 'chalk';
import open from 'open';
import { BaseCommand } from '../../base-command';
import { StoreSummary } from '../../auth/token-store';
import { m } from '../../lib/i18n';
import { storeFlag, themeFlag } from '../../theme/flags';

export default class ThemeOpen extends BaseCommand<typeof ThemeOpen> {
    static description = m(
        'Temayı tarayıcıda açar: canlı tema → mağaza, diğerleri → yönetim panelindeki tema editörü. Geliştirme teması için "crafter theme dev" kullanın.',
        'Open a theme in the browser: live theme → storefront, others → the theme editor in the dashboard. Use "crafter theme dev" for the development theme.',
    );
    static flags = {
        store: storeFlag,
        theme: themeFlag,
        editor: Flags.boolean({ description: m('Canlı temada da editörü aç', 'Open the editor for the live theme too') }),
        'no-browser': Flags.boolean({ description: m('Yalnızca adresi yaz', 'Only print the URL') }),
    };

    async run() {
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
