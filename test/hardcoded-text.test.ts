import { afterEach, describe, expect, it } from 'vitest';
import * as path from 'path';
import * as fs from 'fs-extra';
import { findHardcodedTextInJs, findHardcodedTextInLiquid } from '../src/theme/check/hardcoded-text';
import { runThemeCheck } from '../src/theme/check';
import { scaffoldTheme, STARTER_TEMPLATES } from '../src/theme/scaffold';
import { makeTempDir } from './helpers';

const dirs: string[] = [];
afterEach(async () => {
    while (dirs.length) await fs.remove(dirs.pop() as string);
});

const texts = (source: string) => findHardcodedTextInLiquid(source).map((hit) => `${hit.line}:${hit.kind}${hit.attribute ? `(${hit.attribute})` : ''}:${hit.text}`);

describe('hardcoded_text: .liquid', () => {
    it('finds text nodes and checked attributes', () => {
        const source = [
            '<h1>Mağaza</h1>',
            '<img src="{{ image }}" alt="Ürün görseli">',
            '<button aria-label="Close">{% render "icon" %}</button>',
            '<input placeholder="Search products" title=\'Ara\'>',
            '<p>{{ count }} items left</p>',
        ].join('\n');
        expect(texts(source)).toEqual([
            '1:text:Mağaza',
            '2:attribute(alt):Ürün görseli',
            '3:attribute(aria-label):Close',
            '4:attribute(placeholder):Search products',
            '4:attribute(title):Ara',
            '5:text:items left',
        ]);
    });

    it('finds plain-text Liquid fallbacks and ignores identifier-like values', () => {
        const source = [
            "<h1>{{ s.heading | default: 'Mağaza' }}</h1>",
            "{%- assign title = s.title | default: 'Store' -%}",
            "{{ 'Hoş geldin' }}",
            "<html lang=\"{{ request.locale.iso_code | default: 'en' }}\" data-scheme=\"{{ x | default: 'auto' }}\">",
            "<a href=\"{{ s.link | default: '/store' }}\">{{ s.label | default: label_fallback }}</a>",
            "{{ 'theme.css' | asset_url }} {{ website.name | default: 'Crafter' }} {{ 'store.title' | t }}",
        ].join('\n');
        expect(texts(source)).toEqual(['1:fallback:Mağaza', '2:fallback:Store', '3:fallback:Hoş geldin']);
    });

    it('ignores Liquid output, comments, schema, scripts, punctuation, digits and the brand name', () => {
        const source = [
            '{%- comment -%} Türkçe yorum serbest {%- endcomment -%}',
            '<!-- HTML yorumu -->',
            '<h2 class="h3" aria-label="{{ \'cart.title\' | t }}">{{ product.name }}</h2>',
            '<span>&copy; {{ "now" | date: "%Y" }} · — / 24/7 &nbsp; 100%</span>',
            '<a href="/">Crafter</a>',
            '<script>var x = "Merhaba";</script><style>.a::after { content: "Metin"; }</style>',
            '<{{ heading_tag }} class="hero">{{ s.heading }}</{{ heading_tag }}>',
            '{% if a > b %}{% endif %}',
            '{% schema %}{ "name": "Bölüm", "settings": [{ "type": "text", "id": "x", "default": "Mağaza" }] }{% endschema %}',
        ].join('\n');
        expect(texts(source)).toEqual([]);
    });
});

describe('hardcoded_text: JS', () => {
    it('finds strings with non-ASCII letters; ignores comments, ASCII strings and regexes', () => {
        const source = [
            '// Türkçe yorum: "Sepete eklendi"',
            '/* çok satırlı',
            '   yorum */',
            "var a = 'Ürün eklendi'; var g = 'Added to cart';",
            'var b = "add-to-cart", c = `${a} ürün`;',
            "var re = /['\"]ö/g; var d = 4 / 2; var e = 'ok';",
            "var f = '€ 10 · —';",
        ].join('\n');
        expect(findHardcodedTextInJs(source).map((hit) => `${hit.line}:${hit.text}`)).toEqual(['4:Ürün eklendi', '5:${a} ürün']);
    });
});

describe('hardcoded_text: theme check', () => {
    it('no warnings on the starter theme; reports added hardcoded text with its line', async () => {
        const root = await makeTempDir();
        dirs.push(root);
        await scaffoldTheme(STARTER_TEMPLATES.v2, root);
        expect((await runThemeCheck(root)).offenses.filter((o) => o.code === 'hardcoded_text')).toEqual([]);

        const store = path.join(root, 'sections/main-store.liquid');
        const storeSource = await fs.readFile(store, 'utf8');
        // Inserted line: right below the section's first <div class="section"> line
        const insertedLine = storeSource.split('\n').findIndex((line) => line.includes('<div class="section">')) + 2;
        await fs.writeFile(store, storeSource.replace('<div class="section">', '<div class="section">\n<p>Sunucular</p>'));
        const js = path.join(root, 'assets/theme.js');
        await fs.writeFile(js, `${await fs.readFile(js, 'utf8')}\nconsole.log('Sepet güncellendi');\n`);

        const hits = (await runThemeCheck(root)).offenses.filter((o) => o.code === 'hardcoded_text');
        expect(hits.map((o) => `${o.file}:${o.severity}`)).toEqual(['sections/main-store.liquid:warning', 'assets/theme.js:warning']);
        expect(hits[0].line).toBe(insertedLine);
        expect(hits[0].message).toContain('Sunucular');
    });
});
