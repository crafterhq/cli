import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

/**
 * Storage for the CLI session.
 * - Secrets (access + refresh token) live in the OS keychain (macOS Keychain, Windows Credential
 *   Manager, Linux Secret Service), or in a 0600 file if no keychain is available or it fails.
 * - Non-secret data (expiries, user, stores) always lives in a 0600 `credentials.json` file.
 * Sessions are kept per API URL (e.g. live and dev environments can be logged in at the same time).
 *
 * CRAFTER_TOKEN_STORAGE=file|keychain forces the choice (default: auto).
 */

export const KEYCHAIN_SERVICE = 'crafter-cli';
export const FILE_MODE = 0o600;
export const DIR_MODE = 0o700;

export interface StoreSummary {
    id: string;
    name: string;
    url: string;
}

export interface StoredSession {
    apiUrl: string;
    accessToken: string;
    refreshToken: string;
    /** epoch ms */
    accessExpiresAt: number;
    refreshExpiresAt: number;
    scope: string;
    grant?: { id: string; kind: string; expiresAt?: string };
    user?: { id: string; username: string | null };
    stores?: StoreSummary[];
}

type Secrets = Pick<StoredSession, 'accessToken' | 'refreshToken'>;
type Meta = Omit<StoredSession, 'accessToken' | 'refreshToken'> & { storage: 'keychain' | 'file'; secrets?: Secrets };

export interface SecretBackend {
    readonly name: 'keychain' | 'file';
    get(account: string): Promise<string | null>;
    set(account: string, value: string): Promise<void>;
    delete(account: string): Promise<void>;
}

export function crafterConfigDir(env: NodeJS.ProcessEnv = process.env): string {
    return env.CRAFTER_CONFIG_DIR || path.join(os.homedir(), '.crafter');
}

/** Writes the file atomically with 0600 permissions (temp file + rename) */
export function writePrivateFile(file: string, content: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: DIR_MODE });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, content, { mode: FILE_MODE });
    fs.chmodSync(tmp, FILE_MODE);
    fs.renameSync(tmp, file);
}

/** @napi-rs/keyring is an optional dependency; null if it cannot be loaded */
export function createKeychainBackend(): SecretBackend | null {
    let keyring: any;
    try {
        keyring = require('@napi-rs/keyring');
    } catch {
        return null;
    }
    if (!keyring?.Entry) return null;
    const entry = (account: string) => new keyring.Entry(KEYCHAIN_SERVICE, account);
    return {
        name: 'keychain',
        async get(account) {
            try {
                return entry(account).getPassword() ?? null;
            } catch {
                return null;
            }
        },
        async set(account, value) {
            entry(account).setPassword(value);
        },
        async delete(account) {
            try {
                entry(account).deletePassword();
            } catch {
                // not found
            }
        },
    };
}

export class CredentialStore {
    readonly file: string;
    private readonly mode: 'auto' | 'file' | 'keychain';
    private keychain: SecretBackend | null | undefined;

    constructor(options: { dir?: string; mode?: 'auto' | 'file' | 'keychain'; keychain?: SecretBackend | null } = {}) {
        this.file = path.join(options.dir ?? crafterConfigDir(), 'credentials.json');
        const envMode = process.env.CRAFTER_TOKEN_STORAGE;
        this.mode = options.mode ?? (envMode === 'file' || envMode === 'keychain' ? envMode : 'auto');
        if (options.keychain !== undefined) this.keychain = options.keychain;
    }

    private getKeychain(): SecretBackend | null {
        if (this.mode === 'file') return null;
        if (this.keychain === undefined) this.keychain = createKeychainBackend();
        return this.keychain;
    }

    private readAll(): Record<string, Meta> {
        try {
            const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            return data && typeof data.sessions === 'object' && data.sessions ? data.sessions : {};
        } catch {
            return {};
        }
    }

    private writeAll(sessions: Record<string, Meta>): void {
        writePrivateFile(this.file, JSON.stringify({ version: 1, sessions }, null, 2));
    }

    async load(apiUrl: string): Promise<StoredSession | null> {
        const meta = this.readAll()[apiUrl];
        if (!meta) return null;
        let secrets: Secrets | undefined = meta.secrets;
        if (meta.storage === 'keychain') {
            const raw = await this.getKeychain()?.get(apiUrl);
            try {
                secrets = raw ? JSON.parse(raw) : undefined;
            } catch {
                secrets = undefined;
            }
        }
        if (!secrets?.accessToken || !secrets?.refreshToken) return null;
        const { storage: _s, secrets: _x, ...rest } = meta;
        return { ...rest, ...secrets };
    }

    /** Saves; returns which storage was used */
    async save(session: StoredSession): Promise<'keychain' | 'file'> {
        const { accessToken, refreshToken, ...meta } = session;
        const secrets: Secrets = { accessToken, refreshToken };
        let storage: 'keychain' | 'file' = 'file';
        const keychain = this.getKeychain();
        if (keychain) {
            try {
                await keychain.set(session.apiUrl, JSON.stringify(secrets));
                storage = 'keychain';
            } catch (e) {
                if (this.mode === 'keychain') throw e;
                // Keychain unavailable (e.g. headless Linux): fall back to a file
                this.keychain = null;
            }
        }
        const all = this.readAll();
        all[session.apiUrl] = storage === 'keychain' ? { ...meta, storage } : { ...meta, storage, secrets };
        this.writeAll(all);
        return storage;
    }

    async remove(apiUrl: string): Promise<void> {
        const all = this.readAll();
        const meta = all[apiUrl];
        if (meta?.storage === 'keychain' || this.mode !== 'file') await this.getKeychain()?.delete(apiUrl);
        if (meta) {
            delete all[apiUrl];
            this.writeAll(all);
        }
    }
}
