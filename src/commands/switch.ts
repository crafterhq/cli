import { Flags } from '@oclif/core';
import chalk from 'chalk';
import { BaseCommand } from '../base-command';
import { StoreSummary } from '../auth/token-store';
import { CliError } from '../lib/errors';
import { m } from '../lib/i18n';
import { ConfigService } from '../services/config.service';

export default class Switch extends BaseCommand<typeof Switch> {
    static description = m('Varsayılan mağazayı seçer (token\'ın izinli mağazalarından).', "Choose the default store (from the token's allowed stores).");

    static examples = ['<%= config.bin %> switch --store <websiteId>', '<%= config.bin %> switch'];

    static flags = {
        store: Flags.string({ char: 's', description: m('Mağaza kimliği, adı ya da adresi', 'Store id, name or URL') }),
    };

    async run() {
        const env = await this.environment();
        const me = await (await this.api()).get<{ stores: StoreSummary[] }>('/cli-auth/me');
        const stores = me.stores ?? [];
        let wanted = this.flags.store;
        if (!wanted) {
            if (!this.interactive || stores.length === 0) {
                throw new CliError('store_required', m('--store <id> verin.', 'Pass --store <id>.'));
            }
            const { select } = await import('@inquirer/prompts');
            wanted = await select({ message: m('Mağaza seçin', 'Select a store'), choices: stores.map((s) => ({ name: `${s.name} (${s.url})`, value: s.id })) });
        }
        const norm = (u: string) => u.replace(/\/+$/, '').toLowerCase();
        const store = stores.find((s) => s.id === wanted || s.name === wanted || norm(s.url) === norm(wanted!));
        if (!store) {
            throw new CliError(
                'cli_token_store_not_allowed',
                m(`"${wanted}" bu girişin izinli mağazalarında yok. O mağaza için "crafter login --store ${wanted}" ile yeniden giriş yapın.`,
                    `"${wanted}" is not one of this login's allowed stores. Log in again with "crafter login --store ${wanted}".`),
            );
        }
        await ConfigService.setDefaultStore(env.apiUrl, store.id);
        this.log(chalk.green(m(`Varsayılan mağaza: ${store.name} (${store.url})`, `Default store: ${store.name} (${store.url})`)));
        if (env.store && env.store !== store.id) {
            this.warn(m(`crafter.theme.toml içindeki "${env.name}" ortamı store = ${env.store} tanımlıyor ve önceliklidir.`, `The "${env.name}" environment in crafter.theme.toml sets store = ${env.store}, which takes precedence.`));
        }
        return { store };
    }
}
