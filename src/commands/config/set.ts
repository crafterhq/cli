import { Command, Args } from '@oclif/core';
import { ConfigService } from '../../services/config.service';
import chalk from 'chalk';
import { m } from '../../lib/i18n';

export default class ConfigSet extends Command {
    static description = m('Yapılandırma ayarını güncelle', 'Update a configuration setting');

    static args = {
        key: Args.string({ description: m('Ayar anahtarı (örn: apiUrl, storefrontUrl)', 'Setting key (e.g. apiUrl, storefrontUrl)'), required: true }),
        value: Args.string({ description: m('Ayar değeri', 'Setting value'), required: true }),
    };

    async run() {
        const { args } = await this.parse(ConfigSet);

        if (args.key === 'api-url' || args.key === 'apiUrl') {
            await ConfigService.setConfig({ apiUrl: args.value });
            this.log(chalk.green(m(`apiUrl başarıyla güncellendi: ${args.value}`, `apiUrl updated: ${args.value}`)));
        } else if (args.key === 'storefront-url' || args.key === 'storefrontUrl') {
            await ConfigService.setConfig({ storefrontUrl: args.value });
            this.log(chalk.green(m(`storefrontUrl başarıyla güncellendi: ${args.value}`, `storefrontUrl updated: ${args.value}`)));
        } else {
            this.error(chalk.red(m(`Bilinmeyen ayar anahtarı: ${args.key}. Geçerli anahtarlar: apiUrl, storefrontUrl`, `Unknown setting key: ${args.key}. Valid keys: apiUrl, storefrontUrl`)));
        }
    }
}
