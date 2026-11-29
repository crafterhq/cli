import { afterEach, describe, expect, it } from 'vitest';
import * as path from 'path';
import * as fs from 'fs-extra';
import { runThemeCheck } from '../src/theme/check';
import { absoluteHost, findSecurityIssues } from '../src/theme/check/security';
import { scaffoldTheme, STARTER_TEMPLATES } from '../src/theme/scaffold';
import { makeTempDir } from './helpers';

const dirs: string[] = [];
afterEach(async () => {
    while (dirs.length) await fs.remove(dirs.pop() as string);
});

async function starterCopy(): Promise<string> {
    const root = await makeTempDir();
    dirs.push(root);
    await scaffoldTheme(STARTER_TEMPLATES.v2, root);
    return root;
}

const codes = (hits: { code: string }[]) => hits.map((h) => h.code);

describe('theme check: security and size (#253)', () => {
    it('absoluteHost resolves only absolute, static URLs', () => {
        expect(absoluteHost('https://cdn.jsdelivr.net/npm/x.js')).toBe('cdn.jsdelivr.net');
        expect(absoluteHost('//evil.example/x.js')).toBe('evil.example');
        expect(absoluteHost('/api/cart')).toBeNull();
        expect(absoluteHost("{{ 'app.js' | asset_url }}")).toBeNull();
        expect(absoluteHost('https://{{ shop.domain }}/x')).toBeNull();
    });

    it('allowed CDNs and Crafter domains pass; other script sources warn', () => {
        const liquid = [
            '<script src="https://cdn.jsdelivr.net/npm/swiper@11/swiper.min.js"></script>',
            '<script src="https://assets.crafter.net.tr/x.js"></script>',
            "<script src=\"{{ 'theme.js' | asset_url }}\" defer></script>",
            '<script async src="https://tracker.example.com/t.js"></script>',
        ].join('\n');
        const hits = findSecurityIssues('layout/theme.liquid', liquid);
        expect(hits).toEqual([{ code: 'script_untrusted_source', severity: 'warning', line: 4, detail: 'tracker.example.com' }]);
        expect(codes(findSecurityIssues('assets/a.js', "import('https://esm.sh/x');\ns.src = 'https://cdnjs.cloudflare.com/a.js';"))).toEqual(['script_untrusted_source']);
    });

    it('requests outside Crafter warn; relative and Crafter URLs pass', () => {
        const js = [
            "fetch('/cart/add');",
            "fetch('https://api.crafter.net.tr/website/x');",
            "fetch('https://collector.example.io/c', { method: 'POST' });",
            "navigator.sendBeacon('https://beacon.example.io', data);",
            "xhr.open('POST', 'https://x.example.org/p');",
            "new WebSocket('wss://ws.example.org');",
        ].join('\n');
        const hits = findSecurityIssues('assets/theme.js', js);
        expect(hits.map((h) => `${h.line}:${h.detail}`)).toEqual(['3:collector.example.io', '4:beacon.example.io', '5:x.example.org', '6:ws.example.org']);
        expect(codes(findSecurityIssues('sections/form.liquid', '<form action="https://forms.example.com/submit" method="post">'))).toEqual(['external_request']);
    });

    it('embedded keys are errors; the value is not written to the message', () => {
        const pat = 'crft_pat_' + 'A'.repeat(24);
        const hits = findSecurityIssues('assets/theme.js', `const t = '${pat}';\n// -----BEGIN PRIVATE KEY-----`);
        expect(hits.map((h) => `${h.code}:${h.severity}:${h.line}`)).toEqual(['secret_embedded:error:1', 'secret_embedded:error:2']);
        expect(JSON.stringify(hits)).not.toContain(pat);
        expect(findSecurityIssues('config/settings_data.json', `{"k":"sk_live_${'x'.repeat(24)}"}`)[0].code).toBe('secret_embedded');
    });

    it('runThemeCheck: reports a large asset, a key in CSS and a script source; the starter theme stays clean', async () => {
        const root = await starterCopy();
        expect((await runThemeCheck(root)).offenses.filter((o) => o.severity !== 'info')).toEqual([]);
        await fs.writeFile(path.join(root, 'assets/hero.png'), Buffer.alloc(1024 * 1024 + 10));
        await fs.writeFile(path.join(root, 'assets/extra.css'), `/* AKIA${'A'.repeat(16)} */`);
        const layout = path.join(root, 'layout/theme.liquid');
        await fs.writeFile(layout, (await fs.readFile(layout, 'utf8')).replace('</head>', '<script src="https://evil.example/x.js"></script></head>'));
        const result = await runThemeCheck(root);
        const found = result.offenses.map((o) => `${o.file}:${o.code}:${o.severity}`);
        expect(found).toEqual(
            expect.arrayContaining(['assets/hero.png:asset_too_large:warning', 'assets/extra.css:secret_embedded:error', 'layout/theme.liquid:script_untrusted_source:warning']),
        );
    });
});
