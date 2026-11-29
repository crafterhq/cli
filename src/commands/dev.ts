import { Flags } from '@oclif/core';
import { m } from '../lib/i18n';
import ThemeDev from './theme/dev';

/** 1.x command: alias for `crafter theme dev` with a warning, kept for one major version */
export default class Dev extends ThemeDev {
    static description = m('KULLANIMDAN KALKTI: "crafter theme dev" kullanın.', 'DEPRECATED: use "crafter theme dev".');

    static flags = {
        ...ThemeDev.flags,
        website: Flags.string({ char: 'w', hidden: true, description: 'Eski / legacy: --store' }),
        theme: Flags.string({ char: 't', hidden: true, description: 'Eski / legacy: yok sayılır / ignored' }),
    };

    async run() {
        this.warn(m('"crafter dev" kullanımdan kalktı ve sonraki ana sürümde kaldırılacak. "crafter theme dev" kullanın.', '"crafter dev" is deprecated and will be removed in the next major version. Use "crafter theme dev".'));
        const flags = this.flags as any;
        if (flags.website && !flags.store) flags.store = flags.website;
        if (flags.theme) this.warn(m('--theme yok sayıldı: "theme dev" her zaman kendi gizli geliştirme temanızı kullanır.', '--theme was ignored: "theme dev" always uses your private development theme.'));
        return super.run();
    }
}
