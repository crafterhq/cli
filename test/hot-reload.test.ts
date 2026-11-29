import { afterEach, describe, expect, it, vi } from 'vitest';
import { decideReload, reloadMessage } from '../src/dev/hot-reload';
import { ChangeBatcher } from '../src/dev/batcher';

const w = (path: string) => ({ path, kind: 'write' as const });

describe('hot reload decision (by file type)', () => {
    it('CSS only swaps the <link>', () => {
        expect(decideReload([w('assets/theme.css')])).toEqual({ full: false, css: ['assets/theme.css'], sections: [] });
    });

    it('sections/x.liquid re-renders sections of that type', () => {
        expect(decideReload([w('sections/hero.liquid'), w('sections/footer.liquid')])).toEqual({ full: false, css: [], sections: ['footer', 'hero'] });
    });

    it.each(['layout/theme.liquid', 'snippets/card.liquid', 'templates/index.json', 'sections/header-group.json', 'locales/tr.json', 'config/settings_schema.json', 'assets/app.js', 'crafter-manifest.json'])(
        '%s tam yenileme',
        (p) => {
            expect(decideReload([w(p)]).full).toBe(true);
        },
    );

    it('full reload on deletes and mixed changes; the message carries rev', () => {
        expect(decideReload([{ path: 'assets/theme.css', kind: 'delete' }]).full).toBe(true);
        expect(reloadMessage(decideReload([w('assets/a.css'), w('snippets/x.liquid')]), 9)).toEqual({ type: 'reload', rev: 9 });
        expect(reloadMessage(decideReload([w('assets/a.css'), w('sections/x.liquid')]), 9)).toEqual({ type: 'update', rev: 9, css: ['assets/a.css'], sections: ['x'] });
        expect(reloadMessage(decideReload([]), 1)).toBeNull();
    });
});

describe('change batcher (100 ms debounce)', () => {
    afterEach(() => vi.useRealTimers());

    it('batches consecutive events into one flush; the last event for a file wins', async () => {
        vi.useFakeTimers();
        const flushed: any[] = [];
        const b = new ChangeBatcher(async (c) => void flushed.push(c), 100);
        b.add('a.css', 'write');
        await vi.advanceTimersByTimeAsync(60);
        b.add('b.liquid', 'write');
        b.add('a.css', 'delete');
        await vi.advanceTimersByTimeAsync(99);
        expect(flushed).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(flushed).toEqual([[{ path: 'a.css', kind: 'delete' }, { path: 'b.liquid', kind: 'write' }]]);
    });

    it('flushes are serial; events arriving during a flush go to the next one', async () => {
        let release!: () => void;
        const calls: string[][] = [];
        const b = new ChangeBatcher(async (c) => {
            calls.push(c.map((x) => x.path));
            if (calls.length === 1) await new Promise<void>((r) => (release = r));
        }, 1);
        b.add('a', 'write');
        await new Promise((r) => setTimeout(r, 10));
        b.add('b', 'write');
        await new Promise((r) => setTimeout(r, 10));
        expect(calls).toEqual([['a']]);
        release();
        await new Promise((r) => setTimeout(r, 10));
        expect(calls).toEqual([['a'], ['b']]);
    });
});
