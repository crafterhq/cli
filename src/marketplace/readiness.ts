import * as path from 'path';
import * as fs from 'fs-extra';
import { m } from '../lib/i18n';
import { CHANGELOG_FILE, LISTING_SCREENSHOT_PATTERN } from '../utils/ignore';
import { MANIFEST_FILE, readLocalManifest } from '../utils/manifest';

/**
 * Marketplace readiness: what the store page and the review need before a version is submitted (#550, #1003).
 * Used by `theme check` (warnings, errors with --marketplace) and by `publish` (the first two are hard requirements).
 */

export type ReadinessCode = 'changelog_missing' | 'changelog_version_missing' | 'listing_en_missing' | 'screenshots_missing' | 'marketplace_theme_id_missing';

export interface ReadinessIssue {
    code: ReadinessCode;
    file: string;
    message: string;
}

/** Without these the server (or the reviewer) rejects the submission, so `publish` stops before uploading */
export const PUBLISH_BLOCKING: ReadinessCode[] = ['changelog_missing', 'listing_en_missing'];

export const LISTING_EN_FILE = 'listing/en.md';
export const SCREENSHOTS_DIR = 'listing/screenshots';

export async function marketplaceReadiness(projectDir: string): Promise<ReadinessIssue[]> {
    const issues: ReadinessIssue[] = [];
    const manifest = await readLocalManifest(projectDir);
    const data = manifest.status === 'ok' ? manifest.manifest : {};

    const id = data.marketplaceThemeId ?? data.themeId ?? data.id;
    if (typeof id !== 'string' || !id.trim()) {
        issues.push({
            code: 'marketplace_theme_id_missing',
            file: MANIFEST_FILE,
            message: m('"marketplaceThemeId" tanımlı değil; marketplace\'e yüklemek için gerekli (ya da --theme <id> verin).', '"marketplaceThemeId" is not set; needed to upload to the marketplace (or pass --theme <id>).'),
        });
    }

    const changelogPath = path.join(projectDir, CHANGELOG_FILE);
    if (!(await fs.pathExists(changelogPath))) {
        issues.push({ code: 'changelog_missing', file: CHANGELOG_FILE, message: m('CHANGELOG.md yok; her sürüm için bir değişiklik kaydı gerekir.', 'CHANGELOG.md is missing; every version needs a changelog entry.') });
    } else {
        const version = data.themeVersion ?? data.version;
        if (typeof version === 'string' && version.trim()) {
            const text = await fs.readFile(changelogPath, 'utf8');
            if (!text.includes(version.trim())) {
                issues.push({
                    code: 'changelog_version_missing',
                    file: CHANGELOG_FILE,
                    message: m(`CHANGELOG.md, manifestteki ${version.trim()} sürümünü anmıyor.`, `CHANGELOG.md does not mention the manifest version ${version.trim()}.`),
                });
            }
        }
    }

    if (!(await fs.pathExists(path.join(projectDir, LISTING_EN_FILE)))) {
        issues.push({ code: 'listing_en_missing', file: LISTING_EN_FILE, message: m('listing/en.md yok; mağaza sayfası için İngilizce metin zorunlu.', 'listing/en.md is missing; the English store page text is required.') });
    }

    let screenshots = 0;
    try {
        for (const name of await fs.readdir(path.join(projectDir, SCREENSHOTS_DIR))) {
            if (LISTING_SCREENSHOT_PATTERN.test(`${SCREENSHOTS_DIR}/${name}`)) screenshots++;
        }
    } catch {
        // folder missing: counted as zero
    }
    if (screenshots === 0) {
        issues.push({ code: 'screenshots_missing', file: SCREENSHOTS_DIR, message: m('listing/screenshots/ boş; en az 1 (en fazla 8) png/jpg/webp ekran görüntüsü ekleyin.', 'listing/screenshots/ is empty; add at least 1 (at most 8) png/jpg/webp screenshot.') });
    }
    return issues;
}

/** Findings in the shape of `theme check` offenses: warnings, or errors when the developer asked for `--marketplace` */
export async function readinessOffenses(projectDir: string, asErrors: boolean): Promise<{ severity: 'error' | 'warning'; code: string; file: string; message: string }[]> {
    return (await marketplaceReadiness(projectDir)).map((i) => ({ severity: asErrors ? ('error' as const) : ('warning' as const), code: i.code, file: i.file, message: i.message }));
}

/** Whether crafter-manifest.json names a marketplace theme (the theme is meant for the marketplace) */
export async function hasMarketplaceThemeId(projectDir: string): Promise<boolean> {
    const manifest = await readLocalManifest(projectDir);
    const id = manifest.status === 'ok' ? manifest.manifest.marketplaceThemeId : undefined;
    return typeof id === 'string' && id.trim() !== '';
}
