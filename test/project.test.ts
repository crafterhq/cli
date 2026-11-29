import { describe, expect, it } from 'vitest';
import * as path from 'path';
import * as fs from 'fs-extra';
import { deriveUrl, loadProjectConfig, parseProjectConfig, resolveEnvironment } from '../src/project/config';
import { resetLang, setLang } from '../src/lib/i18n';
import { makeTempDir, writeFiles } from './helpers';

const toml = `
[environments.default]
store = "w-prod"
theme = "t1"

[environments.dev]
api = "https://dev-api.example.com"
store = "w-dev"
ignore = ["assets/*.map"]
port = 9393
`;

describe('crafter.theme.toml and environment resolution', () => {
    it('uses "default" when no environment is given', () => {
        const env = resolveEnvironment(parseProjectConfig(toml), { env: {} });
        expect(env.name).toBe('default');
        expect(env.store).toBe('w-prod');
        expect(env.theme).toBe('t1');
        expect(env.apiUrl).toBe('https://api.crafter.net.tr');
        expect(env.siteUrl).toBe('https://crafter.net.tr');
    });

    it('--env dev uses the environment\'s api, store, ignore and port; site is derived from the API', () => {
        const env = resolveEnvironment(parseProjectConfig(toml), { envName: 'dev', env: {} });
        expect(env.apiUrl).toBe('https://dev-api.example.com');
        expect(env.siteUrl).toBe('https://dev.example.com');
        expect(env.appUrl).toBe('https://dev-app.example.com');
        expect(env.store).toBe('w-dev');
        expect(env.ignore).toEqual(['assets/*.map']);
        expect(env.port).toBe(9393);
    });

    it('CRAFTER_ENV can replace --env; an undefined environment errors', () => {
        const config = parseProjectConfig(toml);
        expect(resolveEnvironment(config, { env: { CRAFTER_ENV: 'dev' } }).name).toBe('dev');
        expect(() => resolveEnvironment(config, { envName: 'staging', env: {} })).toThrow(/staging/);
    });

    it('a single environment is picked whatever its name; without a toml the global settings apply', () => {
        expect(resolveEnvironment(parseProjectConfig('[environments.only]\nstore="w"'), { env: {} }).name).toBe('only');
        const none = resolveEnvironment({ environments: {} }, { env: {}, globalApiUrl: 'https://custom-api.example.com' });
        expect(none.name).toBeUndefined();
        expect(none.apiUrl).toBe('https://custom-api.example.com');
    });

    it('precedence: environment api > CRAFTER_API_URL > global config', () => {
        const config = parseProjectConfig(toml);
        expect(resolveEnvironment(config, { env: { CRAFTER_API_URL: 'https://x-api.example.com' } }).apiUrl).toBe('https://x-api.example.com');
        expect(resolveEnvironment(config, { envName: 'dev', env: { CRAFTER_API_URL: 'https://x-api.example.com' } }).apiUrl).toBe('https://dev-api.example.com');
    });

    it('site, auth_url and app can be set explicitly (login URL comes from the environment)', () => {
        const env = resolveEnvironment(parseProjectConfig('[environments.default]\napi="https://api.example.com"\nauth_url="https://app.example.com/auth/cli"\napp="https://panel.example.com"'), { env: {} });
        expect(env.authUrl).toBe('https://app.example.com/auth/cli');
        expect(env.appUrl).toBe('https://panel.example.com');
    });

    it('rejects invalid values (http, wrong type, port)', () => {
        expect(() => parseProjectConfig('[environments.a]\napi="http://api.example.com"')).toThrow(/https/);
        expect(() => parseProjectConfig('[environments.a]\nstore=5')).toThrow();
        expect(() => parseProjectConfig('[environments.a]\nport=70000')).toThrow();
        expect(() => parseProjectConfig('[environments.a')).toThrow();
        expect(() => parseProjectConfig('[environments.a]\napi="http://localhost:4000"')).not.toThrow();
    });

    it('URL derivation', () => {
        expect(deriveUrl('https://api.crafter.net.tr', 'site')).toBe('https://crafter.net.tr');
        expect(deriveUrl('https://api.crafter.net.tr', 'app')).toBe('https://app.crafter.net.tr');
        expect(deriveUrl('http://localhost:4000', 'site')).toBe('http://localhost:3000');
    });

    it('with --env and no crafter.theme.toml, reports the expected location and the searched folder', async () => {
        const dir = await makeTempDir();
        try {
            const expected = path.join(dir, 'crafter.theme.toml');
            setLang('tr');
            const err = (() => {
                try {
                    resolveEnvironment(loadProjectConfig(dir), { envName: 'dev', env: {} });
                } catch (e) {
                    return e as any;
                }
            })();
            expect(err).toMatchObject({ type: 'environment_not_found', details: { expected } });
            expect(err.message).toContain(`Beklenen konum: ${expected}`);
            expect(err.message).toContain('bulunduğunuz klasörde');
            setLang('en');
            expect(() => resolveEnvironment(loadProjectConfig(dir), { envName: 'dev', env: {} })).toThrow(/looked up in the current folder/);
            // File exists but the environment does not: full file path and available environments
            await writeFiles(dir, { 'crafter.theme.toml': '[environments.default]\nstore = "w"\n' });
            expect(() => resolveEnvironment(loadProjectConfig(dir), { envName: 'dev', env: {} })).toThrow(`Environment "dev" is not defined in ${expected}. Available: default`);
        } finally {
            resetLang();
            await fs.remove(dir);
        }
    });
});
