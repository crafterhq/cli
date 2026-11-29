import { CrafterApi } from '../api/client';

/** Contract section 3: thin wrappers for the /v2/theme-dev endpoints */

export type ThemeRole = 'live' | 'unpublished' | 'development';

export interface ThemeSummary {
    id: string;
    name: string;
    role: ThemeRole;
    rev: number;
    updatedAt?: string | null;
    themeVersion?: unknown;
}

export interface DevPreview {
    token: string;
    expiresAt: string;
    expiresIn: number;
}

export interface DevSession {
    themeId: string;
    websiteId: string;
    created: boolean;
    rev: number;
    storeUrl: string;
    preview: DevPreview;
}

export interface RemoteFile {
    path: string;
    sha256: string;
    size: number;
}

export interface DiffResult {
    rev: number;
    upload: string[];
    delete: string[];
    unchanged: number;
    ignored: string[];
}

export interface WriteResult {
    rev: number;
    written: RemoteFile[];
}

export interface DeleteResult {
    rev: number;
    deleted: string[];
    reverted: string[];
    notFound: string[];
}

export interface ReadResult {
    rev: number;
    files: (RemoteFile & { encoding: 'base64'; content: string })[];
    missing: string[];
}

const enc = encodeURIComponent;
const themesPath = (websiteId: string) => `/v2/theme-dev/stores/${enc(websiteId)}/themes`;
const filesPath = (websiteId: string, themeId: string) => `${themesPath(websiteId)}/${enc(themeId)}/files`;

export const themeApi = {
    createSession: (api: CrafterApi, websiteId: string) => api.post<DevSession>('/v2/theme-dev/sessions', { websiteId }),
    refreshPreview: (api: CrafterApi, websiteId: string, themeId: string) =>
        api.post<DevPreview>(`/v2/theme-dev/sessions/${enc(themeId)}/preview-token`, { websiteId }),
    revokePreview: (api: CrafterApi, token: string) => api.post<{ revoked: boolean }>('/v2/theme-dev/preview-tokens/revoke', { token }),
    deleteSession: (api: CrafterApi, websiteId: string, themeId: string) =>
        api.delete<{ deleted: boolean }>(`/v2/theme-dev/sessions/${enc(themeId)}`, { websiteId }),

    list: (api: CrafterApi, websiteId: string) => api.get<ThemeSummary[]>(themesPath(websiteId)),
    create: (api: CrafterApi, websiteId: string, name: string) => api.post<ThemeSummary>(themesPath(websiteId), { name }),
    rename: (api: CrafterApi, websiteId: string, themeId: string, name: string) =>
        api.patch<{ id: string; name: string; role: ThemeRole }>(`${themesPath(websiteId)}/${enc(themeId)}`, { name }),
    remove: (api: CrafterApi, websiteId: string, themeId: string) => api.delete<{ deleted: boolean }>(`${themesPath(websiteId)}/${enc(themeId)}`),
    publish: (api: CrafterApi, websiteId: string, themeId: string) =>
        api.post<{ id: string; role: ThemeRole }>(`${themesPath(websiteId)}/${enc(themeId)}/publish`, {}),

    listFiles: (api: CrafterApi, websiteId: string, themeId: string) => api.get<{ rev: number; files: RemoteFile[] }>(filesPath(websiteId, themeId)),
    diff: (api: CrafterApi, websiteId: string, themeId: string, files: Record<string, string>) =>
        api.post<DiffResult>(`${filesPath(websiteId, themeId)}/diff`, { files }),
    write: (api: CrafterApi, websiteId: string, themeId: string, files: { path: string; content: string; sha256: string }[], allowLive = false) =>
        api.put<WriteResult>(filesPath(websiteId, themeId), { allowLive, files }),
    deleteFiles: (api: CrafterApi, websiteId: string, themeId: string, paths: string[], allowLive = false) =>
        api.post<DeleteResult>(`${filesPath(websiteId, themeId)}/delete`, { allowLive, paths }),
    read: (api: CrafterApi, websiteId: string, themeId: string, paths: string[]) => api.post<ReadResult>(`${filesPath(websiteId, themeId)}/read`, { paths }),
};
