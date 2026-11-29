import { createHash } from 'crypto';
import * as fs from 'fs-extra';
import * as path from 'path';
import { CrafterApi } from '../api/client';
import { DeleteResult, themeApi } from './api';

/** Contract 3.4 limits */
export const LIMITS = {
    writeFiles: 100,
    batchBytes: 25 * 1024 * 1024,
    deletePaths: 500,
    readPaths: 100,
    diffEntries: 5000,
} as const;

export interface LocalFile {
    path: string;
    sha256: string;
    size: number;
}

export function sha256Hex(buf: Buffer): string {
    return createHash('sha256').update(buf).digest('hex');
}

export function themeFileAbsPath(projectDir: string, key: string): string {
    return path.join(projectDir, ...key.split('/'));
}

export async function hashLocalFiles(projectDir: string, keys: string[]): Promise<Map<string, LocalFile>> {
    const out = new Map<string, LocalFile>();
    for (const key of keys) {
        const buf = await fs.readFile(themeFileAbsPath(projectDir, key));
        out.set(key, { path: key, sha256: sha256Hex(buf), size: buf.length });
    }
    return out;
}

/** Splits uploads into chunks within the contract limits (at most 100 files, 25 MB total) */
export function chunkBySize<T extends { size: number }>(items: T[], maxCount: number, maxBytes: number): T[][] {
    const chunks: T[][] = [];
    let current: T[] = [];
    let bytes = 0;
    for (const item of items) {
        if (current.length > 0 && (current.length >= maxCount || bytes + item.size > maxBytes)) {
            chunks.push(current);
            current = [];
            bytes = 0;
        }
        current.push(item);
        bytes += item.size;
    }
    if (current.length > 0) chunks.push(current);
    return chunks;
}

export function chunk<T>(items: T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}

export interface PushPlanInput {
    local: Map<string, LocalFile>;
    diff: { upload: string[]; delete: string[] };
    /** --only / --ignore / .crafterignore filter (see createPathFilter) */
    filter: (key: string) => boolean;
    noDelete?: boolean;
    /** Files that must not be uploaded (e.g. invalid JSON) */
    skipUpload?: Set<string>;
}

export interface PushPlan {
    upload: LocalFile[];
    delete: string[];
}

/**
 * Upload/delete plan from the hash diff. Filtering happens on the client: the server's `delete` list is narrowed
 * to paths that pass the filter (ignored files and files outside --only are never deleted).
 */
export function planPush(input: PushPlanInput): PushPlan {
    const upload = input.diff.upload
        .filter((p) => input.local.has(p) && input.filter(p) && !input.skipUpload?.has(p))
        .map((p) => input.local.get(p)!);
    const del = input.noDelete ? [] : input.diff.delete.filter((p) => !input.local.has(p) && input.filter(p));
    return { upload, delete: del };
}

export interface RemoteEntry {
    path: string;
    sha256: string;
    size: number;
}

export interface PullPlan {
    download: RemoteEntry[];
    deleteLocal: string[];
}

/** Download plan from the remote list and local hashes; local deletes only when requested */
export function planPull(remote: RemoteEntry[], local: Map<string, LocalFile>, filter: (key: string) => boolean, deleteLocal = false): PullPlan {
    const remoteSet = new Set(remote.map((f) => f.path));
    return {
        download: remote.filter((f) => filter(f.path) && local.get(f.path)?.sha256 !== f.sha256),
        deleteLocal: deleteLocal ? [...local.keys()].filter((k) => !remoteSet.has(k) && filter(k)) : [],
    };
}

export interface UploadProgress {
    (done: number, total: number): void;
}

/** Uploads files in chunks; returns the last rev */
export async function uploadFiles(
    api: CrafterApi,
    target: { websiteId: string; themeId: string; allowLive?: boolean },
    projectDir: string,
    files: LocalFile[],
    onProgress?: UploadProgress,
): Promise<number | undefined> {
    let rev: number | undefined;
    let done = 0;
    for (const part of chunkBySize(files, LIMITS.writeFiles, LIMITS.batchBytes)) {
        const payload = [];
        for (const f of part) {
            const buf = await fs.readFile(themeFileAbsPath(projectDir, f.path));
            payload.push({ path: f.path, content: buf.toString('base64'), sha256: sha256Hex(buf) });
        }
        const res = await themeApi.write(api, target.websiteId, target.themeId, payload, target.allowLive ?? false);
        rev = Math.max(rev ?? 0, res.rev);
        done += part.length;
        onProgress?.(done, files.length);
    }
    return rev;
}

export async function deleteRemoteFiles(
    api: CrafterApi,
    target: { websiteId: string; themeId: string; allowLive?: boolean },
    paths: string[],
): Promise<{ rev?: number; result: Omit<DeleteResult, 'rev'> }> {
    let rev: number | undefined;
    const result = { deleted: [] as string[], reverted: [] as string[], notFound: [] as string[] };
    for (const part of chunk(paths, LIMITS.deletePaths)) {
        const res = await themeApi.deleteFiles(api, target.websiteId, target.themeId, part, target.allowLive ?? false);
        rev = Math.max(rev ?? 0, res.rev);
        result.deleted.push(...(res.deleted ?? []));
        result.reverted.push(...(res.reverted ?? []));
        result.notFound.push(...(res.notFound ?? []));
    }
    return { rev, result };
}

/** Finds invalid JSON files (not uploaded, shown in the terminal) */
export async function findInvalidJson(projectDir: string, keys: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const key of keys) {
        if (!key.endsWith('.json')) continue;
        try {
            const text = await fs.readFile(themeFileAbsPath(projectDir, key), 'utf8');
            const err = jsonError(text);
            if (err) out.set(key, err);
        } catch {
            // file was deleted in the meantime
        }
    }
    return out;
}

/** null if the JSON is valid, otherwise an error message with line/column */
export function jsonError(text: string): string | null {
    try {
        JSON.parse(text.replace(/^﻿/, ''));
        return null;
    } catch (e: any) {
        const msg = String(e?.message ?? e);
        const pos = /position (\d+)/.exec(msg);
        if (pos) {
            const index = Number(pos[1]);
            const before = text.slice(0, index).split('\n');
            const line = before.length;
            const column = before[before.length - 1].length + 1;
            if (!/line \d+/.test(msg)) return `${msg} (line ${line}, column ${column})`;
        }
        return msg;
    }
}
