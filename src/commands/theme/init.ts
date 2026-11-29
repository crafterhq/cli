import { Args, Flags } from '@oclif/core';
import * as path from 'path';
import chalk from 'chalk';
import { BaseCommand } from '../../base-command';
import { CliError } from '../../lib/errors';
import { m } from '../../lib/i18n';
import { isEmptyDir, scaffoldTheme, STARTER_TEMPLATES } from '../../theme/scaffold';

/** Starter choices (#510): two starters on the shared v2 core, plus the neutral core itself */
const STARTER_CHOICES = {
    games: { template: STARTER_TEMPLATES.games, label: () => m('Oyun sunucusu mağazası', 'Game server store') },
    digital: { template: STARTER_TEMPLATES.digital, label: () => m('Dijital ürünler ve lisanslar', 'Digital products & licenses') },
    neutral: { template: STARTER_TEMPLATES.v2, label: () => m('Nötr başlangıç teması (bütün v2 özellikleri)', 'Neutral starter (every v2 feature)') },
} as const;
type StarterChoice = keyof typeof STARTER_CHOICES;

export default class ThemeInit extends BaseCommand<typeof ThemeInit> {
    static description = m(
        'Yeni bir tema klasörü oluşturur. Başlangıç teması seçilir (--template): oyun sunucusu mağazası, dijital ürünler ve lisanslar ya da tema v2 motorunun bütün özelliklerini kullanan nötr tema. Üçü de aynı v2 çekirdeğini kullanır.',
        'Create a new theme folder. Pick a starter (--template): game server store, digital products & licenses, or the neutral theme that uses every theme v2 feature. All three share the same v2 core.',
    );

    static examples = [
        '<%= config.bin %> theme init my-theme --v2',
        '<%= config.bin %> theme init my-store --template games',
        '<%= config.bin %> theme init my-shop --template digital --name "My Shop"',
    ];

    static args = {
        dir: Args.string({ required: false, description: m('Oluşturulacak klasör (varsayılan: crafter-theme)', 'Folder to create (default: crafter-theme)') }),
    };

    static flags = {
        v2: Flags.boolean({ default: true, allowNo: true, description: m('Tema v2 başlangıç teması (bütün başlangıç temaları v2)', 'Theme v2 starter (every starter is v2)') }),
        template: Flags.string({
            options: Object.keys(STARTER_CHOICES),
            description: m(
                'Başlangıç şablonu: games (oyun sunucusu mağazası), digital (dijital ürünler ve lisanslar), neutral (nötr v2 teması). Verilmezse sorulur; --no-interactive modda neutral.',
                'Starter: games (game server store), digital (digital products & licenses), neutral (neutral v2 theme). Asked when omitted; neutral with --no-interactive.',
            ),
        }),
        name: Flags.string({ description: m('Manifestteki tema adı', 'Theme name in the manifest') }),
        force: Flags.boolean({ char: 'f', description: m('Klasör boş değilse de yaz (aynı adlı dosyaların üzerine yazar)', 'Write even if the folder is not empty (overwrites files with the same name)') }),
    };

    async run() {
        if (!this.flags.v2) {
            throw new CliError('template_not_found', m('v1 başlangıç şablonu yok. Yeni temalar için --v2 kullanın.', 'There is no v1 starter template. Use --v2 for new themes.'));
        }
        const target = path.resolve(this.args.dir ?? 'crafter-theme');
        if (!(await isEmptyDir(target)) && !this.flags.force) {
            throw new CliError('target_not_empty', m(`Klasör boş değil: ${target}. Başka bir klasör seçin ya da --force verin.`, `Folder is not empty: ${target}. Pick another folder or pass --force.`));
        }
        let choice = this.flags.template as StarterChoice | undefined;
        if (!choice && this.interactive && !this.jsonEnabled()) {
            const { select } = await import('@inquirer/prompts');
            choice = await select<StarterChoice>({
                message: m('Hangi başlangıç teması?', 'Which starter?'),
                choices: (Object.keys(STARTER_CHOICES) as StarterChoice[]).map((value) => ({ name: STARTER_CHOICES[value].label(), value })),
            });
        }
        const template = STARTER_CHOICES[choice ?? 'neutral'].template;
        const files = await scaffoldTheme(template, target, { name: this.flags.name });
        const relative = path.relative(process.cwd(), target);
        const rel = !relative ? '.' : relative.startsWith('..') ? target : relative;
        this.log(chalk.green(m(`Tema oluşturuldu: ${rel} (${files.length} dosya)`, `Theme created: ${rel} (${files.length} files)`)));
        this.log('');
        this.log(m('Sonraki adımlar:', 'Next steps:'));
        this.log(`  cd ${rel}`);
        this.log(`  crafter theme check`);
        this.log(`  crafter theme dev --open`);
        this.log(chalk.dim(template === STARTER_TEMPLATES.v2
            ? m('Özellik listesi ve dosya haritası README.md içinde.', 'Feature checklist and file map are in README.md.')
            : m('Yapı, kurallar ve komutlar AGENTS.md içinde.', 'Structure, rules and commands are in AGENTS.md.')));
        return { path: target, template, files };
    }
}
