import { Flags } from '@oclif/core';
import chalk from 'chalk';
import open from 'open';
import { BaseCommand } from '../base-command';
import { startLoopbackServer } from '../auth/loopback';
import { resolveLoginPageUrl } from '../auth/consent-url';
import { buildAuthorizeUrl, codeChallengeS256, generateCodeVerifier, generateState, parseScopes } from '../auth/pkce';
import { exchangeAuthorizationCode, sessionFromTokenResponse } from '../auth/session';
import { CredentialStore } from '../auth/token-store';
import { CliError } from '../lib/errors';
import { m } from '../lib/i18n';
import { ConfigService } from '../services/config.service';

export default class Login extends BaseCommand<typeof Login> {
    static description = m(
        'Tarayıcıyla giriş yapar (yerel dönüş + PKCE). Token işletim sisteminin anahtar zincirinde, yoksa 0600 izinli dosyada saklanır.',
        'Log in with your browser (loopback + PKCE). The token is stored in the OS keychain, or in a 0600 file if there is none.',
    );

    static examples = ['<%= config.bin %> login', '<%= config.bin %> login --store <websiteId>', '<%= config.bin %> login --scope themes:read themes:write themes:publish', '<%= config.bin %> login --env dev'];

    static flags = {
        store: Flags.string({ char: 's', description: m('Onay ekranında ön seçili mağaza', 'Store to preselect on the consent screen') }),
        scope: Flags.string({ multiple: true, description: m('İstenen kapsamlar (varsayılan: themes:read themes:write marketplace:read marketplace:submit marketplace:write)', 'Requested scopes (default: themes:read themes:write marketplace:read marketplace:submit marketplace:write)') }),
        'no-browser': Flags.boolean({ description: m('Tarayıcıyı açma, yalnızca adresi yaz', 'Do not open the browser, only print the URL') }),
    };

    async run() {
        const env = await this.environment();
        if (process.env.CRAFTER_TOKEN) {
            this.warn(m('CRAFTER_TOKEN tanımlı; komutlar giriş yerine bu token\'ı kullanır.', 'CRAFTER_TOKEN is set; commands use it instead of the login session.'));
        }
        let scopes: string[];
        try {
            scopes = parseScopes(this.flags.scope);
        } catch (e: any) {
            throw new CliError('invalid_scope', m(`Bilinmeyen kapsam: ${e.message}`, `Unknown scope: ${e.message}`));
        }

        const pageUrl = await resolveLoginPageUrl(env, this.locale, this.transport);
        const verifier = generateCodeVerifier();
        const state = generateState();
        const loopback = await startLoopbackServer(state);
        try {
            const url = buildAuthorizeUrl({
                pageUrl,
                redirectUri: loopback.redirectUri,
                codeChallenge: codeChallengeS256(verifier),
                state,
                scopes,
                store: this.flags.store ?? env.store,
            });
            this.info(m('Tarayıcıda Crafter giriş sayfası açılıyor. Açılmazsa bu adrese gidin:', 'Opening the Crafter login page in your browser. If it does not open, go to:'));
            this.info(chalk.cyan(url));
            if (!this.flags['no-browser']) {
                await open(url).catch(() => undefined);
            }
            const spinner = this.spinner(m('Tarayıcıda onay bekleniyor...', 'Waiting for approval in the browser...')).start();
            let code: string;
            try {
                code = (await loopback.waitForCode()).code;
            } catch (e) {
                spinner.fail();
                throw e;
            }
            spinner.text = m('Token alınıyor...', 'Getting the token...');
            const data = await exchangeAuthorizationCode(this.transport, env.apiUrl, { code, codeVerifier: verifier, redirectUri: loopback.redirectUri });
            const session = sessionFromTokenResponse(env.apiUrl, data);
            const storage = await new CredentialStore().save(session);
            // Full session tokens left over from 1.x are no longer used
            await ConfigService.clearLegacyTokens();
            const preferred = this.flags.store ?? (session.stores?.length === 1 ? session.stores[0].id : undefined);
            if (preferred && session.stores?.some((s) => s.id === preferred)) await ConfigService.setDefaultStore(env.apiUrl, preferred);
            spinner.succeed(m(`Giriş yapıldı: ${session.user?.username ?? session.user?.id ?? ''}`, `Logged in as ${session.user?.username ?? session.user?.id ?? ''}`));

            this.log(chalk.dim(m(`Kapsamlar: ${session.scope}`, `Scopes: ${session.scope}`)));
            this.log(chalk.dim(m(`Saklama: ${storage === 'keychain' ? 'anahtar zinciri' : 'dosya (0600)'}`, `Storage: ${storage === 'keychain' ? 'keychain' : 'file (0600)'}`)));
            for (const s of session.stores ?? []) this.log(`  ${s.name} ${chalk.dim(`${s.url} (${s.id})`)}`);
            return {
                success: true,
                user: session.user,
                scopes: session.scope.split(' ').filter(Boolean),
                stores: session.stores ?? [],
                storage,
                environment: env.name ?? null,
                apiUrl: env.apiUrl,
            };
        } finally {
            loopback.close();
        }
    }
}
