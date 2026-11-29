import { Flags } from '@oclif/core';
import chalk from 'chalk';
import * as path from 'path';
import * as fs from 'fs-extra';
import { BaseCommand } from '../../base-command';
import { ListingPreview, previewListing, previewPage } from '../../marketplace/listing';

/**
 * `crafter listing preview` (#550): renders listing/<locale>.md with the marketplace renderer and lists the problems
 * before you submit. Exit code 1 when the server reports errors (front matter, links, images).
 */
export default class ListingPreviewCommand extends BaseCommand<typeof ListingPreviewCommand> {
    static description =
        'Preview the marketplace store page from listing/<locale>.md with the same renderer the marketplace uses, ' +
        'and list front matter, link and image problems before you submit. Use --out to write an HTML file you can open.';

    static examples = [
        '<%= config.bin %> listing preview',
        '<%= config.bin %> listing preview --locale tr --out listing-tr.html',
        '<%= config.bin %> listing preview --json',
    ];

    static flags = {
        locale: Flags.string({ char: 'l', default: 'en', description: 'Listing language (file listing/<locale>.md)' }),
        out: Flags.string({ char: 'o', description: 'Write the rendered page to this HTML file' }),
    };

    async run(): Promise<ListingPreview & { out: string | null }> {
        const locale = (this.flags.locale ?? 'en').trim();
        const spinner = this.spinner(`Rendering listing/${locale}.md...`).start();
        let preview: ListingPreview;
        try {
            preview = await previewListing(await this.api(), this.projectDir, locale);
            spinner.stop();
        } catch (e) {
            spinner.fail();
            throw e;
        }

        let out: string | null = null;
        if (this.flags.out) {
            out = path.resolve(this.projectDir, this.flags.out);
            await fs.writeFile(out, previewPage(preview), 'utf8');
        }

        if (!this.jsonEnabled()) {
            const fm = preview.frontMatter;
            this.log(chalk.bold(preview.file));
            this.log(`  Tagline:    ${fm.tagline ?? chalk.dim('(none)')}`);
            this.log(`  Games:      ${fm.games.join(', ') || chalk.dim('-')}`);
            this.log(`  Categories: ${fm.categories.join(', ') || chalk.dim('-')}`);
            if (fm.features.length) this.log(`  Features:   ${fm.features.join(' · ')}`);
            this.log(`  Screenshots: ${preview.screenshots.length}${preview.screenshots[0] ? ` (cover: ${preview.screenshots[0]})` : ''}`);
            for (const e of preview.errors) this.log(`  ${chalk.red('error')}   ${e.path}: ${e.message}`);
            for (const w of preview.warnings) this.log(`  ${chalk.yellow('warning')} ${w.path}: ${w.message}`);
            if (!preview.errors.length && !preview.warnings.length) this.log(chalk.green('  No problems found.'));
            if (out) this.log(chalk.dim(`  Preview written to ${out}`));
            this.log(chalk.dim('  The marketplace runs more checks on submission (section order, ad rules, screenshot sizes).'));
        }
        if (preview.errors.length) process.exitCode = 1;
        return { ...preview, out };
    }
}
