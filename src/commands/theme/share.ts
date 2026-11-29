import { Flags } from '@oclif/core';
import chalk from 'chalk';
import { BaseCommand } from '../../base-command';
import { PREVIEW_PARAM } from '../../dev/proxy';
import { CliError } from '../../lib/errors';
import { themeApi } from '../../theme/api';
import { storeFlag } from '../../theme/flags';

/** Normalizes a store address to an https origin ("shop.example.com" → "https://shop.example.com") */
export function storeOrigin(raw: string | undefined): string | null {
    if (!raw || !raw.trim()) return null;
    try {
        const url = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
        return `https://${url.host}`;
    } catch {
        return null;
    }
}

/** Builds the shareable preview link: the storefront accepts the dev preview token as ?preview_token= */
export function previewLink(origin: string, pathName: string | undefined, token: string): string {
    const url = new URL(pathName && pathName.startsWith('/') ? pathName : `/${pathName ?? ''}`, origin);
    url.searchParams.set(PREVIEW_PARAM, token);
    return url.toString();
}

export default class ThemeShare extends BaseCommand<typeof ThemeShare> {
    static description =
        'Create a preview link of your development theme that you can share. Anyone with the link sees the development theme ' +
        'with the store\'s real data until the link expires (1 hour). Push your changes first with "crafter theme dev" or "crafter theme push --theme development".';
    static examples = ['<%= config.bin %> theme share', '<%= config.bin %> theme share --page /products --json'];
    static flags = {
        store: storeFlag,
        page: Flags.string({ description: 'Storefront page to open (for example /products/shirt)', default: '/' }),
    };

    async run() {
        const storeId = await this.resolveStore(this.flags.store);
        const api = await this.api();
        const themes = await themeApi.list(api, storeId);
        const dev = themes.find((t) => t.role === 'development');
        if (!dev) throw new CliError('theme_not_found', 'You have no development theme yet. Run "crafter theme dev" or "crafter theme push --theme development" first.');
        const store = (await this.allowedStores()).find((s) => s.id === storeId);
        const origin = storeOrigin(store?.url);
        if (!origin) throw new CliError('store_url_unknown', `The address of store ${storeId} is unknown, so no link can be built.`);

        const preview = await themeApi.refreshPreview(api, storeId, dev.id);
        const url = previewLink(origin, this.flags.page, preview.token);
        this.log(chalk.cyan(url));
        this.info(chalk.dim(`Anyone with this link can view your development theme until ${new Date(preview.expiresAt).toLocaleString()}.`));
        return { store: storeId, theme: { id: dev.id, name: dev.name }, url, expiresAt: preview.expiresAt };
    }
}
