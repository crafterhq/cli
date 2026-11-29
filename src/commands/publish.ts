import { Flags } from '@oclif/core';
import chalk from 'chalk';
import { CliError } from '../lib/errors';
import { marketplaceThemeFlag, ReviewCommand, versionJson, watchFlags } from '../marketplace/command';
import { manifestVersion, marketplaceApi, pickVersion } from '../marketplace/review';

/**
 * Marketplace submission (1.x compatible flags -t, -v, -m): the theme's current development files become a new
 * version that waits for review. Afterwards the review state is shown; --watch waits for the decision.
 * Making a theme live in your own store is "crafter theme publish".
 */
export default class Publish extends ReviewCommand<typeof Publish> {
    static description =
        'Submit a new version of your marketplace theme for review, then show its review status. ' +
        'With --watch, waits for the decision; exit codes: 0 approved, 10 pending, 11 rejected, 12 changes requested. ' +
        'To make a theme live in your own store, use "crafter theme publish".';
    static examples = ['<%= config.bin %> publish --version 1.2.0 --message "New header"', '<%= config.bin %> publish -v 1.2.0 --watch --json --no-interactive'];
    static flags = {
        theme: marketplaceThemeFlag,
        version: Flags.string({ char: 'v', description: 'Version to submit (default: themeVersion in crafter-manifest.json)' }),
        message: Flags.string({ char: 'm', description: 'Release notes shown to the reviewer' }),
        ...watchFlags,
    };

    async run() {
        const themeId = await this.marketplaceThemeId();
        const version = await this.resolveVersion();
        const releaseNotes = this.flags.message?.trim() || undefined;

        const spinner = this.spinner(`Submitting ${version} for review...`).start();
        try {
            await marketplaceApi.submit(await this.api(), themeId, version, releaseNotes);
            spinner.succeed(chalk.green(`Submitted ${version} for review.`));
        } catch (e) {
            spinner.fail();
            throw e;
        }

        let theme = await this.fetchTheme(themeId);
        let submitted = pickVersion(theme, version);
        let timedOut = false;
        if (this.flags.watch && submitted.state === 'pending') {
            ({ theme, version: submitted, timedOut } = await this.watch(themeId, { theme, version: submitted }));
        }
        this.printVersion(theme, submitted);
        if (timedOut) this.log(chalk.yellow(`Stopped waiting after ${this.flags.timeout} minutes; the review is still pending.`));
        // Without --watch a successful submission is a success even though the review is still pending
        const exitCode = this.flags.watch ? this.exitWith(submitted.state) : 0;
        return { submitted: true, theme: { id: theme.id, name: theme.name }, ...versionJson(submitted), timedOut, exitCode };
    }

    private async resolveVersion(): Promise<string> {
        const fromFlag = this.flags.version?.trim();
        if (fromFlag) return fromFlag;
        const fromManifest = await manifestVersion(this.projectDir);
        if (this.interactive) {
            const { input } = await import('@inquirer/prompts');
            const answer = await input({ message: 'Version to submit (for example 1.0.1):', default: fromManifest, validate: (v) => v.trim().length > 0 || 'A version is required.' });
            return answer.trim();
        }
        if (fromManifest) return fromManifest;
        throw new CliError('version_required', 'A version is required. Pass --version <x.y.z> or set "themeVersion" in crafter-manifest.json.');
    }
}
