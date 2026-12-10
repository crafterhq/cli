import { createHash } from 'crypto';
import * as fs from 'fs-extra';
import * as path from 'path';
import { CrafterApi } from '../api/client';
import { IgnoreMatcher } from '../utils/ignore';
import { MANIFEST_FILE } from '../utils/manifest';
import { isSafeRelativeKey } from '../theme/local';
import { themeFileAbsPath } from '../theme/sync';
import { isMarketplacePackageFile, marketplaceUploadApi } from './upload';

export interface MarketplacePullResult {
    downloaded: string[];
    unchanged: string[];
    /** Left alone on purpose (the local manifest, size or content mismatch) */
    skipped: string[];
    unsafe: string[];
}

/** S3 ETags of single-part uploads are the MD5 of the content; a different shape (multipart) just means "download" */
function md5Hex(buf: Buffer): string {
    return createHash('md5').update(buf).digest('hex');
}

/** Runs `fn` over `items` with at most `limit` in flight */
export async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
    let next = 0;
    const worker = async () => {
        while (next < items.length) await fn(items[next++]);
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * Pulls the marketplace theme's working copy (dev/) into the folder: lists the names, skips files whose local MD5
 * equals the server ETag, downloads the rest (5 at a time). Same ignore rules as the upload; the local
 * crafter-manifest.json is never overwritten unless `overwriteManifest` is set.
 */
export async function pullMarketplaceTheme(
    api: CrafterApi,
    themeId: string,
    projectDir: string,
    opts: { ignore: IgnoreMatcher; only?: (key: string) => boolean; overwriteManifest?: boolean; concurrency?: number; onProgress?: (done: number, total: number) => void },
): Promise<MarketplacePullResult> {
    const names = await marketplaceUploadApi.listFiles(api, themeId);
    const result: MarketplacePullResult = { downloaded: [], unchanged: [], skipped: [], unsafe: [] };
    const wanted: string[] = [];
    for (const key of names) {
        if (!isSafeRelativeKey(key)) result.unsafe.push(key);
        else if (isMarketplacePackageFile(key, opts.ignore) && (!opts.only || opts.only(key))) wanted.push(key);
    }
    let done = 0;
    await mapLimit(wanted, opts.concurrency ?? 5, async (key) => {
        const abs = themeFileAbsPath(projectDir, key);
        const exists = await fs.pathExists(abs);
        if (key === MANIFEST_FILE && exists && !opts.overwriteManifest) {
            result.skipped.push(key);
        } else {
            const remote = await marketplaceUploadApi.readFile(api, themeId, key);
            const local = exists ? await fs.readFile(abs) : null;
            if (remote.content.length !== remote.size) result.skipped.push(key);
            else if (local && (remote.etag ? md5Hex(local) === remote.etag : local.equals(remote.content))) result.unchanged.push(key);
            else {
                await fs.ensureDir(path.dirname(abs));
                await fs.writeFile(abs, remote.content);
                result.downloaded.push(key);
            }
        }
        opts.onProgress?.(++done, wanted.length);
    });
    for (const list of Object.values(result)) list.sort();
    return result;
}
