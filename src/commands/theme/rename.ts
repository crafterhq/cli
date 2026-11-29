import { Args } from '@oclif/core';
import chalk from 'chalk';
import { BaseCommand } from '../../base-command';
import { m } from '../../lib/i18n';
import { CliError } from '../../lib/errors';
import { themeApi } from '../../theme/api';
import { storeFlag, themeFlag } from '../../theme/flags';

export default class ThemeRename extends BaseCommand<typeof ThemeRename> {
    static description = m('Temayı yeniden adlandırır. Canlı temada "themes:publish" kapsamı gerekir.', 'Rename a theme. The live theme needs the "themes:publish" scope.');
    static examples = ['<%= config.bin %> theme rename "Summer sale" --theme <id>'];
    static args = { name: Args.string({ required: true, description: m('Yeni ad (1–100 karakter)', 'New name (1–100 characters)') }) };
    static flags = { store: storeFlag, theme: themeFlag };

    async run() {
        const name = this.args.name.trim();
        if (!name || name.length > 100) throw new CliError('invalid_name', m('Ad 1–100 karakter olmalı.', 'The name must be 1–100 characters.'));
        const storeId = await this.resolveStore(this.flags.store);
        const theme = await this.resolveTheme(storeId, this.flags.theme);
        try {
            const res = await themeApi.rename(await this.api(), storeId, theme.id, name);
            this.log(chalk.green(m(`"${theme.name}" → "${res.name}"`, `"${theme.name}" → "${res.name}"`)));
            return { theme: { ...theme, name: res.name } };
        } catch (e: any) {
            if (e?.type === 'cli_token_scope_missing' && theme.role === 'live') {
                throw new CliError(
                    'cli_token_scope_missing',
                    m('Canlı temayı yeniden adlandırmak "themes:publish" kapsamı ister: "crafter login --scope themes:read themes:write themes:publish".',
                        'Renaming the live theme needs the "themes:publish" scope: "crafter login --scope themes:read themes:write themes:publish".'),
                    { status: 403, details: e.details },
                );
            }
            throw e;
        }
    }
}
