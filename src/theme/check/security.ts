/**
 * Security and size rules (#253). The same check will also run on marketplace submissions (#195 review system);
 * applies to v1 and v2 themes.
 *   script_untrusted_source (warning) <script src> / dynamic import from outside the allowed CDNs and Crafter domains
 *   external_request        (warning) fetch / XHR / sendBeacon / WebSocket / EventSource / form action to a non-Crafter URL
 *   secret_embedded         (error)   secret key or token in the theme (crft_pat_, cct_, sk_live_, private key …)
 *   asset_too_large         (warning) file larger than 1 MB under assets/
 *   theme_too_large         (warning) total theme size over 50 MB (ZIP upload limit)
 */

export interface SecurityHit {
    code: 'script_untrusted_source' | 'external_request' | 'secret_embedded';
    severity: 'error' | 'warning';
    line: number;
    /** target domain for scripts/requests, kind for secrets (the value is never included) */
    detail: string;
}

/** Storefront and Crafter services */
const CRAFTER_HOST = /(^|\.)crafter\.(net|web)\.tr$/i;
/** Public CDNs allowed to load scripts, plus Turnstile (captcha) used by Crafter */
export const ALLOWED_SCRIPT_HOSTS = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'unpkg.com', 'challenges.cloudflare.com'];

export const ASSET_SIZE_WARNING_BYTES = 1024 * 1024;
export const THEME_SIZE_WARNING_BYTES = 50 * 1024 * 1024;

const SECRET_PATTERNS: Array<{ kind: string; pattern: RegExp }> = [
    { kind: 'Crafter CLI / developer token', pattern: /\bcrft_(?:pat|at|rt|ac)_[A-Za-z0-9_-]{16,}/g },
    { kind: 'Crafter server token', pattern: /\bcct_[A-Za-z0-9_-]{16,}/g },
    { kind: 'payment secret key', pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g },
    { kind: 'webhook secret', pattern: /\bwhsec_[A-Za-z0-9]{16,}/g },
    { kind: 'AWS access key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
    { kind: 'GitHub token', pattern: /\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{30,}/g },
    { kind: 'Slack token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
    { kind: 'Discord webhook', pattern: /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{20,}/g },
    { kind: 'private key', pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g },
];

function lineOf(source: string, index: number): number {
    return source.slice(0, index).split('\n').length;
}

/** Hostname of an absolute (http/https/ws/wss or //) URL; null for relative, Liquid-built or unparseable URLs */
export function absoluteHost(raw: string): string | null {
    const value = raw.trim();
    if (!/^(?:https?:|wss?:)?\/\//i.test(value) || /\{\{|\{%/.test(value)) return null;
    try {
        return new URL(value.startsWith('//') ? `https:${value}` : value).hostname.toLowerCase();
    } catch {
        return null;
    }
}

export const isCrafterHost = (host: string) => CRAFTER_HOST.test(host);
const isAllowedScriptHost = (host: string) => isCrafterHost(host) || ALLOWED_SCRIPT_HOSTS.includes(host);

function secretHits(source: string): SecurityHit[] {
    const hits: SecurityHit[] = [];
    for (const { kind, pattern } of SECRET_PATTERNS) {
        for (const match of source.matchAll(pattern)) hits.push({ code: 'secret_embedded', severity: 'error', line: lineOf(source, match.index ?? 0), detail: kind });
    }
    return hits;
}

/** fetch('…'), axios.get('…'), xhr.open('POST', '…'), navigator.sendBeacon('…'), new WebSocket('…'), new EventSource('…') */
const REQUEST_PATTERNS = [
    /\bfetch\s*\(\s*['"`]([^'"`]+)['"`]/g,
    /\baxios(?:\s*\.\s*(?:get|post|put|patch|delete|request))?\s*\(\s*['"`]([^'"`]+)['"`]/g,
    /\.open\s*\(\s*['"`][A-Za-z]+['"`]\s*,\s*['"`]([^'"`]+)['"`]/g,
    /\bsendBeacon\s*\(\s*['"`]([^'"`]+)['"`]/g,
    /\bnew\s+(?:WebSocket|EventSource)\s*\(\s*['"`]([^'"`]+)['"`]/g,
];

function requestHits(source: string, liquid: boolean): SecurityHit[] {
    const hits: SecurityHit[] = [];
    const patterns = liquid ? [...REQUEST_PATTERNS, /<form\b[^>]*\baction\s*=\s*["']([^"']+)["']/gi] : REQUEST_PATTERNS;
    for (const pattern of patterns) {
        for (const match of source.matchAll(pattern)) {
            const host = absoluteHost(match[1]);
            if (host && !isCrafterHost(host)) hits.push({ code: 'external_request', severity: 'warning', line: lineOf(source, match.index ?? 0), detail: host });
        }
    }
    return hits;
}

function scriptHits(source: string, liquid: boolean): SecurityHit[] {
    const hits: SecurityHit[] = [];
    const patterns = [
        /\bimport\s*\(\s*['"`]([^'"`]+)['"`]/g,
        /\bimportScripts\s*\(\s*['"`]([^'"`]+)['"`]/g,
        /\.src\s*=\s*['"`]([^'"`]+\.m?js(?:[?#][^'"`]*)?)['"`]/g,
        ...(liquid ? [/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi] : []),
    ];
    for (const pattern of patterns) {
        for (const match of source.matchAll(pattern)) {
            const host = absoluteHost(match[1]);
            if (host && !isAllowedScriptHost(host)) hits.push({ code: 'script_untrusted_source', severity: 'warning', line: lineOf(source, match.index ?? 0), detail: host });
        }
    }
    return hits;
}

/** .liquid, .json and assets/*.js sources */
export function findSecurityIssues(file: string, source: string): SecurityHit[] {
    const liquid = file.endsWith('.liquid');
    const code = liquid || file.endsWith('.js');
    const hits = [...secretHits(source), ...(code ? [...scriptHits(source, liquid), ...requestHits(source, liquid)] : [])];
    return hits.sort((a, b) => a.line - b.line);
}
