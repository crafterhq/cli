import chalk from 'chalk';
import { BaseCommand } from '../../base-command';
import { CliError } from '../../lib/errors';
import { m } from '../../lib/i18n';
import { themeApi } from '../../theme/api';
import { forceFlag, storeFlag, themeFlag } from '../../theme/flags';
import { requireConfirmation } from '../../theme/guard';

export default class ThemePublish extends BaseCommand<typeof ThemePublish> {
    static description = m('Temayı mağazada yayına alır (canlı yapar). "themes:publish" kapsamı gerekir.', 'Make a theme live in the store. Needs the "themes:publish" scope.');
    static flags = { store: storeFlag, theme: themeFlag, force: forceFlag };

    async run() {
        const storeId = await this.resolveStore(this.flags.store);
        const theme = await this.resolveTheme(storeId, this.flags.theme);
        if (theme.role === 'development') throw new CliError('theme_dev_not_publishable', m('Geliştirme teması yayına alınamaz. Önce "crafter theme push --theme <tema>" ile bir mağaza temasına gönderin.', 'The development theme cannot be published. Push it to a store theme first with "crafter theme push --theme <theme>".'));
        if (theme.role === 'live') {
            this.log(m(`"${theme.name}" zaten canlı.`, `"${theme.name}" is already live.`));
            return { theme, published: false };
        }
        await requireConfirmation({
            force: this.flags.force,
            interactive: this.interactive,
            confirm: (msg) => this.confirm(msg),
            message: m(`"${theme.name}" mağazada canlı tema yapılsın mı? Müşteriler hemen görür.`, `Make "${theme.name}" the live theme? Customers will see it right away.`),
        });
        await themeApi.publish(await this.api(), storeId, theme.id);
        this.log(chalk.green(m(`Yayına alındı: ${theme.name}`, `Published: ${theme.name}`)));
        return { theme: { ...theme, role: 'live' }, published: true };
    }
}
