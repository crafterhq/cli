import chalk from 'chalk';
import Table from 'cli-table3';
import { formatDate, marketplaceThemeFlag, ReviewCommand, versionJson } from '../marketplace/command';

export default class Versions extends ReviewCommand<typeof Versions> {
    static description = 'List the submitted marketplace versions of a theme with their review status, dates and reviewer comments.';
    static examples = ['<%= config.bin %> versions', '<%= config.bin %> versions --theme <id> --json'];
    static flags = { theme: marketplaceThemeFlag };

    async run() {
        const theme = await this.fetchTheme(await this.marketplaceThemeId());
        if (theme.versions.length === 0) {
            this.log(`"${theme.name}" has no submitted versions yet. Submit one with "crafter publish --version <x.y.z>".`);
        } else {
            const table = new Table({
                head: ['Version', 'Status', 'Submitted', 'Reviewed', 'Comments'].map((h) => chalk.cyan(h)),
                colWidths: [null, null, null, null, 50] as any,
                wordWrap: true,
            });
            for (const v of theme.versions) {
                const live = v.version === theme.latestPublishedVersion ? chalk.green(' (live)') : '';
                table.push([v.version + live, this.colorState(v.state), formatDate(v.submittedAt), formatDate(v.reviewedAt), v.comments.map((c) => c.body).join('\n') || chalk.dim('-')]);
            }
            this.log(chalk.bold(theme.name));
            this.log(table.toString());
        }
        return {
            theme: { id: theme.id, name: theme.name, status: theme.status, latestPublishedVersion: theme.latestPublishedVersion },
            versions: theme.versions.map(versionJson),
        };
    }
}
