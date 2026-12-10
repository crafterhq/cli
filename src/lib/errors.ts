import { Errors } from '@oclif/core';
import { loginCommandFor } from '../auth/pkce';
import { m } from './i18n';

/**
 * CLI error. `type` is machine-readable (--json output, tests); the message is shown to the user.
 * For server errors, `status` and `details` are the contract fields (cli-v2-api.md).
 */
export class CliError extends Errors.CLIError {
    readonly type: string;
    readonly status?: number;
    readonly details?: Record<string, any>;

    constructor(type: string, message: string, options: { status?: number; details?: Record<string, any>; exit?: number } = {}) {
        super(message, { exit: options.exit ?? 1 });
        this.type = type;
        this.status = options.status;
        this.details = options.details;
    }
}

/** A `{ success: false, type, message, details }` response from the server */
export class ApiError extends CliError {
    readonly serverMessage?: string;

    constructor(status: number, type: string, serverMessage: string | undefined, details?: Record<string, any>) {
        super(type, describeApiError(status, type, serverMessage, details), { status, details });
        this.serverMessage = serverMessage;
    }

    get detailCode(): string | undefined {
        return typeof this.details?.code === 'string' ? this.details.code : undefined;
    }
}

export function loginRequired(reason?: string): CliError {
    return new CliError(
        'login_required',
        [reason, m('Giriş yapmanız gerekiyor: "crafter login".', 'You need to log in: "crafter login".')].filter(Boolean).join(' '),
    );
}

/** Maps a server error code (type + details.code) to user-facing text; the decision is based on `type` */
export function describeApiError(status: number, type: string, serverMessage?: string, details?: Record<string, any>): string {
    const code = typeof details?.code === 'string' ? details.code : undefined;
    switch (type) {
        case 'cli_token_invalid':
            return m('Oturum geçersiz, süresi dolmuş ya da iptal edilmiş. "crafter login" ile yeniden giriş yapın.', 'Your session is invalid, expired or revoked. Log in again with "crafter login".');
        case 'cli_auth_invalid_grant':
            if (code === 'refresh_in_progress') {
                return m('Oturum başka bir işlemde yenileniyor. Birkaç saniye sonra yeniden deneyin.', 'The session is being refreshed by another process. Try again in a few seconds.');
            }
            return code === 'refresh_token_reused'
                ? m('Oturum güvenlik nedeniyle kapatıldı (yenileme anahtarı yeniden kullanıldı). "crafter login" ile yeniden giriş yapın.', 'The session was closed for security reasons (refresh token reused). Log in again with "crafter login".')
                : m('Giriş kodu ya da oturum geçersiz veya süresi dolmuş. "crafter login" ile yeniden giriş yapın.', 'The login code or session is invalid or expired. Log in again with "crafter login".');
        case 'cli_auth_request_invalid':
            return m(`Giriş isteği geçersiz (${code ?? 'bilinmiyor'}).`, `Invalid login request (${code ?? 'unknown'}).`);
        case 'cli_token_scope_missing': {
            const required = Array.isArray(details?.required) ? details!.required.join(' ') : '';
            // The command keeps the default scopes so the new login does not lose what the old one had
            const login = loginCommandFor(Array.isArray(details?.required) ? details!.required : []);
            return m(
                `Token'ın bu işlem için yetkisi yok (gereken kapsam: ${required}). "${login}" ile yeniden giriş yapın ya da yeni bir geliştirici token'ı oluşturun.`,
                `Your token is missing a scope for this action (required: ${required}). Log in again with "${login}" or create a new developer token.`,
            );
        }
        case 'cli_token_store_not_allowed':
            return m(
                `Token bu mağaza için verilmedi${details?.websiteId ? ` (${details.websiteId})` : ''}. "crafter login --store <mağaza>" ile yeniden giriş yapın.`,
                `Your token was not granted for this store${details?.websiteId ? ` (${details.websiteId})` : ''}. Log in again with "crafter login --store <store>".`,
            );
        case 'insufficient_permissions':
            return m('Bu mağazada tema yönetme yetkiniz yok.', 'You do not have permission to manage themes in this store.');
        case 'demo_edit_not_allowed':
            return m('Demo mağazada değişiklik yapılamaz.', 'Changes are not allowed in the demo store.');
        case 'too_many_requests':
            return m('Çok fazla istek gönderildi. Biraz bekleyip yeniden deneyin.', 'Too many requests. Wait a moment and try again.');
        case 'theme_dev_live_protected':
            return code === 'publish_scope_required'
                ? m('Canlı temaya yazmak için "themes:publish" kapsamı gerekir: "crafter login --scope themes:read themes:write themes:publish".', 'Writing to the live theme needs the "themes:publish" scope: "crafter login --scope themes:read themes:write themes:publish".')
                : m('Canlı tema korumalı. Yazmak için --allow-live kullanın.', 'The live theme is protected. Use --allow-live to write to it.');
        case 'theme_dev_not_publishable':
            return m('Geliştirme teması yayına alınamaz.', 'The development theme cannot be published.');
        case 'cannot_delete_active_theme':
            return m('Canlı tema silinemez.', 'The live theme cannot be deleted.');
        case 'theme_not_found':
            return m('Tema bulunamadı.', 'Theme not found.');
        case 'theme_dev_file_invalid':
            return m(`Sunucu dosyayı reddetti: ${details?.path ?? '?'} (${code ?? 'geçersiz'}).`, `The server rejected a file: ${details?.path ?? '?'} (${code ?? 'invalid'}).`);
        case 'theme_dev_batch_too_large':
            return m('İstek çok büyük; dosyalar daha küçük parçalara bölünmeli.', 'The request is too large; files must be sent in smaller batches.');
        case 'theme_dev_too_many_files':
            return m('Temadaki dosya sayısı sınırı (5.000) aşıldı.', 'The theme exceeds the 5,000 file limit.');
        case 'theme_preview_unavailable':
            return m('Önizleme token\'ı şu anda oluşturulamadı (sunucu geçici olarak kullanılamıyor). Birkaç saniye sonra yeniden deneyin.', 'The preview token could not be created right now (server temporarily unavailable). Try again in a few seconds.');
        case 'network_error':
            return m('API servisine ulaşılamıyor. İnternet bağlantınızı ve --env ayarını kontrol edin.', 'Cannot reach the API. Check your connection and the --env setting.');
        default:
            return serverMessage || m(`Sunucu hatası (${status}${type ? `, ${type}` : ''}).`, `Server error (${status}${type ? `, ${type}` : ''}).`);
    }
}
