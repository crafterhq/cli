import { CrafterApi } from '../api/client';
import { loginCommandFor } from '../auth/pkce';
import { ApiError, CliError } from '../lib/errors';
import { m } from '../lib/i18n';
import { buildIgnoreMatcher, CHANGELOG_FILE, collectThemeFiles, IgnoreMatcher, isIgnoredPath, isListingPackageFile, SkippedFile } from '../utils/ignore';
import { buildMultipartFile } from '../utils/multipart';
import { createThemeZipBuffer } from '../utils/zip';

/**
 * Upload of a marketplace theme's working copy (Azure #1003).
 *
 * Backend endpoints (marketplace/themes controller, all write into the theme's unapproved `dev/` copy, author only,
 * scope `marketplace:write`; the copy only becomes a version with POST :id/publish, scope `marketplace:submit`):
 * - POST   /marketplace/themes/:id/sync   multipart field `file` (ZIP of the whole theme, at most 50 MB); replaces dev/
 * - PUT    /marketplace/themes/:id/file   { key, content, encoding?: 'base64' }  one file
 * - DELETE /marketplace/themes/:id/file   { key }                                 one file
 * Error types thrown there (verified in backend errors.ts): theme_not_found, forbidden, theme_zip_invalid, theme_zip_empty,
 * theme_unsupported_format, invalid_request_body, file_size_exceeded (413), theme_security_violation.
 * - GET    /marketplace/themes/:id/files  (marketplace:read) names only; there is no endpoint that returns file content
 * - GET    /marketplace/themes/:id/file?key=  (marketplace:read) { key, encoding: 'base64', content, size, etag? } (pull)
 * - POST   /marketplace/themes/:id/dev-preview (marketplace:read) { url, expiresAt }: 2-hour signed preview of dev/ with
 *   sample data; 503 `theme_preview_unavailable` when the preview host is not configured. Sync also returns `preview`.
 */

/** Server limit of the sync endpoint */
export const MAX_SYNC_ZIP_BYTES = 50 * 1024 * 1024;

export interface MarketplaceBundle {
    zip: Buffer;
    /** Relative keys that went into the ZIP */
    files: string[];
    /** Files left out because of the server allowlist or size limit */
    skipped: SkippedFile[];
}

/**
 * Zips the theme folder for the marketplace: same shared ignore rules as the other commands (dotfiles, node_modules,
 * `.crafterignore`), but the store page (`listing/`, `CHANGELOG.md`) and `crafter-manifest.json` are always included.
 */
export async function buildMarketplaceBundle(projectDir: string, extraIgnore: string[] = []): Promise<MarketplaceBundle> {
    const { files, skipped } = await collectThemeFiles(projectDir, {
        includeLocalOnly: true,
        includeListing: true,
        ignore: buildIgnoreMatcher(projectDir, extraIgnore),
    });
    if (files.length === 0) {
        throw new CliError('no_theme_files', m('Gönderilecek tema dosyası bulunamadı.', 'No theme files to upload.'));
    }
    const zip = await createThemeZipBuffer(projectDir, files);
    if (zip.length > MAX_SYNC_ZIP_BYTES) {
        const mb = (zip.length / 1024 / 1024).toFixed(1);
        throw new CliError('theme_zip_too_large', m(`Tema ZIP'i ${mb} MB; sınır 50 MB. Büyük dosyaları sıkıştırın ya da .crafterignore ile dışarıda bırakın.`, `The theme ZIP is ${mb} MB; the limit is 50 MB. Compress large files or leave them out with .crafterignore.`));
    }
    return { zip, files, skipped };
}

export interface SyncSummary {
    themeId: string;
    /** Files in the ZIP */
    files: number;
    zipBytes: number;
    skipped: SkippedFile[];
    /** As reported by the server, when it reports them */
    uploadedFiles: number | null;
    deletedFiles: number | null;
    message: string | null;
    /** Signed preview of the dev/ copy; null when the server did not return one */
    previewUrl: string | null;
    previewExpiresAt: string | null;
}

export interface PreviewLink {
    url: string;
    expiresAt: string | null;
}

function parsePreview(raw: any): PreviewLink | null {
    const url = raw?.url;
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return null;
    return { url, expiresAt: typeof raw?.expiresAt === 'string' ? raw.expiresAt : null };
}

/** Milliseconds until a preview link should be refreshed: a few minutes before it expires, never sooner than 30 s */
export function previewRefreshDelayMs(expiresAt: string | null, now = Date.now(), beforeMs = 5 * 60_000): number {
    const t = expiresAt ? Date.parse(expiresAt) : NaN;
    if (Number.isNaN(t)) return 60 * 60_000;
    return Math.max(30_000, t - now - beforeMs);
}

function numOrNull(v: unknown): number | null {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Maps server errors of the marketplace write endpoints to clear CLI errors */
export function mapUploadError(e: unknown, themeId: string): never {
    if (e instanceof ApiError) {
        switch (e.type) {
            case 'theme_not_found':
                throw new CliError('theme_not_found', m(`Marketplace teması bulunamadı: ${themeId}`, `Marketplace theme not found: ${themeId}`), { status: e.status });
            // assertCanAccessThemeFiles: a CLI token of a non-author gets `forbidden` (403)
            case 'forbidden':
                throw new CliError(
                    'marketplace_write_forbidden',
                    m(`${themeId} temasına yazma izniniz yok. Yalnızca temanın yazarı yükleyebilir ve token'ın "marketplace:write" kapsamı olmalı: "${loginCommandFor(['marketplace:write'])}".`,
                        `You cannot write to theme ${themeId}. Only the theme's author can upload, and the token needs the "marketplace:write" scope: "${loginCommandFor(['marketplace:write'])}".`),
                    { status: e.status },
                );
            case 'theme_file_read_error':
                throw new CliError(e.type, m('Dosya sunucuda bulunamadı ya da okunamadı.', 'The file was not found on the server or could not be read.'), { status: e.status });
            case 'theme_preview_unavailable':
                throw new CliError(e.type, m('Önizleme sunucusu henüz yapılandırılmamış (503); daha sonra yeniden deneyin.', 'The preview host is not configured on the server (503); try again later.'), { status: e.status });
            case 'theme_zip_empty':
                throw new CliError(e.type, m('ZIP içinde tema dosyası yok.', 'The ZIP contains no theme files.'), { status: e.status });
            case 'theme_unsupported_format':
                throw new CliError(e.type, m('Sunucu bu dosya türünü kabul etmiyor.', 'The server does not accept this file type.'), { status: e.status });
            case 'invalid_request_body':
                throw new CliError(e.type, m('Sunucu dosya yolunu reddetti (tema klasörü dışına çıkamaz).', 'The server rejected the file path (it must stay inside the theme folder).'), { status: e.status });
            case 'file_size_exceeded':
                throw new CliError(e.type, m('Dosya 10 MB sınırını aşıyor.', 'The file exceeds the 10 MB limit.'), { status: e.status });
            case 'theme_zip_invalid':
                throw new CliError(e.type, m('Sunucu ZIP dosyasını kabul etmedi.', 'The server did not accept the ZIP file.'), { status: e.status });
            case 'theme_security_violation':
                throw new CliError(e.type, m('Yükleme engellendi: dosyalar başka bir yazarın ücretli temasıyla eşleşiyor.', "The upload was blocked: its files match another author's paid theme."), { status: e.status });
            default:
                if (e.status === 413) throw new CliError('payload_too_large', m('Yükleme sunucu sınırını aşıyor (ZIP en fazla 50 MB, tek dosya en fazla 10 MB).', 'The upload exceeds the server limit (ZIP at most 50 MB, one file at most 10 MB).'), { status: 413 });
        }
    }
    throw e;
}

export const marketplaceUploadApi = {
    /** POST :id/sync with the ZIP; the server replaces the theme's dev/ copy with its content */
    async syncZip(api: CrafterApi, themeId: string, zip: Buffer): Promise<Omit<SyncSummary, 'files' | 'zipBytes' | 'skipped' | 'themeId'>> {
        try {
            const res = await api.postMultipart<any>(`/marketplace/themes/${encodeURIComponent(themeId)}/sync`, buildMultipartFile('file', 'theme.zip', 'application/zip', zip));
            const preview = parsePreview(res?.preview);
            return {
                uploadedFiles: numOrNull(res?.uploadedFiles),
                deletedFiles: numOrNull(res?.deletedFiles),
                message: typeof res?.message === 'string' ? res.message : null,
                previewUrl: preview?.url ?? null,
                previewExpiresAt: preview?.expiresAt ?? null,
            };
        } catch (e) {
            return mapUploadError(e, themeId);
        }
    },

    /** GET :id/files: names of the working copy's files, relative to dev/ */
    async listFiles(api: CrafterApi, themeId: string): Promise<string[]> {
        try {
            const res = await api.get<any>(`/marketplace/themes/${encodeURIComponent(themeId)}/files`);
            return Array.isArray(res?.files) ? res.files.filter((f: unknown): f is string => typeof f === 'string') : [];
        } catch (e) {
            return mapUploadError(e, themeId);
        }
    },

    /** GET :id/file?key=: one file of the working copy */
    async readFile(api: CrafterApi, themeId: string, key: string): Promise<{ key: string; content: Buffer; size: number; etag: string | null }> {
        try {
            const res = await api.get<any>(`/marketplace/themes/${encodeURIComponent(themeId)}/file`, { key });
            if (typeof res?.content !== 'string') throw new CliError('theme_file_read_error', m(`Dosya okunamadı: ${key}`, `Could not read ${key}`));
            const content = Buffer.from(res.content, 'base64');
            return { key, content, size: typeof res.size === 'number' ? res.size : content.length, etag: typeof res.etag === 'string' ? res.etag.replace(/"/g, '') : null };
        } catch (e) {
            return mapUploadError(e, themeId);
        }
    },

    /** POST :id/dev-preview: a fresh signed preview link of the working copy */
    async devPreview(api: CrafterApi, themeId: string, dataset?: string): Promise<PreviewLink> {
        try {
            const link = parsePreview(await api.post<any>(`/marketplace/themes/${encodeURIComponent(themeId)}/dev-preview`, dataset ? { dataset } : {}));
            if (!link) throw new CliError('theme_preview_unavailable', m('Sunucu önizleme bağlantısı vermedi.', 'The server returned no preview link.'));
            return link;
        } catch (e) {
            return mapUploadError(e, themeId);
        }
    },

    /** PUT :id/file: one file, base64 so binary assets survive */
    async putFile(api: CrafterApi, themeId: string, key: string, content: Buffer): Promise<void> {
        try {
            await api.put(`/marketplace/themes/${encodeURIComponent(themeId)}/file`, { key, content: content.toString('base64'), encoding: 'base64' });
        } catch (e) {
            mapUploadError(e, themeId);
        }
    },

    /** DELETE :id/file */
    async deleteFile(api: CrafterApi, themeId: string, key: string): Promise<void> {
        try {
            await api.request('DELETE', `/marketplace/themes/${encodeURIComponent(themeId)}/file`, { key });
        } catch (e) {
            mapUploadError(e, themeId);
        }
    },
};

/** Zips the folder and uploads it: the one routine behind `theme push --marketplace`, `theme dev --marketplace` and `publish` */
export async function syncMarketplaceTheme(
    api: CrafterApi,
    themeId: string,
    projectDir: string,
    opts: { ignore?: string[]; onStatus?: (text: string) => void } = {},
): Promise<SyncSummary> {
    opts.onStatus?.(m('Tema paketleniyor...', 'Packing the theme...'));
    const bundle = await buildMarketplaceBundle(projectDir, opts.ignore);
    opts.onStatus?.(m(`Yükleniyor (${bundle.files.length} dosya, ${Math.max(1, Math.round(bundle.zip.length / 1024))} KB)...`, `Uploading (${bundle.files.length} files, ${Math.max(1, Math.round(bundle.zip.length / 1024))} KB)...`));
    const res = await marketplaceUploadApi.syncZip(api, themeId, bundle.zip);
    return { themeId, files: bundle.files.length, zipBytes: bundle.zip.length, skipped: bundle.skipped, ...res };
}

/**
 * Whether a file belongs in the marketplace package: the same decision `buildMarketplaceBundle` makes while walking
 * the folder (used by the watcher). The store page files are always in; other files under listing/ never are.
 */
export function isMarketplacePackageFile(key: string, ignore: IgnoreMatcher): boolean {
    if (isIgnoredPath(key)) return false;
    if (key === 'listing' || key.startsWith('listing/') || key === CHANGELOG_FILE) return isListingPackageFile(key);
    return !ignore.ignores(key);
}
