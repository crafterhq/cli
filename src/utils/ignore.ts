import * as path from 'path';
import * as fs from 'fs-extra';
import { minimatch } from 'minimatch';

/**
 * Single shared ignore list and allowlist for theme files.
 * ZIP sync (dev, push), packaging (pack) and the watcher (dev watch) use the same rules.
 *
 * Matches the server rules (backend: src/modules/website/v2/theme/theme-file-path.ts):
 * allowed extensions, the 10 MB per-file limit and file path validation.
 */

/** Folders ignored at every level (all dot folders are ignored too) */
export const IGNORED_DIRECTORIES = ['node_modules', 'dist'];

/** File names ignored at every level (all dotfiles are ignored too) */
export const IGNORED_FILE_NAMES = ['desktop.ini', 'Thumbs.db'];

/** Ignored extensions */
export const IGNORED_EXTENSIONS = ['.zip'];

/** Local-only files: not sent to store themes (regular files in the development theme) */
export const LOCAL_ONLY_FILES = ['crafter-manifest.json'];

/** Project files (at the root) that are never sent or packaged */
export const NEVER_PACKAGED_FILES = ['crafter.theme.toml'];

/** The single ignore list file (a dotfile, so it is never sent itself) */
export const IGNORE_FILE = '.crafterignore';

/** Top-level folders reserved by the server (#320) */
export const RESERVED_TOP_FOLDERS = ['dev', 'versions'];

/** Theme file extensions accepted by the server */
export const ALLOWED_THEME_EXTENSIONS = {
    assets: ['.css', '.js', '.png', '.jpg', '.jpeg', '.svg', '.woff', '.woff2', '.ttf', '.eot', '.otf', '.webp', '.gif', '.ico'],
    core: ['.liquid', '.json', '.html'],
};

/** Per-file size limit accepted by the server (10 MB) */
export const MAX_THEME_FILE_BYTES = 10 * 1024 * 1024;

const MAX_THEME_FILE_KEY_LENGTH = 512;

/** Converts an absolute file path to a relative, "/"-separated key within the theme */
export function toThemeKey(projectDir: string, filePath: string): string {
    return path.relative(projectDir, filePath).split(path.sep).join('/');
}

/**
 * Whether a relative path (file or folder) should be ignored entirely.
 * Hidden files/folders (.env, .git, .crafter, .DS_Store ...), node_modules, dist, .zip etc.
 */
export function isIgnoredPath(relPath: string): boolean {
    const normalized = relPath.replace(/\\/g, '/');
    if (!normalized || normalized === '.') return false;
    if (NEVER_PACKAGED_FILES.includes(normalized)) return true;
    const parts = normalized.split('/').filter((p) => p.length > 0);
    for (const part of parts) {
        if (part === '..') continue;
        if (part.startsWith('.')) return true;
        if (IGNORED_DIRECTORIES.includes(part)) return true;
        if (IGNORED_FILE_NAMES.includes(part)) return true;
    }
    const ext = path.extname(normalized).toLowerCase();
    return IGNORED_EXTENSIONS.includes(ext);
}

/**
 * Marketplace listing (#550): `listing/<locale>.md`, `listing/screenshots/*.png|jpg|webp` and the root `CHANGELOG.md`.
 * The server accepts these Markdown files (and only these); `crafter pack` always puts them in the package, even
 * when .crafterignore keeps them out of store pushes.
 */
export const LISTING_MARKDOWN_PATTERN = /^listing\/[a-z]{2}(?:-[A-Za-z]{2,4})?\.md$/;
export const LISTING_SCREENSHOT_PATTERN = /^listing\/screenshots\/[^/]+\.(png|jpe?g|webp)$/i;
export const CHANGELOG_FILE = 'CHANGELOG.md';

export function isListingMarkdownFile(relPath: string): boolean {
    return relPath === CHANGELOG_FILE || LISTING_MARKDOWN_PATTERN.test(relPath);
}

/** Part of the marketplace store page: listing Markdown, screenshots or CHANGELOG.md */
export function isListingPackageFile(relPath: string): boolean {
    return isListingMarkdownFile(relPath) || LISTING_SCREENSHOT_PATTERN.test(relPath);
}

export function isAllowedThemeExtension(relPath: string): boolean {
    if (isListingMarkdownFile(relPath)) return true;
    const ext = path.extname(relPath).toLowerCase();
    return ALLOWED_THEME_EXTENSIONS.assets.includes(ext) || ALLOWED_THEME_EXTENSIONS.core.includes(ext);
}

export type SkipReason = 'extension' | 'size' | 'path';

export interface SkippedFile {
    key: string;
    reason: SkipReason;
}

/**
 * Whether a file can be sent to the server; returns the reason if not.
 * (Ignored and local-only files are filtered out before this check.)
 */
export function getUploadSkipReason(key: string, sizeBytes?: number): SkipReason | null {
    // eslint-disable-next-line no-control-regex
    if (key.length > MAX_THEME_FILE_KEY_LENGTH || /[\u0000-\u001f\u007f%\\]/.test(key)) return 'path';
    if (RESERVED_TOP_FOLDERS.includes(key.split('/')[0]) && key.includes('/')) return 'path';
    if (!isAllowedThemeExtension(key)) return 'extension';
    if (sizeBytes !== undefined && sizeBytes > MAX_THEME_FILE_BYTES) return 'size';
    return null;
}

export function describeSkipReason(reason: SkipReason): string {
    switch (reason) {
        case 'extension':
            return 'sunucu bu dosya türünü kabul etmiyor / file type not allowed by the server';
        case 'size':
            return 'dosya 10 MB sınırını aşıyor / file exceeds the 10 MB limit';
        case 'path':
            return 'dosya yolu geçersiz karakter içeriyor veya çok uzun / invalid or too long file path';
    }
}

export interface CollectOptions {
    /** For pack and the development theme: whether to include crafter-manifest.json */
    includeLocalOnly?: boolean;
    /** .crafterignore (and the environment's ignore list) */
    ignore?: IgnoreMatcher;
    /**
     * Marketplace package (#550): listing/ files and CHANGELOG.md are always included, even when .crafterignore lists
     * them; other files under listing/ (e.g. a README placeholder) are left out silently.
     */
    includeListing?: boolean;
}

export interface CollectResult {
    /** Relative keys of the files to send (sorted) */
    files: string[];
    /** Files skipped due to the allowlist or size */
    skipped: SkippedFile[];
}

/**
 * Collects theme files in the project folder using the shared rules.
 * Symlinks are not followed (so files outside the project never get packaged).
 */
export async function collectThemeFiles(projectDir: string, options: CollectOptions = {}): Promise<CollectResult> {
    const files: string[] = [];
    const skipped: SkippedFile[] = [];

    const walk = async (dir: string) => {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
            const abs = path.join(dir, entry.name);
            const key = toThemeKey(projectDir, abs);
            if (isIgnoredPath(key)) continue;
            const listingPath = options.includeListing && (key === 'listing' || key.startsWith('listing/') || key === CHANGELOG_FILE);
            if (listingPath) {
                if (entry.isFile() && !isListingPackageFile(key)) continue;
            } else if (options.ignore?.ignores(key, entry.isDirectory())) continue;
            if (entry.isDirectory()) {
                await walk(abs);
                continue;
            }
            if (!entry.isFile()) continue;
            if (LOCAL_ONLY_FILES.includes(key) && !options.includeLocalOnly) continue;

            const stat = await fs.stat(abs);
            const reason = getUploadSkipReason(key, stat.size);
            if (reason) {
                skipped.push({ key, reason });
                continue;
            }
            files.push(key);
        }
    };

    await walk(projectDir);
    files.sort();
    skipped.sort((a, b) => a.key.localeCompare(b.key));
    return { files, skipped };
}

/** Short warning lines for skipped files (summarised if there are many) */
export function formatSkippedFiles(skipped: SkippedFile[], limit = 10): string[] {
    const lines = skipped.slice(0, limit).map((s) => `  - ${s.key}: ${describeSkipReason(s.reason)}`);
    if (skipped.length > limit) {
        lines.push(`  ... ve ${skipped.length - limit} dosya daha / and ${skipped.length - limit} more`);
    }
    return lines;
}

// ─── .crafterignore and --only / --ignore filters ──────────────────────────

interface IgnoreRule {
    pattern: string;
    negate: boolean;
    dirOnly: boolean;
}

/**
 * A simple subset of .gitignore: `#` comment, `!` negation, trailing `/` folders only, a pattern containing `/` is
 * root-relative, otherwise it matches at any level. If a folder matches, everything under it is ignored. The last matching rule wins.
 */
export class IgnoreMatcher {
    private readonly rules: IgnoreRule[];

    constructor(patterns: string[] = []) {
        this.rules = patterns.map(parseIgnoreLine).filter((r): r is IgnoreRule => r !== null);
    }

    get size(): number {
        return this.rules.length;
    }

    /** Whether the file (or folder, if isDir) is ignored */
    ignores(key: string, isDir = false): boolean {
        const parts = key.split('/').filter(Boolean);
        // If a parent folder is ignored, everything under it is ignored
        for (let i = 1; i < parts.length; i++) {
            if (this.decide(parts.slice(0, i).join('/'), true)) return true;
        }
        return this.decide(parts.join('/'), isDir);
    }

    private decide(key: string, isDir: boolean): boolean {
        let ignored = false;
        for (const rule of this.rules) {
            if (rule.dirOnly && !isDir) continue;
            if (minimatch(key, rule.pattern, { dot: true })) ignored = !rule.negate;
        }
        return ignored;
    }
}

function parseIgnoreLine(line: string): IgnoreRule | null {
    let p = line.replace(/\r$/, '');
    if (!p.trim() || p.trimStart().startsWith('#')) return null;
    p = p.trim();
    let negate = false;
    if (p.startsWith('!')) {
        negate = true;
        p = p.slice(1);
    }
    let dirOnly = false;
    if (p.endsWith('/')) {
        dirOnly = true;
        p = p.replace(/\/+$/, '');
    }
    if (!p) return null;
    const anchored = p.startsWith('/') || p.includes('/');
    p = p.replace(/^\/+/, '');
    return { pattern: anchored ? p : `**/${p}`, negate, dirOnly };
}

export function readIgnoreFile(projectDir: string): string[] {
    const file = path.join(projectDir, IGNORE_FILE);
    try {
        return fs.readFileSync(file, 'utf8').split('\n');
    } catch {
        return [];
    }
}

/** .crafterignore + the environment's ignore list + --ignore flags in one matcher */
export function buildIgnoreMatcher(projectDir: string, extra: string[] = []): IgnoreMatcher {
    return new IgnoreMatcher([...readIgnoreFile(projectDir), ...extra]);
}

/** --only / --ignore pattern: a glob, or a folder (trailing / optional) */
export function matchesPattern(key: string, pattern: string): boolean {
    const p = pattern.trim().replace(/^\.\//, '').replace(/^\/+/, '');
    if (!p) return false;
    if (minimatch(key, p, { dot: true })) return true;
    const dir = p.replace(/\/+$/, '');
    return minimatch(key, `${dir}/**`, { dot: true });
}

export interface PathFilterOptions {
    only?: string[];
    ignore?: IgnoreMatcher;
}

/**
 * Client-side filter: the file matches one of the --only patterns (if given) and is not ignored.
 * Server files to delete on push, files to download on pull and the watcher all go through this filter.
 */
export function createPathFilter(opts: PathFilterOptions): (key: string) => boolean {
    const only = (opts.only ?? []).filter((p) => p.trim());
    return (key: string) => {
        if (isIgnoredPath(key)) return false;
        if (opts.ignore?.ignores(key)) return false;
        if (only.length > 0 && !only.some((p) => matchesPattern(key, p))) return false;
        return true;
    };
}
