import chalk from 'chalk';
import { BaseCommand } from '../base-command';
import { revokeToken } from '../auth/session';
import { CredentialStore } from '../auth/token-store';
import { m } from '../lib/i18n';
import { ConfigService } from '../services/config.service';

export default class Logout extends BaseCommand<typeof Logout> {
    static description = m('Oturumu sunucuda iptal eder ve bu bilgisayardan siler.', 'Revoke the session on the server and remove it from this computer.');

    async run() {
        const env = await this.environment();
        const store = new CredentialStore();
        const session = await store.load(env.apiUrl);
        let revoked = false;
        if (session) {
            try {
                // The refresh token revokes the whole family (access, refresh and preview tokens)
                await revokeToken(this.transport, env.apiUrl, session.refreshToken);
                revoked = true;
            } catch {
                this.warn(m('Sunucuya ulaşılamadı; oturum yalnızca bu bilgisayardan silindi. Hesabınızdaki "Geliştirici token\'ları" ekranından da kapatabilirsiniz.', 'Could not reach the server; the session was only removed from this computer. You can also revoke it under "Developer tokens" in your account.'));
            }
            await store.remove(env.apiUrl);
        }
        const legacy = await ConfigService.clearLegacyTokens();
        if (process.env.CRAFTER_TOKEN) {
            this.warn(m('CRAFTER_TOKEN ortam değişkeni CLI ile iptal edilmez; hesabınızdaki "Geliştirici token\'ları" ekranından iptal edin.', 'The CRAFTER_TOKEN variable is not revoked by the CLI; revoke it under "Developer tokens" in your account.'));
        }
        this.log(session || legacy ? chalk.green(m('Çıkış yapıldı.', 'Logged out.')) : m('Zaten giriş yapılmamış.', 'You were not logged in.'));
        return { success: true, loggedOut: Boolean(session || legacy), revoked };
    }
}
