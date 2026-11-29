import { afterEach, describe, expect, it } from 'vitest';
import * as path from 'path';
import * as fs from 'fs-extra';
import { runThemeCheck } from '../src/theme/check';
import { OVERLAY_FILE, mergeLocale, scaffoldTheme, STARTER_TEMPLATES } from '../src/theme/scaffold';
import { makeTempDir } from './helpers';

const dirs: string[] = [];
afterEach(async () => {
    while (dirs.length) await fs.remove(dirs.pop() as string);
});

async function scaffold(template: string, name?: string): Promise<{ root: string; files: string[] }> {
    const root = await makeTempDir();
    dirs.push(root);
    const files = await scaffoldTheme(template, root, { name });
    return { root, files };
}

const AI_FILES = ['AGENTS.md', 'CLAUDE.md', 'llms.txt', 'CHANGELOG.md', 'listing/en.md', 'listing/tr.md', 'listing/screenshots/README.md'];
const SCHEMA_FILES = ['schemas/section.schema.json', 'schemas/template.schema.json', 'schemas/settings_schema.schema.json'];

describe('starter themes (#510)', () => {
    for (const template of [STARTER_TEMPLATES.games, STARTER_TEMPLATES.digital]) {
        it(`${template}: scaffolds on the shared core and passes theme check with no errors or warnings`, async () => {
            const { root, files } = await scaffold(template);
            expect(files).not.toContain(OVERLAY_FILE);
            expect(files).toEqual(expect.arrayContaining([...AI_FILES, ...SCHEMA_FILES, 'layout/theme.liquid', 'templates/order-complete.json']));
            expect(await fs.readFile(path.join(root, 'CLAUDE.md'), 'utf8')).toContain('@AGENTS.md');

            const result = await runThemeCheck(root);
            expect(result.themeVersion).toBe(2);
            expect(result.offenses).toEqual([]);
        });

        it(`${template}: listing has the front matter the marketplace reads`, async () => {
            const { root } = await scaffold(template);
            for (const file of ['listing/en.md', 'listing/tr.md']) {
                const front = /^---\n([\s\S]*?)\n---\n/.exec(await fs.readFile(path.join(root, file), 'utf8'))?.[1] ?? '';
                for (const field of ['tagline:', 'games:', 'categories:', 'features:']) expect(front).toContain(field);
            }
        });
    }

    it('games: has the game sections and merges its texts into every core locale', async () => {
        const { root, files } = await scaffold(STARTER_TEMPLATES.games);
        expect(files).toEqual(
            expect.arrayContaining(['sections/server-list.liquid', 'sections/main-chest.liquid', 'sections/main-vote.liquid', 'sections/main-punishments.liquid', 'sections/discord-widget.liquid', 'templates/chest.json']),
        );
        const en = await fs.readJson(path.join(root, 'locales/en.default.json'));
        expect(en.games.chest.title).toBe('Chest');
        expect(en.cart.title).toBe('Cart');
        const tr = await fs.readJson(path.join(root, 'locales/tr.json'));
        expect(tr.games.chest.title).toBe('Sandık');
        expect(tr.order.test_mode).toBe('Test modu');
    });

    it('digital: has licenses and pricing but no server, vote or punishment sections', async () => {
        const { files } = await scaffold(STARTER_TEMPLATES.digital);
        expect(files).toEqual(expect.arrayContaining(['sections/pricing-plans.liquid', 'sections/main-licenses.liquid', 'sections/changelog.liquid', 'templates/licenses.json']));
        for (const absent of ['sections/main-server.liquid', 'templates/store/server.json', 'sections/main-vote.liquid', 'sections/main-punishments.liquid', 'sections/server-list.liquid', 'templates/vote.json']) {
            expect(files).not.toContain(absent);
        }
    });

    it('patches theme_info from the overlay and from --name', async () => {
        const { root } = await scaffold(STARTER_TEMPLATES.digital);
        const info = (await fs.readJson(path.join(root, 'config/settings_schema.json')))[0];
        expect(info.theme_name).toBe('Crafter Digital Products Starter');
        expect(info.theme_version).toBe('1.0.0');

        const named = await scaffold(STARTER_TEMPLATES.games, 'My Network');
        expect((await fs.readJson(path.join(named.root, 'config/settings_schema.json')))[0].theme_name).toBe('My Network');
    });

    it('mergeLocale deep-merges objects and lets the overlay win', () => {
        expect(mergeLocale({ a: { b: 1, c: 2 }, d: 1 }, { a: { c: 3, e: 4 } })).toEqual({ a: { b: 1, c: 3, e: 4 }, d: 1 });
    });
});
