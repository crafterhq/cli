import { Command, Flags, Interfaces } from '@oclif/core';
import chalk from 'chalk';
import ora from 'ora';
import * as path from 'path';
import { CrafterApi } from './api/client';
import { axiosTransport, HttpTransport } from './api/http';
import { AuthSession } from './auth/session';
import { StoreSummary } from './auth/token-store';
import { CliError } from './lib/errors';
import { getLang, m, setLang } from './lib/i18n';
import { loadProjectConfig, ResolvedEnvironment, resolveEnvironment } from './project/config';
import { ConfigService } from './services/config.service';
import { themeApi, ThemeSummary } from './theme/api';

export type CmdFlags<T extends typeof Command> = Interfaces.InferredFlags<(typeof BaseCommand)['baseFlags'] & T['flags']>;
export type CmdArgs<T extends typeof Command> = Interfaces.InferredArgs<T['args']>;

const GLOBAL = 'GLOBAL';

/**
 * Shared flags (--json, --env, --path, --no-interactive, --lang) and helpers:
 * env resolution, session, API client, store and theme selection, confirmation, error display.
 */
export abstract class BaseCommand<T extends typeof Command> extends Command {
    static enableJsonFlag = true;

    static baseFlags = {
        env: Flags.string({ char: 'e', helpGroup: GLOBAL, description: m('crafter.theme.toml içindeki ortam', 'Environment from crafter.theme.toml') }),
        path: Flags.string({ helpGroup: GLOBAL, description: m('Tema klasörü (varsayılan: bulunduğunuz klasör)', 'Theme folder (default: current folder)') }),
        interactive: Flags.boolean({ allowNo: true, helpGroup: GLOBAL, description: m('Soru sorma (CI için --no-interactive)', 'Ask questions (use --no-interactive in CI)') }),
        lang: Flags.string({ options: ['tr', 'en'], helpGroup: GLOBAL, description: m('Mesaj dili', 'Message language') }),
    };

    protected flags!: CmdFlags<T>;
    protected args!: CmdArgs<T>;
    /** Overridable in tests */
    protected transport: HttpTransport = axiosTransport;
    private envCache?: ResolvedEnvironment;
    private sessionCache?: AuthSession;
    private apiCache?: CrafterApi;

    async init(): Promise<void> {
        await super.init();
        const { args, flags } = await this.parse({
            flags: this.ctor.flags,
            baseFlags: (super.ctor as typeof BaseCommand).baseFlags,
            enableJsonFlag: this.ctor.enableJsonFlag,
            args: this.ctor.args,
            strict: this.ctor.strict,
        });
        this.flags = flags as CmdFlags<T>;
        this.args = args as CmdArgs<T>;
        setLang((flags as any).lang);
    }

    get interactive(): boolean {
        const flag = (this.flags as any).interactive as boolean | undefined;
        if (flag !== undefined) return flag && !this.jsonEnabled();
        return Boolean(process.stdin.isTTY && process.stdout.isTTY && !process.env.CI && !this.jsonEnabled());
    }

    get projectDir(): string {
        return path.resolve((this.flags as any).path ?? process.cwd());
    }

    get locale(): 'tr' | 'en' {
        return getLang();
    }

    async environment(): Promise<ResolvedEnvironment> {
        if (!this.envCache) {
            const config = loadProjectConfig(this.projectDir);
            this.envCache = resolveEnvironment(config, { envName: (this.flags as any).env, globalApiUrl: (await ConfigService.getConfig()).apiUrl });
        }
        return this.envCache;
    }

    async session(): Promise<AuthSession> {
        if (!this.sessionCache) {
            const env = await this.environment();
            this.sessionCache = new AuthSession({ apiUrl: env.apiUrl, transport: this.transport });
        }
        return this.sessionCache;
    }

    async api(): Promise<CrafterApi> {
        if (!this.apiCache) {
            const env = await this.environment();
            this.apiCache = new CrafterApi({ apiUrl: env.apiUrl, auth: await this.session(), transport: this.transport });
        }
        return this.apiCache;
    }

    /** Stores the token may access: from the stored session, otherwise (CI) /cli-auth/me */
    async allowedStores(): Promise<StoreSummary[]> {
        const session = await this.session();
        if (!session.isCiToken()) {
            const stored = await session.store.load(session.apiUrl);
            if (stored?.stores?.length) return stored.stores;
        }
        const me = await (await this.api()).get<{ stores: StoreSummary[] }>('/cli-auth/me');
        return me.stores ?? [];
    }

    /** Store: --store > env's store > chosen via switch > the token's only store > prompt */
    async resolveStore(flag?: string): Promise<string> {
        const env = await this.environment();
        const chosen = flag ?? env.store ?? (await ConfigService.getDefaultStore(env.apiUrl));
        if (chosen) return chosen;
        const stores = await this.allowedStores();
        if (stores.length === 1) return stores[0].id;
        if (stores.length > 1 && this.interactive) {
            const { select } = await import('@inquirer/prompts');
            return select({ message: m('Mağaza seçin', 'Select a store'), choices: stores.map((s) => ({ name: `${s.name} (${s.url})`, value: s.id })) });
        }
        throw new CliError(
            'store_required',
            m('Mağaza seçilmedi. --store <id> verin, crafter.theme.toml içinde "store" tanımlayın ya da "crafter switch --store <id>" çalıştırın.',
                'No store selected. Pass --store <id>, set "store" in crafter.theme.toml or run "crafter switch --store <id>".'),
        );
    }

    /**
     * Theme: id, full name, `live` or `development`/`dev`. Defaults to the env's `theme`, otherwise prompts.
     * If `development` does not exist and createDevelopment is set, it is created by opening a dev session.
     */
    async resolveTheme(storeId: string, ref: string | undefined, opts: { createDevelopment?: boolean } = {}): Promise<ThemeSummary> {
        const api = await this.api();
        const env = await this.environment();
        const wanted = ref ?? env.theme;
        const themes = await themeApi.list(api, storeId);
        if (!wanted) {
            if (this.interactive && themes.length > 0) {
                const { select } = await import('@inquirer/prompts');
                const id = await select({ message: m('Tema seçin', 'Select a theme'), choices: themes.map((t) => ({ name: `${t.name} [${roleLabel(t.role)}] ${chalk.dim(t.id)}`, value: t.id })) });
                return themes.find((t) => t.id === id)!;
            }
            throw new CliError('theme_required', m('Tema belirtilmedi. --theme <id|ad|live|development> verin.', 'No theme given. Pass --theme <id|name|live|development>.'));
        }
        const lower = wanted.toLowerCase();
        if (lower === 'development' || lower === 'dev') {
            const dev = themes.find((t) => t.role === 'development');
            if (dev) return dev;
            if (opts.createDevelopment) {
                const session = await themeApi.createSession(api, storeId);
                await themeApi.revokePreview(api, session.preview.token).catch(() => undefined);
                return { id: session.themeId, name: 'Development theme', role: 'development', rev: session.rev };
            }
            throw new CliError('theme_not_found', m('Geliştirme temanız yok. Önce "crafter theme dev" ya da "crafter theme push --theme development" çalıştırın.', 'You have no development theme yet. Run "crafter theme dev" or "crafter theme push --theme development" first.'));
        }
        if (lower === 'live') {
            const live = themes.find((t) => t.role === 'live');
            if (live) return live;
            throw new CliError('theme_not_found', m('Mağazada canlı tema yok.', 'The store has no live theme.'));
        }
        const byId = themes.find((t) => t.id === wanted);
        if (byId) return byId;
        const byName = themes.filter((t) => t.name === wanted);
        if (byName.length === 1) return byName[0];
        if (byName.length > 1) throw new CliError('theme_ambiguous', m(`"${wanted}" adında birden çok tema var; kimliğini verin.`, `More than one theme is named "${wanted}"; pass its id.`));
        throw new CliError('theme_not_found', m(`Tema bulunamadı: ${wanted}`, `Theme not found: ${wanted}`));
    }

    async confirm(message: string, defaultValue = false): Promise<boolean> {
        if (!this.interactive) return false;
        const { confirm } = await import('@inquirer/prompts');
        return confirm({ message, default: defaultValue });
    }

    spinner(text: string) {
        return ora({ text, isEnabled: this.interactive && !this.jsonEnabled(), stream: process.stderr });
    }

    info(message: string): void {
        this.logToStderr(message);
    }

    protected toErrorJson(err: any): any {
        return { success: false, error: { type: err?.type ?? 'error', message: err?.message ?? String(err), ...(err?.details ? { details: err.details } : {}) } };
    }

    async catch(err: any): Promise<any> {
        // The user closed the prompt with Ctrl+C
        if (err?.name === 'ExitPromptError') {
            err = new CliError('aborted', m('İşlem iptal edildi.', 'Cancelled.'), { exit: 130 });
        }
        return super.catch(err);
    }
}

export function roleLabel(role: ThemeSummary['role']): string {
    switch (role) {
        case 'live':
            return m('canlı', 'live');
        case 'development':
            return m('geliştirme', 'development');
        default:
            return m('yayında değil', 'unpublished');
    }
}
