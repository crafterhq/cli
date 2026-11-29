import chalk from 'chalk';
import { BaseCommand } from '../base-command';
import { StoreSummary } from '../auth/token-store';
import { m } from '../lib/i18n';
import { ConfigService } from '../services/config.service';

interface MeResponse {
    user: { id: string; username: string | null };
    grant: { id: string; kind: 'cli' | 'developer'; name: string | null; scopes: string[]; expiresAt: string };
    stores: StoreSummary[];
}

export default class WhoAmI extends BaseCommand<typeof WhoAmI> {
    static description = m('Giriş yapan kullanıcıyı, kapsamları ve izinli mağazaları gösterir.', 'Show the logged-in user, scopes and allowed stores.');

    async run() {
        const env = await this.environment();
        const me = await (await this.api()).get<MeResponse>('/cli-auth/me');
        const current = env.store ?? (await ConfigService.getDefaultStore(env.apiUrl));
        const kind = me.grant.kind === 'developer' ? m(`geliştirici token'ı${me.grant.name ? ` (${me.grant.name})` : ''}`, `developer token${me.grant.name ? ` (${me.grant.name})` : ''}`) : m('CLI girişi', 'CLI login');

        this.log(`${chalk.bold(me.user.username ?? me.user.id)} ${chalk.dim(`(${me.user.id})`)}`);
        this.log(m(`Giriş: ${kind}, ${new Date(me.grant.expiresAt).toLocaleString()} tarihine kadar`, `Login: ${kind}, until ${new Date(me.grant.expiresAt).toLocaleString()}`));
        this.log(m(`Kapsamlar: ${me.grant.scopes.join(' ')}`, `Scopes: ${me.grant.scopes.join(' ')}`));
        this.log(m(`Ortam: ${env.name ?? 'varsayılan'} (${env.apiUrl})`, `Environment: ${env.name ?? 'default'} (${env.apiUrl})`));
        this.log(m('Mağazalar:', 'Stores:'));
        for (const s of me.stores) {
            this.log(`  ${s.id === current ? chalk.green('●') : ' '} ${s.name} ${chalk.dim(`${s.url} (${s.id})`)}`);
        }
        return { user: me.user, grant: me.grant, stores: me.stores, currentStore: current ?? null, environment: env.name ?? null, apiUrl: env.apiUrl };
    }
}
