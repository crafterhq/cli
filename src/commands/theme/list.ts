import chalk from 'chalk';
import Table from 'cli-table3';
import { BaseCommand, roleLabel } from '../../base-command';
import { m } from '../../lib/i18n';
import { themeApi } from '../../theme/api';
import { storeFlag } from '../../theme/flags';

export default class ThemeList extends BaseCommand<typeof ThemeList> {
    static description = m('Mağazadaki temaları ve geliştirme temanızı listeler.', "List the store's themes and your development theme.");
    static flags = { store: storeFlag };

    async run() {
        const storeId = await this.resolveStore(this.flags.store);
        const themes = await themeApi.list(await this.api(), storeId);
        const table = new Table({ head: [m('Ad', 'Name'), m('Rol', 'Role'), 'rev', m('Güncellendi', 'Updated'), 'ID'].map((h) => chalk.cyan(h)) });
        for (const t of themes) {
            const role = t.role === 'live' ? chalk.green(roleLabel(t.role)) : t.role === 'development' ? chalk.yellow(roleLabel(t.role)) : roleLabel(t.role);
            table.push([t.name, role, String(t.rev ?? 0), t.updatedAt ? new Date(t.updatedAt).toLocaleString() : '-', chalk.dim(t.id)]);
        }
        this.log(themes.length > 0 ? table.toString() : m('Tema yok.', 'No themes.'));
        return { store: storeId, themes };
    }
}
