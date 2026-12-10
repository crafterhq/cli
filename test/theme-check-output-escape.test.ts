import { afterEach, describe, expect, it } from 'vitest';
import * as path from 'path';
import * as fs from 'fs-extra';
import { runThemeCheck } from '../src/theme/check';
import { findOutputEscapeIssues, type HtmlSettingIds } from '../src/theme/check/output-escape';
import { scaffoldTheme, STARTER_TEMPLATES } from '../src/theme/scaffold';
import { makeTempDir } from './helpers';

const dirs: string[] = [];
afterEach(async () => {
    while (dirs.length) await fs.remove(dirs.pop() as string);
});

const ids = (section: string[] = [], block: string[] = [], global: string[] = []): HtmlSettingIds => ({
    section: new Set(section),
    block: new Set(block),
    global: new Set(global),
});
const summary = (source: string, html: HtmlSettingIds = ids()) =>
    findOutputEscapeIssues(source, html).map((h) => `${h.line}:${h.code}:${h.expression}${h.kind ? `:${h.kind}` : ''}`);

describe('theme check: v2 output escaping (#245)', () => {
    it('warns when an HTML setting is output without | raw; resolves aliases, block loops and global settings', () => {
        const source = [
            '{%- assign s = section.settings -%}',
            '{{ section.settings.text }}',
            '{{ s.text }}',
            '{{ s.text | raw }}',
            '{{ s.heading }}',
            '{%- for b in section.blocks -%}{{ b.settings.answer }}{%- endfor -%}',
            '{{ block.settings.answer | default: "" }}',
            '{{ settings.footer_html }}',
            '{{ s.text | strip_html | truncate: 40 }}',
        ].join('\n');
        expect(summary(source, ids(['text'], ['answer'], ['footer_html']))).toEqual([
            '2:raw_missing:section.settings.text:setting',
            '3:raw_missing:s.text:setting',
            '6:raw_missing:b.settings.answer:setting',
            '7:raw_missing:block.settings.answer:setting',
            '8:raw_missing:settings.footer_html:setting',
        ]);
    });

    it('warns when a Lexical rich text field is output without lexical_html', () => {
        const source = ['{{ product.description }}', '{{ product.description | lexical_html }}', '{{ post.content | lexical_text | truncate: 100 }}', '{{ product.name }}'].join('\n');
        expect(summary(source)).toEqual(['1:raw_missing:product.description:rich_text']);
    });

    it('warns when customer data is output with | raw; not when escaped first or Lexical HTML', () => {
        const source = [
            '{{ customer.username | raw }}',
            '{%- for message in forumTopic.messages -%}{{ message.authorName | raw }}{%- endfor -%}',
            '{{ forumTopic.content | lexical_html | raw }}',
            '{{ ticket.message | escape | newline_to_br | raw }}',
            '{{ customer.username }}',
            '{{ section.settings.text | raw }}',
        ].join('\n');
        expect(summary(source, ids(['text']))).toEqual(['1:raw_customer_data:customer.username', '2:raw_customer_data:message.authorName']);
    });

    it('warns when community names are output with | raw (#691)', () => {
        const source = ['{%- for d in community.top_donators -%}{{ d.name | raw }}{%- endfor -%}', '{{ community.goals.first.title }}'].join('\n');
        expect(summary(source)).toEqual(['1:raw_customer_data:d.name']);
    });

    it('warns when a capture variable containing HTML is output without | raw', () => {
        const source = ['{% capture opts %}<li>{{ x }}</li>{% endcapture %}{% capture label %}{{ x }} ürün{% endcapture %}', '{{ opts }}{{ label }}', '{{ opts | raw }}'].join('\n');
        expect(summary(source)).toEqual(['2:raw_missing:opts:capture']);
    });

    it('does not check inside {% raw %}, {% comment %} and {% schema %}', () => {
        const source = ['{% comment %}{{ customer.name | raw }}{% endcomment %}', '{% raw %}{{ product.description }}{% endraw %}', '{{ product.description }}'].join('\n');
        expect(summary(source)).toEqual(['3:raw_missing:product.description:rich_text']);
    });

    it('finds HTML settings from the section schema in v2 themes; does not run on v1', async () => {
        const root = await makeTempDir();
        dirs.push(root);
        await scaffoldTheme(STARTER_TEMPLATES.v2, root);
        const file = path.join(root, 'sections/rich-text.liquid');
        await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace('{{ s.text | raw }}', '{{ s.text }}{{ customer.username | raw }}'));
        const result = await runThemeCheck(root);
        expect(result.offenses.filter((o) => o.severity !== 'info').map((o) => `${o.file}:${o.line}:${o.code}:${o.severity}`)).toEqual([
            'sections/rich-text.liquid:6:raw_missing:warning',
            'sections/rich-text.liquid:6:raw_customer_data:warning',
        ]);

        const v1 = await makeTempDir();
        dirs.push(v1);
        await fs.outputFile(path.join(v1, 'layout/theme.liquid'), '{{ content_for_header }}{{ content_for_layout }}');
        await fs.outputFile(path.join(v1, 'templates/index.liquid'), '{{ customer.username | raw }}{{ product.description }}');
        const v1Result = await runThemeCheck(v1);
        expect(v1Result.themeVersion).toBe(1);
        expect(v1Result.offenses.filter((o) => o.code.startsWith('raw_'))).toEqual([]);
    });
});
