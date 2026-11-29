import * as path from 'path';
import * as fs from 'fs-extra';
import { CrafterApi } from '../api/client';
import { CliError } from '../lib/errors';
import { LISTING_SCREENSHOT_PATTERN } from '../utils/ignore';

/**
 * Marketplace store page preview (#550). The listing lives in the theme as `listing/<locale>.md` (en required),
 * `listing/screenshots/` (1-8 png / jpg / webp, the first one is the cover) and `CHANGELOG.md`.
 *
 * Preview uses the shared listing renderer of the backend (B4, #572):
 *   POST /developer/apps/listing/preview  { markdown }  →  { html, frontMatter, errors[] }
 * Relative screenshot references (`![Home](screenshots/1.png)`) only resolve to the CDN after submission, so they
 * are replaced with a text marker before the request and checked against the local files instead.
 */

export const LISTING_PREVIEW_PATH = '/developer/apps/listing/preview';
/** Same limit as the server (bytes, UTF-8) */
export const LISTING_MAX_BYTES = 50 * 1024;
/** Owner rule (#550, PR #925) */
export const LISTING_TAGLINE_MAX = 90;

const RELATIVE_IMAGE = /!\[([^\]\n]*)\]\(\s*(?:\.\/)?(screenshots\/[^\s)]+)(?:\s+"[^"\n]*")?\s*\)/g;

export interface ListingProblem {
    path: string;
    message: string;
}

export interface ListingPreview {
    locale: string;
    file: string;
    html: string;
    frontMatter: { tagline: string | null; games: string[]; categories: string[]; features: string[] };
    errors: ListingProblem[];
    /** Local checks: screenshot references, tagline length, screenshot count */
    warnings: ListingProblem[];
    screenshots: string[];
}

export function listingFile(projectDir: string, locale: string): string {
    return path.join(projectDir, 'listing', `${locale}.md`);
}

/** Screenshot files in listing/screenshots/, in the order the store shows them (natural name order) */
export async function localScreenshots(projectDir: string): Promise<string[]> {
    const dir = path.join(projectDir, 'listing', 'screenshots');
    if (!(await fs.pathExists(dir))) return [];
    const names = (await fs.readdir(dir)).filter((n) => LISTING_SCREENSHOT_PATTERN.test(`listing/screenshots/${n}`));
    return names.sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' })).map((n) => `listing/screenshots/${n}`);
}

/** Replaces relative screenshot images with a marker; returns the referenced paths that do not exist locally */
export function replaceScreenshotRefs(markdown: string, available: readonly string[]): { markdown: string; missing: string[] } {
    const missing: string[] = [];
    const out = markdown.replace(RELATIVE_IMAGE, (_whole, alt: string, rel: string) => {
        const file = `listing/${rel}`;
        if (!available.includes(file)) missing.push(rel);
        return `*[screenshot: ${alt || rel}]*`;
    });
    return { markdown: out, missing };
}

export async function previewListing(api: CrafterApi, projectDir: string, locale: string): Promise<ListingPreview> {
    const file = listingFile(projectDir, locale);
    const rel = `listing/${locale}.md`;
    if (!(await fs.pathExists(file))) {
        throw new CliError(
            'listing_missing',
            locale === 'en'
                ? `${rel} not found. Every marketplace theme needs an English store page in ${rel}.`
                : `${rel} not found. Other languages are optional; the store shows the English page instead.`,
        );
    }
    const source = await fs.readFile(file, 'utf8');
    if (Buffer.byteLength(source, 'utf8') > LISTING_MAX_BYTES) {
        throw new CliError('listing_too_large', `${rel} is larger than 50 KB.`);
    }
    const screenshots = await localScreenshots(projectDir);
    const { markdown, missing } = replaceScreenshotRefs(source, screenshots);
    const data = await api.post<any>(LISTING_PREVIEW_PATH, { markdown });

    const warnings: ListingProblem[] = missing.map((m) => ({ path: rel, message: `image ${m} is not in listing/screenshots/` }));
    const frontMatter = {
        tagline: typeof data?.frontMatter?.tagline === 'string' ? data.frontMatter.tagline : null,
        games: Array.isArray(data?.frontMatter?.games) ? data.frontMatter.games : [],
        categories: Array.isArray(data?.frontMatter?.categories) ? data.frontMatter.categories : [],
        features: Array.isArray(data?.frontMatter?.features) ? data.frontMatter.features : [],
    };
    if (frontMatter.tagline && [...frontMatter.tagline].length > LISTING_TAGLINE_MAX)
        warnings.push({ path: `${rel}.frontMatter.tagline`, message: `tagline must be at most ${LISTING_TAGLINE_MAX} characters` });
    if (locale === 'en' && !frontMatter.tagline) warnings.push({ path: `${rel}.frontMatter.tagline`, message: 'tagline is required in listing/en.md' });
    if (screenshots.length < 1 || screenshots.length > 8)
        warnings.push({ path: 'listing/screenshots/', message: `1-8 screenshots are required (found ${screenshots.length})` });
    if (!(await fs.pathExists(path.join(projectDir, 'CHANGELOG.md')))) warnings.push({ path: 'CHANGELOG.md', message: 'CHANGELOG.md is missing' });

    return {
        locale,
        file: rel,
        html: typeof data?.html === 'string' ? data.html : '',
        frontMatter,
        errors: Array.isArray(data?.errors) ? data.errors.map((e: any) => ({ path: String(e?.path ?? rel), message: String(e?.message ?? '') })) : [],
        warnings,
        screenshots,
    };
}

/** Standalone HTML page for --out (the HTML is already sanitized by the server) */
export function previewPage(preview: ListingPreview): string {
    const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
    const fm = preview.frontMatter;
    return [
        '<!doctype html>',
        `<html lang="${esc(preview.locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`,
        `<title>Listing preview (${esc(preview.locale)})</title>`,
        '<style>body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#1d1d1f}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:.3rem .6rem}.meta{color:#555;border-bottom:1px solid #eee;margin-bottom:1.5rem;padding-bottom:1rem}</style>',
        '</head><body>',
        '<div class="meta">',
        `<p><strong>${esc(fm.tagline ?? '(no tagline)')}</strong></p>`,
        `<p>Games: ${esc(fm.games.join(', ') || '-')} · Categories: ${esc(fm.categories.join(', ') || '-')}</p>`,
        fm.features.length ? `<ul>${fm.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : '',
        '</div>',
        preview.html,
        '</body></html>',
    ].join('\n');
}
