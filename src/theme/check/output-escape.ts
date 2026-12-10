/**
 * Output escaping is on by default in v2 themes (#245): `{{ x }}` escapes HTML, `{{ x | raw }}` prints it as is.
 * HTML produced by the engine itself (content_for_header, content_for_layout, {% section %} output, block.crafter_attributes,
 * `| lexical_html`, `_html` translation keys) is already marked trusted and needs no `| raw`.
 * These rules only run on v2 themes.
 *   raw_missing        (warning) an HTML-producing field (richtext / inline_richtext / html setting) is printed without `| raw`;
 *                                a Lexical rich text field (e.g. product.description) is printed without `| lexical_html`;
 *                                a `{% capture %}` variable containing HTML is printed without `| raw`
 *   raw_customer_data  (warning) customer data (customer, forum topic/message, support ticket, profile …) is printed unescaped with `| raw`
 */

export interface OutputEscapeHit {
    code: 'raw_missing' | 'raw_customer_data';
    severity: 'warning';
    line: number;
    /** the printed expression (e.g. `section.settings.text`) */
    expression: string;
    /** raw_missing: 'setting' → `| raw`, 'rich_text' → `| lexical_html` */
    kind?: 'setting' | 'rich_text' | 'capture';
}

/** Schema types whose setting values are HTML (rich text / HTML input in the editor) */
export const HTML_SETTING_TYPES = new Set(['richtext', 'inline_richtext', 'html']);

/** Rich text fields that arrive as Lexical JSON in storefront data: printed with `| lexical_html` */
const RICH_TEXT_FIELDS = ['product.description', 'post.content', 'page.content', 'article.content', 'forumTopic.content', 'faq.answer'];

/** Data roots written by or belonging to the customer (visitor) (storefront context, contexts/engine.ts) */
const CUSTOMER_ROOTS = new Set([
    'customer',
    'profileUser',
    'forumTopic',
    'forumTopics',
    'wallMessages',
    'ticket',
    'tickets',
    'myApplications',
    'formDetail',
    'search',
    'request',
    // Community data (#691): buyer usernames, goal titles and purchased item names
    'community',
]);

/** If one of these filters comes before `raw`, the value is already escaped/encoded or trusted HTML */
const NEUTRALIZING_FILTERS = new Set([
    'escape',
    'escape_once',
    'lexical_html',
    'markdown',
    'json',
    'url_encode',
    'url_escape',
    'money',
    'money_with_currency',
    'money_without_currency',
    'store_money',
    'size',
    'plus',
    'minus',
    'times',
    'divided_by',
]);

export interface HtmlSettingIds {
    /** HTML settings in the section schema (`section.settings.<id>`) */
    section: Set<string>;
    /** HTML settings of blocks in the section schema (`block.settings.<id>`) */
    block: Set<string>;
    /** HTML settings in config/settings_schema.json (`settings.<id>`) */
    global: Set<string>;
}

function lineOf(source: string, index: number): number {
    return source.slice(0, index).split('\n').length;
}

/** Blanks out `{% raw %}`, `{% comment %}` and `{% schema %}` content with same-length spaces (line numbers are kept) */
function maskBlocks(source: string): string {
    const blank = (s: string) => s.replace(/[^\n]/g, ' ');
    return source
        .replace(/\{%-?\s*raw\s*-?%\}[\s\S]*?\{%-?\s*endraw\s*-?%\}/g, blank)
        .replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, blank)
        .replace(/\{%-?\s*schema\s*-?%\}[\s\S]*?\{%-?\s*endschema\s*-?%\}/g, blank);
}

/** Splits on `|` characters outside quotes */
function splitFilters(expression: string): string[] {
    const parts: string[] = [];
    let current = '';
    let quote: string | null = null;
    for (const ch of expression) {
        if (quote) {
            if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === '|') {
            parts.push(current);
            current = '';
            continue;
        }
        current += ch;
    }
    parts.push(current);
    return parts.map((p) => p.trim());
}

const PATH = /^([A-Za-z_][\w-]*(?:\s*\.\s*[A-Za-z_][\w-]*|\[\s*\d+\s*\])*)$/;

function normalizePath(path: string): string {
    return path.replace(/\s+/g, '').replace(/\[\d+\]/g, '');
}

/** Aliases in the file: `assign s = section.settings`, `for b in section.blocks`, `for m in forumTopic.messages` … */
function collectAliases(source: string): Map<string, string> {
    const aliases = new Map<string, string>();
    for (const match of source.matchAll(/(?:\{%-?\s*|\n\s*)assign\s+([A-Za-z_][\w-]*)\s*=\s*([A-Za-z_][\w.\-[\]]*)\s*(?=-?%\}|\n|$)/g)) {
        aliases.set(match[1], normalizePath(match[2]));
    }
    for (const match of source.matchAll(/(?:\{%-?\s*|\n\s*)for\s+([A-Za-z_][\w-]*)\s+in\s+([A-Za-z_][\w.\-[\]]*)/g)) {
        // the loop variable is an item of the collection: `section.blocks` → `block`
        const collection = normalizePath(match[2]);
        aliases.set(match[1], collection === 'section.blocks' ? 'block' : `${collection}[]`);
    }
    return aliases;
}

/** Expands aliases down to the root: `s.text` → `section.settings.text`, `b.settings.x` → `block.settings.x` */
function resolve(path: string, aliases: Map<string, string>): string {
    let current = path;
    for (let depth = 0; depth < 5; depth++) {
        const [head, ...rest] = current.split('.');
        const target = aliases.get(head);
        if (!target || target === head) break;
        current = [target, ...rest].join('.');
    }
    return current;
}

function rootOf(resolved: string): string {
    return resolved.split(/[.[]/)[0];
}

function isHtmlSetting(resolved: string, ids: HtmlSettingIds): boolean {
    const section = /^section\.settings\.(.+)$/.exec(resolved);
    if (section) return ids.section.has(section[1]);
    const block = /^(?:block|section\.blocks\[\])\.settings\.(.+)$/.exec(resolved);
    if (block) return ids.block.has(block[1]);
    const global = /^settings\.(.+)$/.exec(resolved);
    if (global) return ids.global.has(global[1]);
    return false;
}

function isRichTextField(path: string, resolved: string): boolean {
    return RICH_TEXT_FIELDS.includes(path) || RICH_TEXT_FIELDS.includes(resolved);
}

/** .liquid: checks `{{ … }}` outputs */
export function findOutputEscapeIssues(source: string, ids: HtmlSettingIds): OutputEscapeHit[] {
    const masked = maskBlocks(source);
    const aliases = collectAliases(masked);
    // {% capture x %}…{% endcapture %} variables containing HTML tags
    const htmlCaptures = new Set<string>();
    for (const match of masked.matchAll(/\{%-?\s*capture\s+([A-Za-z_][\w-]*)\s*-?%\}([\s\S]*?)\{%-?\s*endcapture\s*-?%\}/g)) {
        if (/<[A-Za-z!/]/.test(match[2])) htmlCaptures.add(match[1]);
    }
    const hits: OutputEscapeHit[] = [];
    for (const match of masked.matchAll(/\{\{-?([\s\S]*?)-?\}\}/g)) {
        const [head, ...filterParts] = splitFilters(match[1]);
        const pathMatch = PATH.exec(head);
        if (!pathMatch) continue; // literal text, number or complex expression
        const path = normalizePath(pathMatch[1]);
        const resolved = resolve(path, aliases);
        const filters = filterParts.map((f) => f.split(/[\s:]/)[0]);
        const line = lineOf(source, match.index ?? 0);
        const rawIndex = filters.lastIndexOf('raw');

        if (rawIndex >= 0) {
            const neutralized = filters.slice(0, rawIndex).some((f) => NEUTRALIZING_FILTERS.has(f));
            const root = rootOf(resolved);
            const fromCustomer = CUSTOMER_ROOTS.has(root) || CUSTOMER_ROOTS.has(rootOf(path));
            if (fromCustomer && !neutralized) hits.push({ code: 'raw_customer_data', severity: 'warning', line, expression: path });
            continue;
        }

        // HTML fields printed without filters (or only `default`): escaped in v2, so tags show up as text
        if (filters.some((f) => f !== 'default')) continue;
        if (isHtmlSetting(resolved, ids)) hits.push({ code: 'raw_missing', severity: 'warning', line, expression: path, kind: 'setting' });
        else if (htmlCaptures.has(path)) hits.push({ code: 'raw_missing', severity: 'warning', line, expression: path, kind: 'capture' });
        else if (isRichTextField(path, resolved)) hits.push({ code: 'raw_missing', severity: 'warning', line, expression: path, kind: 'rich_text' });
    }
    return hits;
}
