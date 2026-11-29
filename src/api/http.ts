import axios from 'axios';
import { ApiError, CliError } from '../lib/errors';

export interface HttpRequest {
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    url: string;
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs?: number;
}

export interface HttpResponse {
    status: number;
    headers: Record<string, string>;
    data: any;
}

/** The network layer is a single function; tests inject a fake transport (no network) */
export type HttpTransport = (req: HttpRequest) => Promise<HttpResponse>;

export const USER_AGENT = `crafter-cli/${(() => {
    try {
        return require('../../package.json').version;
    } catch {
        return '2';
    }
})()}`;

export const axiosTransport: HttpTransport = async (req) => {
    try {
        const res = await axios.request({
            method: req.method,
            url: req.url,
            headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(req.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...req.headers },
            data: req.body,
            timeout: req.timeoutMs ?? 120_000,
            maxBodyLength: Infinity,
            maxContentLength: Infinity,
            maxRedirects: 0,
            validateStatus: () => true,
        });
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers ?? {})) {
            if (v !== undefined && v !== null) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
        }
        return { status: res.status, headers, data: res.data };
    } catch (error: any) {
        throw new CliError('network_error', new ApiError(0, 'network_error', undefined).message + (error?.code ? ` (${error.code})` : ''));
    }
};

/** Returns `data` from a `{ success: true, data }` response; turns error responses into ApiError */
export function unwrap<T = any>(res: HttpResponse): T {
    const body = res.data;
    if (res.status >= 200 && res.status < 300 && !(body && typeof body === 'object' && body.success === false)) {
        return (body && typeof body === 'object' && 'data' in body ? body.data : body) as T;
    }
    const type = body && typeof body === 'object' && typeof body.type === 'string' ? body.type : `http_${res.status}`;
    const message = body && typeof body === 'object' && typeof body.message === 'string' ? body.message : undefined;
    const details = body && typeof body === 'object' && body.details && typeof body.details === 'object' ? body.details : undefined;
    throw new ApiError(res.status, type, message, details);
}

export function joinUrl(base: string, path: string): string {
    return base.replace(/\/+$/, '') + (path.startsWith('/') ? path : `/${path}`);
}
