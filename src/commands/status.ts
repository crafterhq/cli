import { Args } from '@oclif/core';
import chalk from 'chalk';
import { marketplaceThemeFlag, ReviewCommand, versionJson, watchFlags } from '../marketplace/command';
import { pickVersion } from '../marketplace/review';

export default class Status extends ReviewCommand<typeof Status> {
    static description =
        'Show the marketplace review status and reviewer comments of a theme version (default: the newest submission). ' +
        'Exit codes: 0 approved, 10 pending, 11 rejected, 12 changes requested, 13 unknown status.';
    static examples = ['<%= config.bin %> status', '<%= config.bin %> status 1.2.0 --watch --json'];
    static args = { version: Args.string({ description: 'Version to show (default: the newest submission)' }) };
    static flags = { theme: marketplaceThemeFlag, ...watchFlags };

    async run() {
        const themeId = await this.marketplaceThemeId();
        let theme = await this.fetchTheme(themeId);
        let version = pickVersion(theme, this.args.version);
        let timedOut = false;
        if (this.flags.watch && version.state === 'pending') {
            const result = await this.watch(themeId, { theme, version });
            ({ theme, version, timedOut } = result);
        }
        this.printVersion(theme, version);
        if (timedOut) this.log(chalk.yellow(`Stopped waiting after ${this.flags.timeout} minutes; the review is still pending.`));
        const exitCode = this.exitWith(version.state);
        return { theme: { id: theme.id, name: theme.name }, ...versionJson(version), timedOut, exitCode };
    }
}
