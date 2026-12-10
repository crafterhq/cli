import { afterEach, describe, expect, it } from 'vitest';
import * as path from 'path';
import * as fs from 'fs-extra';
import { runThemeCheck } from '../src/theme/check';
import { scaffoldTheme, STARTER_TEMPLATES, templatesRoot } from '../src/theme/scaffold';
import { makeTempDir } from './helpers';

const dirs: string[] = [];
afterEach(async () => {
    while (dirs.length) await fs.remove(dirs.pop() as string);
});

async function starterCopy(): Promise<string> {
    const root = await makeTempDir();
    dirs.push(root);
    await scaffoldTheme(STARTER_TEMPLATES.v2, root);
    return root;
}

/** Info notes (e.g. order_complete_default, #465) are not part of the warning/error list */
const codes = (result: Awaited<ReturnType<typeof runThemeCheck>>) =>
    result.offenses.filter((o) => o.severity !== 'info').map((o) => `${o.file}:${o.code}`);

describe('theme check', () => {
    it('the starter theme (starter-v2) passes with no errors or warnings', async () => {
        const result = await runThemeCheck(path.join(templatesRoot(), STARTER_TEMPLATES.v2));
        expect(result.themeVersion).toBe(2);
        expect(result.offenses.filter((o) => o.severity !== 'info')).toEqual([]);
    });

    it('accepts "@app" app blocks (#410, #679) and reports a duplicate placeholder', async () => {
        const root = await starterCopy();
        // The starter's product, page and apps sections accept app blocks
        const apps = await fs.readFile(path.join(root, 'sections/apps.liquid'), 'utf8');
        expect(apps).toContain('{ "type": "@app" }');
        expect(codes(await runThemeCheck(root))).toEqual([]);
        await fs.writeFile(
            path.join(root, 'sections/apps.liquid'),
            apps.replace('"blocks": [{ "type": "@app" }]', '"blocks": [{ "type": "@app" }, { "type": "@app" }]')
        );
        expect(codes(await runThemeCheck(root))).toContain('sections/apps.liquid:schema_block_duplicate');
    });

    it('info note (not a warning) when the order-complete template is missing; none with the template or on v1 (#465)', async () => {
        const root = await starterCopy();
        // The starter ships an order-complete template; remove it to check the missing-template note
        await fs.remove(path.join(root, 'templates/order-complete.json'));
        const info = (result: Awaited<ReturnType<typeof runThemeCheck>>) => result.offenses.filter((o) => o.code === 'order_complete_default');
        const missing = info(await runThemeCheck(root));
        expect(missing).toHaveLength(1);
        expect(missing[0]).toMatchObject({ severity: 'info', file: 'templates/order-complete.json' });
        await fs.writeJson(path.join(root, 'templates/order-complete.json'), { sections: {}, order: [] });
        expect(info(await runThemeCheck(root))).toEqual([]);
    });

    it('reports JSON templates the editor would reject with the same codes as the backend', async () => {
        const root = await starterCopy();
        const file = path.join(root, 'templates/index.json');
        const template = await fs.readJson(file);
        template.sections.hero.settings.height = 'huge';
        template.sections.hero.blocks.extra = { type: 'button' };
        template.sections.unknown = { type: 'yok' };
        template.order.push('ghost');
        await fs.writeJson(file, template);
        const found = codes(await runThemeCheck(root));
        expect(found).toEqual(
            expect.arrayContaining([
                'templates/index.json:invalid_setting_value',
                'templates/index.json:max_blocks_exceeded',
                'templates/index.json:block_limit_exceeded',
                'templates/index.json:block_not_in_order',
                'templates/index.json:unknown_section_type',
                'templates/index.json:order_unknown_section',
            ]),
        );
    });

    it('finds schema, Liquid, reference and locale file errors', async () => {
        const root = await starterCopy();
        const hero = path.join(root, 'sections/hero.liquid');
        let source = await fs.readFile(hero, 'utf8');
        source = source
            .replace('"default": "center"', '"default": "middle"')
            .replace('{{ s.heading }}', "{{ s.heading | nope }}{% render 'yok' %}{{ 'yok.anahtar' | t }}")
            .replace('"name": "t:sections.hero.name"', '"name": "t:sections.hero.yok"');
        await fs.writeFile(hero, source);
        await fs.writeFile(path.join(root, 'snippets/bozuk.liquid'), "₺ {% if a %}{% section 'yok' %}");
        const tr = await fs.readJson(path.join(root, 'locales/tr.json'));
        delete tr.cart.title;
        await fs.writeJson(path.join(root, 'locales/tr.json'), tr);

        const found = codes(await runThemeCheck(root));
        expect(found).toEqual(
            expect.arrayContaining([
                'sections/hero.liquid:setting_default_invalid',
                'sections/hero.liquid:liquid_unknown_filter',
                'sections/hero.liquid:missing_snippet',
                'sections/hero.liquid:locale_key_missing',
                'sections/hero.liquid:schema_translation_missing',
                'snippets/bozuk.liquid:liquid_syntax',
                'snippets/bozuk.liquid:missing_section',
                'snippets/bozuk.liquid:money_hardcoded',
                'locales/tr.json:locale_key_untranslated',
            ]),
        );
    });

    it('preset blocks and settings must match the schema', async () => {
        const root = await starterCopy();
        const file = path.join(root, 'sections/faq.liquid');
        const source = (await fs.readFile(file, 'utf8')).replace('"presets": [', '"presets": [{ "name": "Bozuk", "blocks": [{ "type": "yok" }], "settings": { "heading": 5 } },');
        await fs.writeFile(file, source);
        const result = await runThemeCheck(root);
        const presets = result.offenses.filter((o) => o.code === 'preset_invalid').map((o) => o.message);
        expect(presets.some((msg) => msg.includes('unknown_block_type'))).toBe(true);
        expect(presets.some((msg) => msg.includes('invalid_setting_value'))).toBe(true);
    });

    it('t: keys in setting values must exist in the default locale file (#442)', async () => {
        const root = await starterCopy();
        const file = path.join(root, 'templates/index.json');
        const template = await fs.readJson(file);
        expect(template.sections.hero.settings.heading).toBe('t:content.hero.heading');
        template.sections.hero.settings.heading = 't:content.yok';
        template.sections.hero.blocks.shop.settings.label = 't:content.yok_blok';
        await fs.writeJson(file, template);
        const hero = path.join(root, 'sections/hero.liquid');
        const source = (await fs.readFile(hero, 'utf8'))
            .replace('"default": "t:content.hero.heading"', '"default": "t:content.yok_varsayilan"')
            .replace('"label": "t:content.hero.join_server"', '"label": "t:content.yok_preset"');
        await fs.writeFile(hero, source);

        const result = await runThemeCheck(root);
        const missing = result.offenses.filter((o) => o.code === 'locale_key_missing').map((o) => `${o.file}:${o.message}`);
        expect(missing).toHaveLength(4);
        for (const key of ['content.yok"', 'content.yok_blok', 'content.yok_varsayilan', 'content.yok_preset']) {
            expect(missing.some((msg) => msg.includes(key))).toBe(true);
        }
        expect(result.offenses.filter((o) => o.severity !== 'info').every((o) => o.code === 'locale_key_missing')).toBe(true);
    });

    it('crafter-manifest.json is optional; the version is inferred from the template files', async () => {
        const root = await starterCopy();
        await fs.remove(path.join(root, 'crafter-manifest.json'));
        const result = await runThemeCheck(root);
        expect(result.themeVersion).toBe(2);
        expect(result.offenses.filter((o) => o.severity !== 'info')).toEqual([]);

        const legacy = await makeTempDir();
        dirs.push(legacy);
        await fs.outputFile(path.join(legacy, 'templates/index.liquid'), 'merhaba');
        await fs.outputJson(path.join(legacy, 'config/settings_schema.json'), [{ name: 'theme_info', theme_name: 'Eski' }]);
        const legacyResult = await runThemeCheck(legacy);
        expect(legacyResult.themeVersion).toBe(1);
        expect(codes(legacyResult)).toEqual(
            expect.arrayContaining(['layout/theme.liquid:layout_missing', 'config/settings_schema.json:theme_info_incomplete']),
        );
        expect(codes(legacyResult).some((c) => c.includes('manifest'))).toBe(false);
        // v1 themes are never asked for the order-complete template (#465)
        expect(codes(legacyResult).some((c) => c.includes('order_complete_default'))).toBe(false);
    });

    it('SDK required (#447): cart localStorage, checkout link and Intl currency format', async () => {
        const root = await starterCopy();
        await fs.writeFile(
            path.join(root, 'assets/eski-sepet.js'),
            [
                "var KEY = 'cart';",
                'var items = JSON.parse(localStorage.getItem(KEY) || "[]");',
                "localStorage.setItem('crafter_cart_coupon', 'X');",
                "new Intl.NumberFormat('tr', { style: 'currency', currency: 'TRY' }).format(1);",
                "window.location.href = '/checkout?purpose=cart';",
                "new Intl.NumberFormat('tr').format(2);",
            ].join('\n'),
        );
        const cart = path.join(root, 'sections/main-cart.liquid');
        const source = (await fs.readFile(cart, 'utf8')).replace(
            'href="/checkout?purpose=cart" data-checkout>',
            'href="/checkout">x</a><a href="{{ \'/checkout?purpose=cart\' | locale_url }}" data-checkout>',
        );
        await fs.writeFile(cart, source);

        const result = await runThemeCheck(root);
        const sdk = result.offenses
            .filter((o) => /sdk_|checkout_|money_reimplemented/.test(o.code))
            .map((o) => `${o.file}:${o.line}:${o.code}:${o.severity}`);
        expect(sdk).toEqual(
            expect.arrayContaining([
                'assets/eski-sepet.js:2:sdk_cart_storage:error',
                'assets/eski-sepet.js:3:sdk_cart_storage:error',
                'assets/eski-sepet.js:4:money_reimplemented:warning',
                'assets/eski-sepet.js:5:checkout_without_sdk:warning',
            ]),
        );
        expect(sdk.filter((o) => o.startsWith('sections/main-cart.liquid')).map((o) => o.split(':').slice(2).join(':')).sort()).toEqual([
            'checkout_link_purpose:error',
            'checkout_locale_url:error',
        ]);
        // Intl formatting without a currency and the color mode key are allowed
        expect(sdk.some((o) => o.startsWith('assets/eski-sepet.js:6'))).toBe(false);
        expect(sdk.some((o) => o.startsWith('layout/'))).toBe(false);
    });

    it('SDK rules do not run on v1 themes', async () => {
        const legacy = await makeTempDir();
        dirs.push(legacy);
        await fs.outputFile(path.join(legacy, 'templates/index.liquid'), '<a href="/checkout">x</a>');
        await fs.outputFile(path.join(legacy, 'assets/app.js'), "localStorage.getItem('cart');");
        expect(codes(await runThemeCheck(legacy)).some((c) => /sdk_|checkout_/.test(c))).toBe(false);
    });

    it('warns when theme_info is missing', async () => {
        const root = await starterCopy();
        const file = path.join(root, 'config/settings_schema.json');
        await fs.writeJson(file, (await fs.readJson(file)).slice(1));
        expect(codes(await runThemeCheck(root))).toEqual(['config/settings_schema.json:theme_info_missing']);
    });
});

describe('theme init (scaffold)', () => {
    it('copies the starter-v2 template, writes the name to the manifest and brings all files including README', async () => {
        const root = await makeTempDir();
        dirs.push(root);
        const target = path.join(root, 'yeni-tema');
        const files = await scaffoldTheme(STARTER_TEMPLATES.v2, target, { name: 'Deneme' });
        expect(files).toEqual(expect.arrayContaining(['crafter-manifest.json', 'layout/theme.liquid', 'sections/header-group.json', 'templates/index.json', 'locales/en.default.json', 'README.md', '.crafterignore']));
        const schema = await fs.readJson(path.join(target, 'config/settings_schema.json'));
        expect(schema[0]).toMatchObject({ name: 'theme_info', theme_name: 'Deneme', theme_version: '0.1.0', theme_author: 'Crafter' });
    });
});
