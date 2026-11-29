import { describe, expect, it } from 'vitest';
import { chunkBySize, jsonError, LocalFile, planPull, planPush } from '../src/theme/sync';
import { createPathFilter, IgnoreMatcher } from '../src/utils/ignore';

const lf = (path: string, sha = 'a'.repeat(64), size = 10): LocalFile => ({ path, sha256: sha, size });

describe('hash diff plan (push)', () => {
    const local = new Map([lf('sections/hero.liquid'), lf('templates/index.json'), lf('assets/theme.css')].map((f) => [f.path, f]));

    it('uploads only files the server asks for and deletes server files missing locally', () => {
        const plan = planPush({ local, diff: { upload: ['assets/theme.css'], delete: ['snippets/old.liquid'] }, filter: () => true });
        expect(plan.upload.map((f) => f.path)).toEqual(['assets/theme.css']);
        expect(plan.delete).toEqual(['snippets/old.liquid']);
    });

    it('server files outside --only or ignored are not deleted (filtering is client-side)', () => {
        const filter = createPathFilter({ only: ['sections/*', 'snippets/*'], ignore: new IgnoreMatcher(['snippets/keep.liquid']) });
        const plan = planPush({
            local,
            diff: { upload: ['sections/hero.liquid', 'templates/index.json'], delete: ['snippets/old.liquid', 'snippets/keep.liquid', 'layout/theme.liquid'] },
            filter,
        });
        expect(plan.upload.map((f) => f.path)).toEqual(['sections/hero.liquid']);
        expect(plan.delete).toEqual(['snippets/old.liquid']);
    });

    it('--nodelete and malformed JSON', () => {
        const plan = planPush({ local, diff: { upload: ['templates/index.json', 'assets/theme.css'], delete: ['x.liquid'] }, filter: () => true, noDelete: true, skipUpload: new Set(['templates/index.json']) });
        expect(plan.upload.map((f) => f.path)).toEqual(['assets/theme.css']);
        expect(plan.delete).toEqual([]);
    });

    it('uploads are split into 100-file / 25 MB chunks', () => {
        const many = Array.from({ length: 250 }, (_, i) => lf(`a/${i}.css`));
        expect(chunkBySize(many, 100, 25 * 1024 * 1024).map((c) => c.length)).toEqual([100, 100, 50]);
        const big = [lf('a', '', 15e6), lf('b', '', 15e6), lf('c', '', 1)];
        expect(chunkBySize(big, 100, 25 * 1024 * 1024).map((c) => c.map((f) => f.path))).toEqual([['a'], ['b', 'c']]);
    });
});

describe('pull plan', () => {
    it('downloads only changed or missing files; local deletes only on request', () => {
        const local = new Map([lf('a.liquid', '1'.repeat(64)), lf('b.liquid', '2'.repeat(64)), lf('only-local.liquid')].map((f) => [f.path, f]));
        const remote = [
            { path: 'a.liquid', sha256: '1'.repeat(64), size: 1 },
            { path: 'b.liquid', sha256: '3'.repeat(64), size: 1 },
            { path: 'c.liquid', sha256: '4'.repeat(64), size: 1 },
        ];
        const all = () => true;
        expect(planPull(remote, local, all).download.map((f) => f.path)).toEqual(['b.liquid', 'c.liquid']);
        expect(planPull(remote, local, all).deleteLocal).toEqual([]);
        expect(planPull(remote, local, all, true).deleteLocal).toEqual(['only-local.liquid']);
        expect(planPull(remote, local, (k) => k.startsWith('c')).download.map((f) => f.path)).toEqual(['c.liquid']);
    });
});

describe('JSON validation', () => {
    it('null for valid JSON, a positioned error for malformed JSON', () => {
        expect(jsonError('{"a":1}')).toBeNull();
        expect(jsonError('﻿{"a":1}')).toBeNull();
        expect(jsonError('{\n  "a": 1,\n}')).toMatch(/line|position|JSON/i);
    });
});
