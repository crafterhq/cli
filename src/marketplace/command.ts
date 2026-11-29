import { Command, Flags } from '@oclif/core';
import chalk from 'chalk';
import { BaseCommand } from '../base-command';
import {
    defaultSleep,
    marketplaceApi,
    MarketplaceThemeInfo,
    ReviewState,
    reviewExitCode,
    resolveMarketplaceThemeId,
    stateLabel,
    ThemeVersionInfo,
    watchReview,
    WatchResult,
} from './review';

export const marketplaceThemeFlag = Flags.string({ char: 't', description: 'Marketplace theme id (default: marketplaceThemeId in crafter-manifest.json)' });

export const watchFlags = {
    watch: Flags.boolean({ char: 'w', description: 'Wait until the review is decided (polls with increasing intervals)' }),
    interval: Flags.integer({ min: 1, default: 10, description: 'First polling interval in seconds for --watch (grows up to 2 minutes)' }),
    timeout: Flags.integer({ min: 1, default: 60, description: 'Give up --watch after this many minutes (exit code 10 if still pending)' }),
};

/** Shared helpers for publish (marketplace submission), versions and status */
export abstract class ReviewCommand<T extends typeof Command> extends BaseCommand<T> {
    /** Replaceable in tests */
    protected sleep: (ms: number) => Promise<void> = defaultSleep;

    protected async marketplaceThemeId(): Promise<string> {
        return resolveMarketplaceThemeId(this.projectDir, (this.flags as any).theme);
    }

    protected async fetchTheme(themeId: string): Promise<MarketplaceThemeInfo> {
        return marketplaceApi.getTheme(await this.api(), themeId);
    }

    /** Sets the process exit code from the review state (CI); the JSON or text output is still printed */
    protected exitWith(state: ReviewState): number {
        const code = reviewExitCode(state);
        if (code !== 0) process.exitCode = code;
        return code;
    }

    protected async watch(themeId: string, known: { theme: MarketplaceThemeInfo; version: ThemeVersionInfo }): Promise<WatchResult> {
        const version = known.version.version;
        const flags = this.flags as any;
        const spinner = this.spinner(`Waiting for the review of ${version}...`).start();
        try {
            const result = await watchReview(() => this.fetchTheme(themeId), version, {
                initialDelayMs: (flags.interval ?? 10) * 1000,
                timeoutMs: (flags.timeout ?? 60) * 60_000,
                sleep: this.sleep,
                known,
                onPoll: ({ nextDelayMs, error }) => {
                    const wait = `next check in ${Math.round(nextDelayMs / 1000)}s`;
                    spinner.text = error ? `Could not read the review status (${(error as any)?.message ?? error}); ${wait}` : `Still pending review; ${wait}`;
                },
            });
            spinner.stop();
            return result;
        } catch (e) {
            spinner.fail();
            throw e;
        }
    }

    protected colorState(state: ReviewState): string {
        const label = stateLabel(state);
        switch (state) {
            case 'approved':
                return chalk.green(label);
            case 'rejected':
                return chalk.red(label);
            case 'changes_requested':
                return chalk.yellow(label);
            case 'pending':
                return chalk.cyan(label);
            default:
                return chalk.dim(label);
        }
    }

    protected printVersion(theme: MarketplaceThemeInfo, v: ThemeVersionInfo): void {
        this.log(`${chalk.bold(theme.name)} ${v.version}: ${this.colorState(v.state)}`);
        if (v.submittedAt) this.log(chalk.dim(`  Submitted: ${formatDate(v.submittedAt)}`));
        if (v.reviewedAt) this.log(chalk.dim(`  Reviewed:  ${formatDate(v.reviewedAt)}`));
        if (v.releaseNotes) this.log(chalk.dim(`  Release notes: ${v.releaseNotes}`));
        if (v.comments.length > 0) {
            this.log('  Reviewer comments:');
            for (const c of v.comments) this.log(`  > ${c.body.split('\n').join('\n  > ')}`);
        }
        const hint = nextStep(v.state);
        if (hint) this.log(chalk.dim(`  ${hint}`));
    }
}

export function formatDate(iso: string | null): string {
    if (!iso) return '-';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '-' : d.toLocaleString();
}

function nextStep(state: ReviewState): string | null {
    switch (state) {
        case 'pending':
            return 'The review is not finished yet. Run "crafter status --watch" to wait for the decision.';
        case 'rejected':
        case 'changes_requested':
            return 'Fix the issues above and submit a new version with "crafter publish --version <x.y.z>".';
        default:
            return null;
    }
}

/** JSON shape shared by publish, status and versions */
export function versionJson(v: ThemeVersionInfo) {
    return {
        version: v.version,
        state: v.state,
        serverStatus: v.serverStatus,
        releaseNotes: v.releaseNotes,
        submittedAt: v.submittedAt,
        reviewedAt: v.reviewedAt,
        comments: v.comments,
    };
}
