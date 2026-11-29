import { Command } from '@oclif/core';
import { ConfigService } from '../../services/config.service';
import chalk from 'chalk';
import { m } from '../../lib/i18n';
import Table from 'cli-table3';

export default class ConfigList extends Command {
    static description = m('Mevcut yapılandırmayı listele', 'List the current configuration');

    async run() {
        const config = await ConfigService.getConfig();

        const table = new Table({
            head: [chalk.blue(m('Ayar', 'Setting')), chalk.blue(m('Değer', 'Value'))],
        });

        table.push(
            ['apiUrl', config.apiUrl || 'https://api.crafter.net.tr'],
            ['storefrontUrl', config.storefrontUrl || 'https://origin.crafter.web.tr'],
            ['stores', Object.entries(config.stores ?? {}).map(([api, id]) => `${api}: ${id}`).join('\n') || '-'],
        );

        this.log(table.toString());
    }
}
