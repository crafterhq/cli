import { afterEach, describe, expect, it } from 'vitest';
import * as path from 'path';
import * as fs from 'fs-extra';
import { CrafterApi } from '../src/api/client';
import { HttpRequest, HttpResponse } from '../src/api/http';
import { LISTING_PREVIEW_PATH, LISTING_TAGLINE_MAX, previewListing, previewPage, replaceScreenshotRefs } from '../src/marketplace/listing';
import { buildIgnoreMatcher, collectThemeFiles, getUploadSkipReason, isListingPackageFile } from '../src/utils/ignore';
import { makeTempDir, writeFiles } from './helpers';

// Marketplace listing in the theme package (#550). Synthetic data only.
const dirs: string[] = [];
afterEach(async () => {
    while (dirs.length) await fs.remove(dirs.pop() as string);
});

async function project(files: Record<string, string | Buffer>): Promise<string> {
    const root = await makeTempDir();
    dirs.push(root);
    await writeFiles(root, files);
    return root;
}

const THEME = {
    'layout/theme.liquid': '<html>{{ content_for_layout }}</html>',
    'templates/index.json': '{"sections":{},"order":[]}',
    'listing/en.md': '---\ntagline: A clean store\n---\n## Overview\n![Home](screenshots/1.png)\n',
    'listing/tr.md': '---\ntagline: Sade mağaza\n---\n## Genel bakış\n',
    'listing/screenshots/1.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    'listing/screenshots/README.md': '# placeholder',
    'CHANGELOG.md': '## 1.0.0',
    'README.md': '# not a theme file',
    '.crafterignore': 'README.md\nCHANGELOG.md\nlisting/\n',
};

describe('listing files in the theme package', () => {
    it('the server allowlist accepts listing Markdown and CHANGELOG.md only', () => {
        for (const key of ['listing/en.md', 'listing/pt-BR.md', 'CHANGELOG.md']) expect(getUploadSkipReason(key)).toBeNull();
        for (const key of ['README.md', 'listing/sub/en.md', 'docs/CHANGELOG.md']) expect(getUploadSkipReason(key)).toBe('extension');
        expect(isListingPackageFile('listing/screenshots/01-home.webp')).toBe(true);
        expect(isListingPackageFile('listing/screenshots/README.md')).toBe(false);
    });

    it('pack (includeListing) keeps listing/ and CHANGELOG.md despite .crafterignore; store pushes do not', async () => {
        const root = await project(THEME);
        const ignore = buildIgnoreMatcher(root);
        const packed = await collectThemeFiles(root, { ignore, includeLocalOnly: true, includeListing: true });
        expect(packed.files).toEqual(
            expect.arrayContaining(['CHANGELOG.md', 'listing/en.md', 'listing/tr.md', 'listing/screenshots/1.png', 'layout/theme.liquid']),
        );
        expect(packed.files).not.toContain('listing/screenshots/README.md');
        expect(packed.files).not.toContain('README.md');
        expect(packed.skipped).toEqual([]);

        const pushed = await collectThemeFiles(root, { ignore });
        expect(pushed.files.some((f) => f.startsWith('listing/') || f === 'CHANGELOG.md')).toBe(false);
    });
});

describe('crafter listing preview', () => {
    function api(handler: (req: HttpRequest) => HttpResponse) {
        const seen: HttpRequest[] = [];
        const transport = async (req: HttpRequest) => {
            seen.push(req);
            return handler(req);
        };
        const auth = { getAccessToken: async () => 'crft_at_x', refreshAfterFailure: async () => null };
        return { api: new CrafterApi({ apiUrl: 'https://api.example.com', auth, transport }), seen };
    }

    it('replaces relative screenshots before rendering and reports missing ones', () => {
        expect(replaceScreenshotRefs('![Home](screenshots/1.png) ![x](./screenshots/9.png "t")', ['listing/screenshots/1.png'])).toEqual({
            markdown: '*[screenshot: Home]* *[screenshot: x]*',
            missing: ['screenshots/9.png'],
        });
    });

    it('posts the Markdown to the B4 preview endpoint and returns html, front matter, errors and local warnings', async () => {
        const root = await project({ ...THEME, 'listing/en.md': `---\ntagline: ${'a'.repeat(LISTING_TAGLINE_MAX + 1)}\n---\n![x](screenshots/2.png)\n` });
        const { api: client, seen } = api(() => ({
            status: 200,
            headers: {},
            data: {
                success: true,
                data: {
                    html: '<p>ok</p>',
                    frontMatter: { tagline: 'a'.repeat(LISTING_TAGLINE_MAX + 1), games: [], categories: [], features: [] },
                    errors: [{ path: 'markdown', message: 'Line 1: link removed; only https links are allowed.' }],
                },
            },
        }));
        const preview = await previewListing(client, root, 'en');
        expect(seen[0]).toMatchObject({ method: 'POST', url: `https://api.example.com${LISTING_PREVIEW_PATH}` });
        expect((seen[0].body as any).markdown).toContain('*[screenshot: x]*');
        expect(preview.html).toBe('<p>ok</p>');
        expect(preview.errors).toHaveLength(1);
        expect(preview.warnings.map((w) => w.message)).toEqual(
            expect.arrayContaining(['image screenshots/2.png is not in listing/screenshots/', `tagline must be at most ${LISTING_TAGLINE_MAX} characters`]),
        );
        expect(preview.screenshots).toEqual(['listing/screenshots/1.png']);
        const page = previewPage(preview);
        expect(page).toContain('<p>ok</p>');
        expect(page.startsWith('<!doctype html>')).toBe(true);
    });

    it('a missing listing file is a clear error', async () => {
        const root = await project({ 'layout/theme.liquid': 'x' });
        const { api: client } = api(() => ({ status: 200, headers: {}, data: {} }));
        await expect(previewListing(client, root, 'en')).rejects.toMatchObject({ type: 'listing_missing' });
    });
});

describe('starter listings follow the marketplace rules (#550)', () => {
    const SECTIONS = ['overview', 'features', 'compatibility', 'support'];
    for (const starter of ['starter-games', 'starter-digital']) {
        it(`${starter}: tagline at most 90 characters, en sections in the fixed order`, async () => {
            for (const locale of ['en', 'tr']) {
                const text = await fs.readFile(path.join(__dirname, '..', 'templates', starter, 'listing', `${locale}.md`), 'utf8');
                const tagline = /^tagline: (.*)$/m.exec(text)?.[1] ?? '';
                expect(tagline.length).toBeGreaterThan(0);
                expect([...tagline].length).toBeLessThanOrEqual(LISTING_TAGLINE_MAX);
                expect(text).not.toMatch(/<!--|<[a-z]/i);
                if (locale === 'en') {
                    const headings = [...text.matchAll(/^## (.+)$/gm)].map((h) => h[1].trim().toLowerCase());
                    expect(headings).toEqual(SECTIONS);
                }
            }
        });
    }
});
