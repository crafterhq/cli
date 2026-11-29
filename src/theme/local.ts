import chalk from 'chalk';
import { m } from '../lib/i18n';
import { ResolvedEnvironment } from '../project/config';
import { buildIgnoreMatcher, collectThemeFiles, createPathFilter, formatSkippedFiles, IgnoreMatcher, SkippedFile } from '../utils/ignore';

export interface LocalSelection {
    files: string[];
    skipped: SkippedFile[];
    ignore: IgnoreMatcher;
    only: string[];
    filter: (key: string) => boolean;
}

/** Local theme files: .crafterignore + the environment's ignore + --ignore, then --only (or the environment's only) */
export async function selectLocalFiles(
    projectDir: string,
    env: ResolvedEnvironment,
    flags: { only?: string[]; ignore?: string[] },
    opts: { includeManifest: boolean },
): Promise<LocalSelection> {
    const ignore = buildIgnoreMatcher(projectDir, [...env.ignore, ...(flags.ignore ?? [])]);
    const only = flags.only && flags.only.length > 0 ? flags.only : env.only;
    const filter = createPathFilter({ only, ignore });
    const { files, skipped } = await collectThemeFiles(projectDir, { ignore, includeLocalOnly: opts.includeManifest });
    return { files: files.filter(filter), skipped: skipped.filter((s) => filter(s.key)), ignore, only, filter };
}

/** Whether a path is safe to write to the local file system (pull): relative, no `..`/empty segments, no hidden segments */
export function isSafeRelativeKey(key: string): boolean {
    if (!key || key.length > 512 || key.startsWith('/') || /^[a-zA-Z]:/.test(key) || /[\u0000-\u001f\u007f\\%]/.test(key)) return false;
    return key.split('/').every((p) => p !== '' && p !== '.' && p !== '..' && !p.startsWith('.'));
}

export function skippedLines(skipped: SkippedFile[]): string[] {
    if (skipped.length === 0) return [];
    return [chalk.yellow(m(`${skipped.length} dosya gönderilmedi:`, `${skipped.length} file(s) not sent:`)), ...formatSkippedFiles(skipped).map((l) => chalk.yellow(l))];
}
