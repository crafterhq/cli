import chalk from 'chalk';
import { BaseCommand } from '../../base-command';
import { CliError } from '../../lib/errors';
import { m } from '../../lib/i18n';
import { themeApi } from '../../theme/api';
import { forceFlag, storeFlag, themeFlag } from '../../theme/flags';
import { requireConfirmation } from '../../theme/guard';

export default class ThemeDelete extends BaseCommand<typeof ThemeDelete> {
    static description = m('Temayı siler. Canlı tema silinemez.', 'Delete a theme. The live theme cannot be deleted.');
    static flags = { store: storeFlag, theme: themeFlag, force: forceFlag };

    async run() {
        const storeId = await this.resolveStore(this.flags.store);
        const theme = await this.resolveTheme(storeId, this.flags.theme);
        if (theme.role === 'live') throw new CliError('cannot_delete_active_theme', m('Canlı tema silinemez.', 'The live theme cannot be deleted.'));
        await requireConfirmation({
            force: this.flags.force,
            interactive: this.interactive,
            confirm: (msg) => this.confirm(msg),
            message: m(`"${theme.name}" silinsin mi? Bu işlem geri alınamaz.`, `Delete "${theme.name}"? This cannot be undone.`),
        });
        await themeApi.remove(await this.api(), storeId, theme.id);
        this.log(chalk.green(m(`Silindi: ${theme.name}`, `Deleted: ${theme.name}`)));
        return { deleted: true, theme };
    }
}
