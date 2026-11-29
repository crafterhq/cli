/**
 * `hardcoded_text` rule: finds user-facing text printed in a theme without translation (#252/#427).
 * Shopify Dawn model: every visible text comes from locales/ files via `{{ 'key' | t }}`;
 * JS files don't contain text (they read it from a JSON block in the layout or from data-* attributes).
 *
 * .liquid: text nodes without Liquid output and alt / aria-label / placeholder / title attributes,
 *          plus plain-text fallbacks such as `| default: 'Text'`.
 * .js:     string literals containing non-ASCII letters (comments are ignored).
 * Punctuation, digits and the brand name ("Crafter") don't count as text.
 */

export interface HardcodedText {
    line: number;
    text: string;
    /** text: text node, attribute: attribute (with its name), fallback: Liquid fallback text, js: JS string */
    kind: 'text' | 'attribute' | 'fallback' | 'js';
    attribute?: string;
}

/** Words that don't count as text: the brand name */
export const HARDCODED_TEXT_ALLOWLIST = ['Crafter'];

const CHECKED_ATTRIBUTES = ['alt', 'aria-label', 'placeholder', 'title'];
const LETTER = /\p{L}/u;
const NON_ASCII_LETTER = /[^\x00-\x7F]/;

function lineOf(source: string, index: number): number {
    let line = 1;
    for (let i = 0; i < index && i < source.length; i++) if (source.charCodeAt(i) === 10) line++;
    return line;
}

/** Blanks out matched ranges with spaces; newlines are kept so line numbers don't change */
function mask(source: string, pattern: RegExp): string {
    return source.replace(pattern, (match) => match.replace(/[^\n]/g, ' '));
}

function withoutAllowed(text: string): string {
    let out = text.replace(/&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, ' ');
    for (const word of HARDCODED_TEXT_ALLOWLIST) out = out.replace(new RegExp(`\\b${word}\\b`, 'g'), ' ');
    return out;
}

/** Whether this is visible text: contains letters (excluding the brand name and HTML entities) */
function hasLetters(text: string): boolean {
    return LETTER.test(withoutAllowed(text));
}

/**
 * Whether a Liquid string literal looks like text: contains letters and has a non-ASCII letter, a space or a leading capital.
 * Values such as `'auto'`, `'center'`, `'theme.css'` don't count as text.
 */
function looksLikeText(value: string): boolean {
    const text = withoutAllowed(value).trim();
    if (!LETTER.test(text)) return false;
    return NON_ASCII_LETTER.test(text) || /\p{L}\s+\p{L}/u.test(text) || /^\p{Lu}/u.test(text);
}

function shorten(text: string): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    return clean.length > 60 ? `${clean.slice(0, 57)}…` : clean;
}

export function findHardcodedTextInLiquid(source: string): HardcodedText[] {
    const found: HardcodedText[] = [];
    let text = source;
    // Non-text blocks: comments, schema, inline JS/CSS
    text = mask(text, /\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g);
    text = mask(text, /\{%-?\s*(schema|javascript|stylesheet|style)\s*-?%\}[\s\S]*?\{%-?\s*end\1\s*-?%\}/g);
    text = mask(text, /\{%-?\s*raw\s*-?%\}[\s\S]*?\{%-?\s*endraw\s*-?%\}/g);
    text = mask(text, /<!--[\s\S]*?-->/g);
    text = mask(text, /<(script|style)\b[\s\S]*?<\/\1\s*>/gi);

    // Plain-text fallbacks in Liquid: {{ x | default: 'Store' }}, {% assign y = x | default: 'Store' %}, {{ 'Store' }}
    for (const markup of text.matchAll(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g)) {
        const expression = markup[0];
        const literals = [...expression.matchAll(/\|\s*default\s*:\s*(['"])((?:(?!\1)[\s\S])*)\1/g)].map((match) => ({ value: match[2], at: match.index ?? 0 }));
        const bare = /^\{\{-?\s*(['"])((?:(?!\1)[\s\S])*)\1/.exec(expression);
        if (bare && !/\|\s*t\b/.test(expression)) literals.push({ value: bare[2], at: 0 });
        for (const literal of literals) {
            if (looksLikeText(literal.value)) found.push({ line: lineOf(source, (markup.index ?? 0) + literal.at), text: shorten(literal.value), kind: 'fallback' });
        }
    }

    // Keep tags named via Liquid (<{{ heading_tag }} …>) as tags
    text = text.replace(/<(\/?)(\{\{[\s\S]*?\}\})/g, (_match, slash: string, output: string) => `<${slash}x${output.slice(1).replace(/[^\n]/g, ' ')}`);

    // Liquid tags and outputs are treated as producing no text (outputs are translations or store data)
    text = mask(text, /\{\{[\s\S]*?\}\}/g);
    text = mask(text, /\{%[\s\S]*?%\}/g);

    // HTML tags: checked attributes, then text nodes outside tags
    for (const tag of text.matchAll(/<[!/]?[A-Za-z][^>]*>/g)) {
        for (const attr of tag[0].matchAll(/(?:^|\s)([A-Za-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
            const name = attr[1].toLowerCase();
            const value = attr[2] ?? attr[3] ?? '';
            if (CHECKED_ATTRIBUTES.includes(name) && hasLetters(value)) {
                found.push({ line: lineOf(source, (tag.index ?? 0) + (attr.index ?? 0)), text: shorten(value), kind: 'attribute', attribute: name });
            }
        }
    }
    text = mask(text, /<[!/]?[A-Za-z][^>]*>/g);
    for (const node of text.matchAll(/[^\s][^\n]*/g)) {
        if (hasLetters(node[0])) found.push({ line: lineOf(source, node.index ?? 0), text: shorten(node[0]), kind: 'text' });
    }
    return found.sort((a, b) => a.line - b.line);
}

/** JS string literals (comments and regex literals are skipped) */
function jsStrings(source: string): Array<{ value: string; index: number }> {
    const out: Array<{ value: string; index: number }> = [];
    let i = 0;
    let previous = '';
    const regexAllowedAfter = /[(,=:[!&|?{};+\-*%<>~^]|^$/;
    while (i < source.length) {
        const ch = source[i];
        const next = source[i + 1];
        if (ch === '/' && next === '/') {
            const end = source.indexOf('\n', i);
            i = end === -1 ? source.length : end;
            continue;
        }
        if (ch === '/' && next === '*') {
            const end = source.indexOf('*/', i + 2);
            i = end === -1 ? source.length : end + 2;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            const start = i;
            let value = '';
            i++;
            while (i < source.length && source[i] !== ch) {
                if (source[i] === '\\') {
                    value += source[i + 1] ?? '';
                    i += 2;
                    continue;
                }
                if (ch !== '`' && source[i] === '\n') break;
                value += source[i];
                i++;
            }
            i++;
            out.push({ value, index: start });
            previous = ch;
            continue;
        }
        if (ch === '/' && (regexAllowedAfter.test(previous) || /(?:^|[^\w$])(?:return|typeof|case|in|of)$/.test(source.slice(Math.max(0, i - 12), i).trimEnd()))) {
            // Regex literal: quotes inside it don't start a string
            i++;
            let inClass = false;
            while (i < source.length && source[i] !== '\n') {
                if (source[i] === '\\') {
                    i += 2;
                    continue;
                }
                if (source[i] === '[') inClass = true;
                else if (source[i] === ']') inClass = false;
                else if (source[i] === '/' && !inClass) break;
                i++;
            }
            i++;
            previous = '/';
            continue;
        }
        if (!/\s/.test(ch)) previous = ch;
        i++;
    }
    return out;
}

export function findHardcodedTextInJs(source: string): HardcodedText[] {
    return jsStrings(source)
        .filter(({ value }) => LETTER.test(withoutAllowed(value).replace(/[\x00-\x7F]/g, '')))
        .map(({ value, index }) => ({ line: lineOf(source, index), text: shorten(value), kind: 'js' as const }));
}
