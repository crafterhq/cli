/**
 * SDK is mandatory in themes (#447): the storefront adds the Crafter SDK (`window.Crafter`) to every v2 page. Cart, money display,
 * language selection and checkout go through the SDK; a theme that reimplements them breaks compatibility with the storefront
 * checkout and the hybrid cart (#434). These rules only run on v2 themes.
 *   sdk_cart_storage       (error)   localStorage 'cart' / 'crafter_cart_coupon' is read or written directly → Crafter.cart
 *   checkout_link_purpose  (error)   `/checkout` link has no `purpose=` (falls back to balance top-up) → Crafter.checkout()
 *   checkout_locale_url    (error)   `/checkout` is prefixed with `| locale_url`; checkout does not open on a prefixed URL
 *   checkout_without_sdk   (warning) JS navigates to `/checkout` itself → Crafter.checkout()
 *   money_reimplemented    (warning) JS formats money with Intl → Crafter.money.format()
 */

export interface SdkUsageHit {
    code: 'sdk_cart_storage' | 'checkout_link_purpose' | 'checkout_locale_url' | 'checkout_without_sdk' | 'money_reimplemented';
    severity: 'error' | 'warning';
    line: number;
}

const CART_KEYS = ['cart', 'crafter_cart_coupon'];

function lineOf(source: string, index: number): number {
    return source.slice(0, index).split('\n').length;
}

/** Direct access to the localStorage cart key: `.getItem('cart')`, `['cart']`, or `.setItem(KEY` with a variable set to 'cart' */
function cartStorageHits(source: string): SdkUsageHit[] {
    const hits: SdkUsageHit[] = [];
    const keys = CART_KEYS.join('|');
    const direct = new RegExp(`\\.\\s*(?:getItem|setItem|removeItem)\\s*\\(\\s*['"\`](?:${keys})['"\`]|localStorage\\s*\\[\\s*['"\`](?:${keys})['"\`]\\s*\\]`, 'g');
    for (const match of source.matchAll(direct)) hits.push({ code: 'sdk_cart_storage', severity: 'error', line: lineOf(source, match.index ?? 0) });
    const aliases = new Set<string>();
    for (const match of source.matchAll(new RegExp(`\\b([A-Za-z_$][\\w$]*)\\s*=\\s*['"\`](?:${keys})['"\`]`, 'g'))) aliases.add(match[1]);
    for (const alias of aliases) {
        const viaAlias = new RegExp(`\\.\\s*(?:getItem|setItem|removeItem)\\s*\\(\\s*${alias.replace(/\$/g, '\\$')}\\b`, 'g');
        for (const match of source.matchAll(viaAlias)) hits.push({ code: 'sdk_cart_storage', severity: 'error', line: lineOf(source, match.index ?? 0) });
    }
    return hits;
}

function moneyHits(source: string): SdkUsageHit[] {
    const hits: SdkUsageHit[] = [];
    for (const match of source.matchAll(/Intl\s*\.\s*NumberFormat\s*\(([^)]*)\)/g)) {
        if (/currency/.test(match[1])) hits.push({ code: 'money_reimplemented', severity: 'warning', line: lineOf(source, match.index ?? 0) });
    }
    return hits;
}

/** assets/*.js */
export function findSdkUsageInJs(source: string): SdkUsageHit[] {
    const hits = [...cartStorageHits(source), ...moneyHits(source)];
    for (const match of source.matchAll(/['"`]\/checkout(?:[?#/'"`])/g)) {
        hits.push({ code: 'checkout_without_sdk', severity: 'warning', line: lineOf(source, match.index ?? 0) });
    }
    return hits.sort((a, b) => a.line - b.line);
}

/** .liquid: links and inline <script> */
export function findSdkUsageInLiquid(source: string): SdkUsageHit[] {
    const hits = [...cartStorageHits(source), ...moneyHits(source)];
    for (const match of source.matchAll(/\bhref\s*=\s*["']([^"']*)["']/g)) {
        const value = match[1];
        const literal = /^\s*\/checkout(?:[?#]|$)/.test(value) || /\{\{-?\s*['"]\/checkout(?:[?#][^'"]*)?['"]/.test(value);
        if (literal && !/purpose=/.test(value)) hits.push({ code: 'checkout_link_purpose', severity: 'error', line: lineOf(source, match.index ?? 0) });
    }
    for (const match of source.matchAll(/['"]\/checkout(?:[?#][^'"]*)?['"]\s*\|\s*locale_url\b/g)) {
        hits.push({ code: 'checkout_locale_url', severity: 'error', line: lineOf(source, match.index ?? 0) });
    }
    return hits.sort((a, b) => a.line - b.line);
}
