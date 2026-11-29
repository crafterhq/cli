import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs-extra';
import { buildIgnoreMatcher, collectThemeFiles, createPathFilter, getUploadSkipReason, IgnoreMatcher, matchesPattern } from '../src/utils/ignore';
import { makeTempDir, writeFiles } from './helpers';

let root: string | undefined;
afterEach(async () => {
    if (root) await fs.remove(root);
    root = undefined;
});

describe('.crafterignore', () => {
    const m = new IgnoreMatcher(['# yorum', '*.map', 'assets/raw/', '/config/settings_data.json', 'drafts', '!drafts/keep.liquid']);

    it('an unanchored pattern matches at every level', () => {
        expect(m.ignores('assets/theme.css.map')).toBe(true);
        expect(m.ignores('x/y/z.map')).toBe(true);
        expect(m.ignores('assets/theme.css')).toBe(false);
    });

    it('a pattern ending in / matches only the folder and its contents', () => {
        expect(m.ignores('assets/raw/a.png')).toBe(true);
        expect(m.ignores('assets/raw', true)).toBe(true);
        expect(m.ignores('assets/raw')).toBe(false);
    });

    it('a pattern starting with / is anchored to the root', () => {
        expect(m.ignores('config/settings_data.json')).toBe(true);
        expect(m.ignores('x/config/settings_data.json')).toBe(false);
    });

    it('an exception under an ignored folder has no effect (like gitignore); file-level ! works', () => {
        expect(m.ignores('drafts/a.liquid')).toBe(true);
        const n = new IgnoreMatcher(['*.json', '!templates/index.json']);
        expect(n.ignores('templates/index.json')).toBe(false);
        expect(n.ignores('templates/product.json')).toBe(true);
    });

    it('collectThemeFiles excludes .crafterignore, dotfiles and crafter.theme.toml', async () => {
        root = await makeTempDir();
        await writeFiles(root, {
            '.crafterignore': 'snippets/old.liquid\nassets/*.map\n',
            'crafter.theme.toml': '[environments.default]\n',
            '.env': 'SECRET=1',
            'layout/theme.liquid': '<html></html>',
            'snippets/old.liquid': 'x',
            'snippets/new.liquid': 'y',
            'assets/theme.css': 'a{}',
            'assets/theme.css.map': '{}',
        });
        const { files, skipped } = await collectThemeFiles(root, { ignore: buildIgnoreMatcher(root) });
        expect(files).toEqual(['assets/theme.css', 'layout/theme.liquid', 'snippets/new.liquid']);
        expect(skipped).toEqual([]);
    });
});

describe('--only / --ignore filter', () => {
    it('glob and folder patterns', () => {
        expect(matchesPattern('templates/index.json', 'templates/*.json')).toBe(true);
        expect(matchesPattern('sections/hero.liquid', 'sections')).toBe(true);
        expect(matchesPattern('sections/hero.liquid', 'sections/')).toBe(true);
        expect(matchesPattern('snippets/hero.liquid', 'sections')).toBe(false);
    });

    it('only and ignore apply together; dotfiles never pass', () => {
        const f = createPathFilter({ only: ['sections/*', 'templates/*.json'], ignore: new IgnoreMatcher(['sections/draft.liquid']) });
        expect(f('sections/hero.liquid')).toBe(true);
        expect(f('sections/draft.liquid')).toBe(false);
        expect(f('templates/index.json')).toBe(true);
        expect(f('layout/theme.liquid')).toBe(false);
        expect(createPathFilter({})('.env')).toBe(false);
    });

    it('the server-reserved dev/ and versions/ folders are not sent', () => {
        expect(getUploadSkipReason('dev/x.liquid')).toBe('path');
        expect(getUploadSkipReason('versions/1/x.liquid')).toBe('path');
        expect(getUploadSkipReason('sections/dev.liquid')).toBeNull();
    });
});
