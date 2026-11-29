/**
 * Simple TR/EN text selection. Language precedence: --lang flag, CRAFTER_LANG, OS locale (LC_ALL, LC_MESSAGES, LANG), Intl.
 * Texts are written in both languages at the call site: m('Türkçe', 'English').
 */

export type Lang = 'tr' | 'en';

let current: Lang | undefined;

function normalize(value: string | undefined): Lang | undefined {
    if (!value) return undefined;
    const lower = value.trim().toLowerCase();
    if (!lower || lower === 'c' || lower === 'posix') return undefined;
    return lower.startsWith('tr') ? 'tr' : 'en';
}

export function detectLang(env: NodeJS.ProcessEnv = process.env): Lang {
    const fromEnv = normalize(env.CRAFTER_LANG) ?? normalize(env.LC_ALL) ?? normalize(env.LC_MESSAGES) ?? normalize(env.LANG);
    if (fromEnv) return fromEnv;
    try {
        return normalize(Intl.DateTimeFormat().resolvedOptions().locale) ?? 'en';
    } catch {
        return 'en';
    }
}

export function setLang(lang: string | undefined): void {
    current = normalize(lang) ?? current;
}

export function getLang(): Lang {
    if (!current) current = detectLang();
    return current;
}

/** For tests */
export function resetLang(): void {
    current = undefined;
}

export function m(trText: string, enText: string): string {
    return getLang() === 'tr' ? trText : enText;
}
