import * as fs from 'fs';
import * as path from 'path';
import { parse as parseToml } from 'smol-toml';
import { CliError } from '../lib/errors';
import { m } from '../lib/i18n';

/**
 * Developer config: `crafter.theme.toml` (in the project root, not included in the package).
 *
 * ```toml
 * [environments.default]
 * store = "<websiteId>"
 * theme = "<themeId>"          # default theme for push/pull (optional)
 *
 * [environments.staging]
 * api = "https://api.staging.example.com"
 * site = "https://staging.example.com"  # site URL (login page fallback: <site>/<locale>/auth/cli)
 * auth_url = "https://…/auth/cli"        # full login page URL (overrides consent-url and site)
 * app = "https://…"                      # admin panel (theme editor link)
 * store = "<websiteId>"
 * ignore = ["assets/*.map"]
 * only = ["sections/*"]
 * port = 9292
 * ```
 */

export const PROJECT_CONFIG_FILE = 'crafter.theme.toml';
export const DEFAULT_API_URL = 'https://api.crafter.net.tr';
export const DEFAULT_ENV_NAME = 'default';

export interface EnvironmentConfig {
    api?: string;
    site?: string;
    auth_url?: string;
    app?: string;
    store?: string;
    theme?: string;
    ignore?: string[];
    only?: string[];
    port?: number;
}

export interface ProjectConfig {
    /** Path of the file read; undefined if there is no file */
    file?: string;
    /** Folder the file was looked up in (for the expected location in error messages) */
    dir?: string;
    environments: Record<string, EnvironmentConfig>;
}

export interface ResolvedEnvironment {
    /** Name of the environment in use; undefined if the toml has no environments */
    name?: string;
    apiUrl: string;
    siteUrl: string;
    /** Locale-less root or full URL of the login consent page */
    authUrl?: string;
    appUrl: string;
    store?: string;
    theme?: string;
    ignore: string[];
    only: string[];
    port?: number;
}

function configError(file: string, message: string): CliError {
    return new CliError('project_config_invalid', `${path.basename(file)}: ${message}`);
}

function asStringArray(value: unknown, file: string, key: string): string[] | undefined {
    if (value === undefined) return undefined;
    if (typeof value === 'string') return [value];
    if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value as string[];
    throw configError(file, m(`"${key}" metin listesi olmalı`, `"${key}" must be a list of strings`));
}

function asUrl(value: unknown, file: string, key: string): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'string') throw configError(file, m(`"${key}" bir adres olmalı`, `"${key}" must be a URL`));
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw configError(file, m(`"${key}" geçerli bir adres değil: ${value}`, `"${key}" is not a valid URL: ${value}`));
    }
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
        throw configError(file, m(`"${key}" https olmalı (yerel adresler hariç)`, `"${key}" must use https (except local addresses)`));
    }
    return value.replace(/\/+$/, '');
}

export function parseProjectConfig(content: string, file = PROJECT_CONFIG_FILE): ProjectConfig {
    let raw: any;
    try {
        raw = parseToml(content);
    } catch (e: any) {
        throw configError(file, e?.message ?? String(e));
    }
    const envs = raw?.environments ?? {};
    if (typeof envs !== 'object' || Array.isArray(envs)) throw configError(file, m('[environments] bir tablo olmalı', '[environments] must be a table'));
    const environments: Record<string, EnvironmentConfig> = {};
    for (const [name, value] of Object.entries<any>(envs)) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw configError(file, m(`[environments.${name}] bir tablo olmalı`, `[environments.${name}] must be a table`));
        const str = (key: string) => {
            if (value[key] === undefined) return undefined;
            if (typeof value[key] !== 'string' || !value[key].trim()) throw configError(file, m(`"${name}.${key}" metin olmalı`, `"${name}.${key}" must be a string`));
            return value[key].trim();
        };
        let port: number | undefined;
        if (value.port !== undefined) {
            port = Number(value.port);
            if (!Number.isInteger(port) || port < 1 || port > 65535) throw configError(file, m(`"${name}.port" 1–65535 olmalı`, `"${name}.port" must be 1–65535`));
        }
        environments[name] = {
            api: asUrl(value.api, file, `${name}.api`),
            site: asUrl(value.site, file, `${name}.site`),
            auth_url: asUrl(value.auth_url, file, `${name}.auth_url`),
            app: asUrl(value.app, file, `${name}.app`),
            store: str('store'),
            theme: str('theme'),
            ignore: asStringArray(value.ignore, file, `${name}.ignore`),
            only: asStringArray(value.only, file, `${name}.only`),
            port,
        };
    }
    return { file, environments };
}

export function loadProjectConfig(projectDir: string): ProjectConfig {
    const file = path.join(projectDir, PROJECT_CONFIG_FILE);
    if (!fs.existsSync(file)) return { dir: projectDir, environments: {} };
    return { ...parseProjectConfig(fs.readFileSync(file, 'utf8'), file), dir: projectDir };
}

/**
 * Derives the other URLs from the API URL: `api.X` → `X` / `app.X`, `<prefix>-api.X` → `<prefix>.X` / `<prefix>-app.X`.
 * A URL set in the environment config always wins; no domain is hardcoded.
 */
export function deriveUrl(apiUrl: string, kind: 'site' | 'app'): string {
    const url = new URL(apiUrl);
    const host = url.hostname;
    if (host === 'localhost' || host === '127.0.0.1') return `http://${host}:${kind === 'site' ? 3000 : 3001}`;
    const match = /^(?:(.+)-)?api\.(.+)$/.exec(host);
    if (!match) return `${url.protocol}//${host}`;
    const [, prefix, rest] = match;
    if (kind === 'site') return `${url.protocol}//${prefix ? `${prefix}.` : ''}${rest}`;
    return `${url.protocol}//${prefix ? `${prefix}-` : ''}app.${rest}`;
}

export interface ResolveOptions {
    /** --env */
    envName?: string;
    env?: NodeJS.ProcessEnv;
    /** apiUrl from the global config (crafter config set apiUrl) */
    globalApiUrl?: string;
}

/** The --env environment does not exist: if there is no file at all, reports the expected location and where it looked */
function environmentNotFound(config: ProjectConfig, name: string, names: string[]): CliError {
    if (!config.file) {
        const expected = config.dir ? path.join(config.dir, PROJECT_CONFIG_FILE) : PROJECT_CONFIG_FILE;
        return new CliError(
            'environment_not_found',
            m(`"${name}" ortamı için ${PROJECT_CONFIG_FILE} bulunamadı. Beklenen konum: ${expected}. Dosya bulunduğunuz klasörde (ya da --path ile verilen klasörde) aranır; tema klasörüne geçin ya da --path ile verin.`,
                `No ${PROJECT_CONFIG_FILE} found for environment "${name}". Expected location: ${expected}. The file is looked up in the current folder (or the folder given with --path); switch to the theme folder or pass it with --path.`),
            { details: { expected } },
        );
    }
    return new CliError(
        'environment_not_found',
        m(`"${name}" ortamı ${config.file} içinde yok.${names.length ? ` Var olanlar: ${names.join(', ')}` : ''}`,
            `Environment "${name}" is not defined in ${config.file}.${names.length ? ` Available: ${names.join(', ')}` : ''}`),
    );
}

/**
 * Environment selection: --env > CRAFTER_ENV > the "default" environment > the only environment, if there is one. A named environment that does not exist is an error.
 * API URL: the environment's `api` > CRAFTER_API_URL > global config > default.
 */
export function resolveEnvironment(config: ProjectConfig, opts: ResolveOptions = {}): ResolvedEnvironment {
    const env = opts.env ?? process.env;
    const names = Object.keys(config.environments);
    const explicit = opts.envName ?? (env.CRAFTER_ENV?.trim() || undefined);
    let name: string | undefined;
    if (explicit) {
        if (!config.environments[explicit]) throw environmentNotFound(config, explicit, names);
        name = explicit;
    } else if (config.environments[DEFAULT_ENV_NAME]) {
        name = DEFAULT_ENV_NAME;
    } else if (names.length === 1) {
        name = names[0];
    }
    const e: EnvironmentConfig = name ? config.environments[name] : {};
    const apiUrl = (e.api ?? env.CRAFTER_API_URL ?? opts.globalApiUrl ?? DEFAULT_API_URL).replace(/\/+$/, '');
    return {
        name,
        apiUrl,
        siteUrl: e.site ?? env.CRAFTER_SITE_URL?.replace(/\/+$/, '') ?? deriveUrl(apiUrl, 'site'),
        authUrl: e.auth_url ?? env.CRAFTER_AUTH_URL?.replace(/\/+$/, '') ?? undefined,
        appUrl: e.app ?? env.CRAFTER_APP_URL?.replace(/\/+$/, '') ?? deriveUrl(apiUrl, 'app'),
        store: e.store ?? (env.CRAFTER_STORE?.trim() || undefined),
        theme: e.theme,
        ignore: e.ignore ?? [],
        only: e.only ?? [],
        port: e.port,
    };
}
