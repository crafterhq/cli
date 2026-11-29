import * as path from 'path';
import * as fs from 'fs-extra';

/** Starter templates shipped with the CLI package (package.json "files": /templates) */
export const STARTER_TEMPLATES = { v2: 'starter-v2', games: 'starter-games', digital: 'starter-digital' } as const;

export type StarterTemplate = (typeof STARTER_TEMPLATES)[keyof typeof STARTER_TEMPLATES];

/**
 * A starter can be an overlay on another starter (#510): `starter.json` in the template folder names the base
 * (`extends`), the base files the overlay drops (`remove`) and patches for `theme_info` and the manifest. The overlay's
 * own files replace the base files; `locales/*.json` are deep-merged so an overlay only adds its own keys.
 * Both starters (games, digital) share one core (starter-v2) this way instead of copying it.
 */
export const OVERLAY_FILE = 'starter.json';

interface StarterOverlay {
    extends: string;
    remove?: string[];
    themeInfo?: Record<string, unknown>;
    manifest?: Record<string, unknown>;
}

export function templatesRoot(): string {
    // src/theme and dist/theme are at the same depth: the package root is two folders up
    return path.resolve(__dirname, '..', '..', 'templates');
}

export async function isEmptyDir(dir: string): Promise<boolean> {
    if (!(await fs.pathExists(dir))) return true;
    const entries = (await fs.readdir(dir)).filter((e) => e !== '.DS_Store' && e !== '.git');
    return entries.length === 0;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Deep merge for locale files: objects merge, other values from `patch` win */
export function mergeLocale(base: unknown, patch: unknown): unknown {
    if (!isPlainObject(base) || !isPlainObject(patch)) return patch;
    const out: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(patch)) out[key] = key in out ? mergeLocale(out[key], value) : value;
    return out;
}

async function readOverlay(source: string): Promise<StarterOverlay | null> {
    const file = path.join(source, OVERLAY_FILE);
    if (!(await fs.pathExists(file))) return null;
    const overlay = await fs.readJson(file);
    if (!isPlainObject(overlay) || typeof overlay.extends !== 'string') throw new Error(`invalid ${OVERLAY_FILE} in ${source}`);
    return overlay as unknown as StarterOverlay;
}

async function listFiles(root: string): Promise<string[]> {
    const files: string[] = [];
    const walk = async (dir: string) => {
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
            const abs = path.join(dir, entry.name);
            if (entry.isDirectory()) await walk(abs);
            else files.push(path.relative(root, abs).split(path.sep).join('/'));
        }
    };
    await walk(root);
    return files.sort();
}

/** Copies a template (and, for an overlay, its base first) into `target` */
async function copyTemplate(template: string, target: string, seen: Set<string>): Promise<void> {
    if (seen.has(template)) throw new Error(`template extends itself: ${template}`);
    seen.add(template);
    const source = path.join(templatesRoot(), template);
    if (!(await fs.pathExists(source))) throw new Error(`template not found: ${template}`);
    const overlay = await readOverlay(source);
    if (!overlay) {
        await fs.copy(source, target, { overwrite: true, errorOnExist: false });
        return;
    }

    await copyTemplate(overlay.extends, target, seen);
    for (const rel of overlay.remove ?? []) {
        const abs = path.resolve(target, rel);
        if (!abs.startsWith(path.resolve(target) + path.sep)) throw new Error(`invalid remove path in ${template}: ${rel}`);
        await fs.remove(abs);
    }
    for (const rel of await listFiles(source)) {
        if (rel === OVERLAY_FILE) continue;
        const from = path.join(source, rel);
        const to = path.join(target, rel);
        if (/^locales\/[^/]+\.json$/.test(rel) && (await fs.pathExists(to))) {
            const merged = mergeLocale(await fs.readJson(to), await fs.readJson(from));
            await fs.writeFile(to, JSON.stringify(merged, null, 2) + '\n');
        } else {
            await fs.copy(from, to, { overwrite: true, errorOnExist: false });
        }
    }
    if (overlay.themeInfo) await patchThemeInfo(target, overlay.themeInfo);
    if (overlay.manifest) await patchManifest(target, overlay.manifest);
}

/** The theme name and version live in config/settings_schema.json → theme_info */
async function patchThemeInfo(target: string, patch: Record<string, unknown>): Promise<void> {
    const schemaPath = path.join(target, 'config', 'settings_schema.json');
    if (!(await fs.pathExists(schemaPath))) return;
    const schema = await fs.readJson(schemaPath);
    const info = Array.isArray(schema) ? schema.find((g: any) => g?.name === 'theme_info') : undefined;
    if (!info) return;
    Object.assign(info, patch);
    await fs.writeFile(schemaPath, JSON.stringify(schema, null, 2) + '\n');
}

/** crafter-manifest.json is optional (kept for the older engine); patched only when present */
async function patchManifest(target: string, patch: Record<string, unknown>): Promise<void> {
    const manifestPath = path.join(target, 'crafter-manifest.json');
    if (!(await fs.pathExists(manifestPath))) return;
    const manifest = await fs.readJson(manifestPath);
    await fs.writeJson(manifestPath, mergeLocale(manifest, patch), { spaces: 2 });
}

/** Copies the template into the target folder; renames the theme when `name` is given. Returns the copied relative paths. */
export async function scaffoldTheme(template: string, target: string, opts: { name?: string } = {}): Promise<string[]> {
    await fs.ensureDir(target);
    await copyTemplate(template, target, new Set());
    if (opts.name) {
        await patchThemeInfo(target, { theme_name: opts.name });
        await patchManifest(target, { name: opts.name });
    }
    return listFiles(target);
}
