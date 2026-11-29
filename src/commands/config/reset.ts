import { Command } from '@oclif/core';
import { ConfigService } from '../../services/config.service';
import chalk from 'chalk';
import { m } from '../../lib/i18n';

export default class ConfigReset extends Command {
    static description = m('Tüm yapılandırmayı (API ve Storefront URL dahil) varsayılan ayarlara sıfırla', 'Reset all configuration (including the API and storefront URLs) to the defaults');

    async run() {
        await ConfigService.resetConfig();
        this.log(chalk.green(m('✓ Tüm ayarlar başarıyla varsayılana sıfırlandı.', '✓ All settings were reset to their defaults.')));
    }
}
