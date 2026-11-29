import { Command } from '@oclif/core';
import chalk from 'chalk';
import { m } from '../lib/i18n';
import ora from 'ora';
import * as path from 'path';
import * as fs from 'fs-extra';
import { createZipArchive, addThemeFiles } from '../utils/zip';
import { buildIgnoreMatcher, collectThemeFiles, formatSkippedFiles } from '../utils/ignore';

/** 1.x command: works with a warning for one major version; to be replaced by `crafter theme package` */
export default class Pack extends Command {
    static description = 'KULLANIMDAN KALKTI / DEPRECATED: Temayı .zip dosyası haline getirir / Packs the theme into a .zip file.';

    async run() {
        this.warn('"crafter pack" kullanımdan kalktı; yerini "crafter theme package" alacak. / "crafter pack" is deprecated and will be replaced by "crafter theme package".');
        const projectDir = process.cwd();
        const zipFileName = 'theme.zip';
        const zipFilePath = path.join(projectDir, zipFileName);

        const spinner = ora(m('Tema paketi oluşturuluyor...', 'Creating the theme package...')).start();

        try {
            // Delete existing zip if any
            if (fs.existsSync(zipFilePath)) {
                await fs.remove(zipFilePath);
            }

            const { files, skipped } = await collectThemeFiles(projectDir, {
                includeLocalOnly: true,
                ignore: buildIgnoreMatcher(projectDir),
                // Marketplace package: the store page (listing/, CHANGELOG.md) is always included (#550)
                includeListing: true,
            });
            if (skipped.length > 0) {
                spinner.stop();
                this.log(chalk.yellow(`${skipped.length} dosya pakete eklenmedi / ${skipped.length} file(s) left out of the package:`));
                formatSkippedFiles(skipped).forEach((l) => this.log(chalk.yellow(l)));
                spinner.start();
            }

            const output = fs.createWriteStream(zipFilePath);
            const archive = createZipArchive({
                zlib: { level: 9 } // Sets the compression level.
            });

            return new Promise<void>((resolve, reject) => {
                output.on('close', () => {
                    spinner.succeed(chalk.green(m(`Başarılı! Tema paketi oluşturuldu: ${zipFileName} (${archive.pointer()} byte)`, `Done! Theme package created: ${zipFileName} (${archive.pointer()} bytes)`)));
                    resolve();
                });

                archive.on('warning', (err: any) => {
                    if (err.code === 'ENOENT') {
                        spinner.warn(chalk.yellow(err.message));
                    } else {
                        reject(err);
                    }
                });

                archive.on('error', (err: any) => {
                    reject(err);
                });

                archive.pipe(output);

                // Same shared ignore list as dev/push and the watcher; crafter-manifest.json is included in the package
                addThemeFiles(archive, projectDir, files);

                archive.finalize();
            });

        } catch (error: any) {
            spinner.fail(chalk.red(m('Paketleme işlemi başarısız oldu.', 'Packaging failed.')));
            this.error(error.message);
        }
    }
}
