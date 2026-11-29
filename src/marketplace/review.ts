import * as path from 'path';
import * as fs from 'fs-extra';
import { CrafterApi } from '../api/client';
import { ApiError, CliError } from '../lib/errors';
import { MANIFEST_FILE } from '../utils/manifest';

/**
 * Marketplace review flow (#254): submit a theme version, read its review state and the reviewer's note.
 *
 * Backend endpoints (backend origin/development, marketplace/themes controller):
 * - POST /marketplace/themes/:id/publish  { version, releaseNotes? }  → creates a `pending_review` version
 * - GET  /marketplace/themes/:id          → the author sees `versions[]` with status, reviewNote, reviewedAt
 * Version statuses on the server: pending_review | published | rejected (reviewer decision via
 * PUT /marketplace/themes/:id/versions/:version/approve|reject, admin only).
 */

export type ReviewState = 'pending' | 'approved' | 'rejected' | 'changes_requested' | 'unknown';

export interface ReviewComment {
    author: 'reviewer';
    body: string;
    createdAt: string | null;
}

export interface ThemeVersionInfo {
    version: string;
    state: ReviewState;
    /** Status string exactly as the server returned it */
    serverStatus: string | null;
    releaseNotes: string | null;
    submittedAt: string | null;
    reviewedAt: string | null;
    comments: ReviewComment[];
}

export interface MarketplaceThemeInfo {
    id: string;
    name: string;
    status: string | null;
    latestPublishedVersion: string | null;
    /** Newest first */
    versions: ThemeVersionInfo[];
}

/** Exit codes for CI. 1 stays the generic error code (oclif), 2 is a usage error. */
export const REVIEW_EXIT_CODES: Record<ReviewState, number> = {
    approved: 0,
    pending: 10,
    rejected: 11,
    changes_requested: 12,
    unknown: 13,
};

export function reviewExitCode(state: ReviewState): number {
    return REVIEW_EXIT_CODES[state];
}

export function normalizeReviewState(status: unknown): ReviewState {
    switch (typeof status === 'string' ? status.trim().toLowerCase() : '') {
        case 'pending_review':
        case 'pending':
        case 'in_review':
            return 'pending';
        case 'published':
        case 'approved':
            return 'approved';
        case 'rejected':
            return 'rejected';
        case 'changes_requested':
            return 'changes_requested';
        default:
            return 'unknown';
    }
}

export function stateLabel(state: ReviewState): string {
    switch (state) {
        case 'pending':
            return 'pending review';
        case 'approved':
            return 'approved';
        case 'rejected':
            return 'rejected';
        case 'changes_requested':
            return 'changes requested';
        default:
            return 'unknown';
    }
}

function isoOrNull(value: unknown): string | null {
    if (value === undefined || value === null || value === '') return null;
    const date = new Date(value as any);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function strOrNull(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function parseVersion(raw: any): ThemeVersionInfo | null {
    if (!raw || typeof raw !== 'object' || typeof raw.version !== 'string') return null;
    const reviewedAt = isoOrNull(raw.reviewedAt);
    const note = strOrNull(raw.reviewNote);
    return {
        version: raw.version,
        state: normalizeReviewState(raw.status),
        serverStatus: typeof raw.status === 'string' ? raw.status : null,
        releaseNotes: strOrNull(raw.releaseNotes),
        submittedAt: isoOrNull(raw.createdAt),
        reviewedAt,
        comments: note ? [{ author: 'reviewer', body: note, createdAt: reviewedAt }] : [],
    };
}

/** Sorts newest first: by submission date, versions without a date keep their server order (later = newer) */
export function sortVersions(versions: ThemeVersionInfo[]): ThemeVersionInfo[] {
    return versions
        .map((v, i) => ({ v, i }))
        .sort((a, b) => {
            const ta = a.v.submittedAt ? Date.parse(a.v.submittedAt) : NaN;
            const tb = b.v.submittedAt ? Date.parse(b.v.submittedAt) : NaN;
            if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return tb - ta;
            return b.i - a.i;
        })
        .map(({ v }) => v);
}

export function parseTheme(raw: any, themeId: string): MarketplaceThemeInfo {
    // The author view always has a versions array (possibly empty). Without it the server treated the
    // request as anonymous (public fields only), so the review data is not visible to this token.
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.versions)) throw reviewDataUnavailable(themeId);
    return {
        id: typeof raw.id === 'string' ? raw.id : themeId,
        name: strOrNull(raw.name) ?? themeId,
        status: strOrNull(raw.status),
        latestPublishedVersion: strOrNull(raw.latestPublishedVersion),
        versions: sortVersions(raw.versions.map(parseVersion).filter((v: ThemeVersionInfo | null): v is ThemeVersionInfo => v !== null)),
    };
}

function reviewDataUnavailable(themeId: string): CliError {
    return new CliError(
        'marketplace_review_unavailable',
        `The review status of theme ${themeId} is not available with this login. Only the theme's author can see its versions, ` +
            'and the marketplace endpoints do not accept CLI tokens yet. Check the theme under "Developer > Themes" in your account.',
    );
}

/** Maps server errors of the marketplace endpoints to clear CLI errors */
function mapError(e: unknown, themeId: string, version?: string): never {
    if (e instanceof ApiError) {
        switch (e.type) {
            case 'invalid_access_token':
            case 'forbidden':
                throw reviewDataUnavailable(themeId);
            case 'theme_not_found':
                throw new CliError('theme_not_found', `Marketplace theme not found: ${themeId}`, { status: e.status });
            case 'theme_version_already_exists':
                throw new CliError('theme_version_already_exists', `Version ${version} was already submitted. Use a new version number.`, { status: e.status });
            case 'theme_version_required':
                throw new CliError('version_required', 'A version is required. Pass --version <x.y.z>.', { status: e.status });
            case 'invalid_request_body':
                if (e.detailCode === 'invalid_version')
                    throw new CliError('invalid_version', `Invalid version "${version}". Use letters, digits, dots, dashes or underscores (for example 1.2.0).`, { status: e.status });
                break;
            case 'theme_security_violation':
                throw new CliError(e.type, 'The submission was blocked: its files match another author\'s paid theme.', { status: e.status });
            default:
                break;
        }
    }
    throw e;
}

export const marketplaceApi = {
    async getTheme(api: CrafterApi, themeId: string): Promise<MarketplaceThemeInfo> {
        try {
            return parseTheme(await api.get(`/marketplace/themes/${encodeURIComponent(themeId)}`), themeId);
        } catch (e) {
            return mapError(e, themeId);
        }
    },

    async submit(api: CrafterApi, themeId: string, version: string, releaseNotes?: string): Promise<{ message: string | null }> {
        try {
            const body: Record<string, string> = { version };
            if (releaseNotes) body.releaseNotes = releaseNotes;
            const res = await api.post<any>(`/marketplace/themes/${encodeURIComponent(themeId)}/publish`, body);
            return { message: strOrNull(res?.message) };
        } catch (e) {
            return mapError(e, themeId, version);
        }
    },
};

/** Version lookup: the given one, otherwise the newest submission */
export function pickVersion(theme: MarketplaceThemeInfo, version?: string): ThemeVersionInfo {
    if (version) {
        const found = theme.versions.find((v) => v.version === version);
        if (!found)
            throw new CliError('theme_version_not_found', `Version ${version} of "${theme.name}" was not found. Run "crafter versions" to see the submitted versions.`);
        return found;
    }
    if (theme.versions.length === 0) throw new CliError('theme_version_not_found', `"${theme.name}" has no submitted versions yet. Submit one with "crafter publish --version <x.y.z>".`);
    return theme.versions[0];
}

/** Marketplace theme id: --theme, otherwise marketplaceThemeId (or themeId / id) from crafter-manifest.json */
export async function resolveMarketplaceThemeId(projectDir: string, flag?: string): Promise<string> {
    if (flag && flag.trim()) return flag.trim();
    const manifestPath = path.join(projectDir, MANIFEST_FILE);
    if (await fs.pathExists(manifestPath)) {
        try {
            const manifest = await fs.readJson(manifestPath);
            const id = manifest?.marketplaceThemeId ?? manifest?.themeId ?? manifest?.id;
            if (typeof id === 'string' && id.trim()) return id.trim();
        } catch {
            // falls through to the error below
        }
    }
    throw new CliError('theme_required', `No marketplace theme given. Pass --theme <id> or set "marketplaceThemeId" in ${MANIFEST_FILE}.`);
}

/** Version from crafter-manifest.json (themeVersion), used as the default for submissions */
export async function manifestVersion(projectDir: string): Promise<string | undefined> {
    try {
        const manifest = await fs.readJson(path.join(projectDir, MANIFEST_FILE));
        const v = manifest?.themeVersion ?? manifest?.version;
        return typeof v === 'string' && v.trim() ? v.trim() : undefined;
    } catch {
        return undefined;
    }
}

export interface WatchOptions {
    /** First wait in ms (default 10s) */
    initialDelayMs?: number;
    /** Longest wait between polls in ms (default 2 min) */
    maxDelayMs?: number;
    /** Multiplier after each poll (default 1.5) */
    factor?: number;
    /** Gives up after this long in ms (default 60 min) */
    timeoutMs?: number;
    /** Consecutive network/server errors tolerated before giving up (default 5) */
    maxErrors?: number;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    onPoll?: (info: { attempt: number; nextDelayMs: number; state?: ReviewState; error?: unknown }) => void;
    /** State the caller already read (still pending): the first poll then happens after the first wait */
    known?: { theme: MarketplaceThemeInfo; version: ThemeVersionInfo };
}

export interface WatchResult {
    version: ThemeVersionInfo;
    theme: MarketplaceThemeInfo;
    timedOut: boolean;
    polls: number;
}

export const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Errors that will not go away by waiting */
function isFatal(e: unknown): boolean {
    if (!(e instanceof CliError)) return false;
    if (e.type === 'network_error' || e.type === 'too_many_requests') return false;
    if (e.status !== undefined && e.status >= 500) return false;
    return true;
}

/**
 * Polls the version until it leaves the pending state, waiting longer each time (exponential backoff with a cap).
 * Transient errors (network, 429, 5xx) are retried; others end the watch.
 */
export async function watchReview(fetch: () => Promise<MarketplaceThemeInfo>, version: string, o: WatchOptions = {}): Promise<WatchResult> {
    const sleep = o.sleep ?? defaultSleep;
    const now = o.now ?? Date.now;
    const factor = o.factor ?? 1.5;
    const maxDelay = o.maxDelayMs ?? 120_000;
    const maxErrors = o.maxErrors ?? 5;
    const deadline = now() + (o.timeoutMs ?? 60 * 60_000);
    let delay = o.initialDelayMs ?? 10_000;
    let polls = 0;
    let errors = 0;
    let last: { theme: MarketplaceThemeInfo; version: ThemeVersionInfo } | undefined = o.known;
    let first = !o.known;

    for (;;) {
        if (!first) {
            const remaining = deadline - now();
            if (remaining <= 0) {
                if (last) return { ...last, timedOut: true, polls };
                throw new CliError('watch_timeout', `Timed out before the review status of version ${version} could be read.`);
            }
            await sleep(Math.min(delay, remaining));
            delay = Math.min(Math.round(delay * factor), maxDelay);
        }
        first = false;
        try {
            const theme = await fetch();
            polls++;
            errors = 0;
            const v = pickVersion(theme, version);
            last = { theme, version: v };
            if (v.state !== 'pending') return { ...last, timedOut: false, polls };
            o.onPoll?.({ attempt: polls, nextDelayMs: delay, state: v.state });
        } catch (e) {
            if (isFatal(e)) throw e;
            errors++;
            if (errors >= maxErrors) throw e;
            o.onPoll?.({ attempt: polls, nextDelayMs: delay, error: e });
        }
    }
}
