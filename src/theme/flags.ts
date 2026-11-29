import { Flags } from '@oclif/core';
import { m } from '../lib/i18n';

export const storeFlag = Flags.string({ char: 's', description: m('Mağaza kimliği (varsayılan: ortam ya da "crafter switch")', 'Store id (default: environment or "crafter switch")') });
export const themeFlag = Flags.string({ char: 't', description: m('Tema: kimlik, ad, "live" ya da "development"', 'Theme: id, name, "live" or "development"') });
export const forceFlag = Flags.boolean({ char: 'f', description: m('Onay sorma (--no-interactive modda onay yerine)', 'Skip confirmation (required instead of a prompt with --no-interactive)') });
