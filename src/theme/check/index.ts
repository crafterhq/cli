import * as path from 'path';
import * as fs from 'fs-extra';
import { Liquid, Tag, TypeGuards, type TagToken, type TopLevelToken } from 'liquidjs';
import { m } from '../../lib/i18n';
import { buildIgnoreMatcher, collectThemeFiles, describeSkipReason } from '../../utils/ignore';
import { findHardcodedTextInJs, findHardcodedTextInLiquid, type HardcodedText } from './hardcoded-text';
import { HTML_SETTING_TYPES, findOutputEscapeIssues, type OutputEscapeHit } from './output-escape';
import { findSdkUsageInJs, findSdkUsageInLiquid, type SdkUsageHit } from './sdk-usage';
import { ASSET_SIZE_WARNING_BYTES, THEME_SIZE_WARNING_BYTES, findSecurityIssues, type SecurityHit } from './security';
import {
    GLOBAL_SETTING_TYPES,
    INFO_SETTING_TYPES,
    INSTANCE_ID_PATTERN,
    SCHEMA_BLOCK,
    SECTION_SETTING_TYPES,
    TEMPLATE_NAME_PATTERN,
    WRAPPER_TAGS,
    isPlainObject,
    isValidSettingValue,
    validateSectionList,
    type SectionSchema,
    type SettingSchema,
} from './section-schema';

/**
 * `crafter theme check`: validates theme files without sending them to the server.
 * The rules follow the same contract as the storefront's v2 engine (#225) and the editor API's validation;
 * rule codes are listed in the README table.
 */

/** info: informational note; never affects the exit code or --fail-level */
export type Severity = 'error' | 'warning' | 'info';

export interface Offense {
    severity: Severity;
    code: string;
    file: string;
    line?: number;
    message: string;
}

export interface CheckResult {
    offenses: Offense[];
    files: number;
    /** 2: theme with JSON templates (section-based), 1: legacy theme with .liquid templates only */
    themeVersion: number;
}

/** Filters registered by the storefront (engine.ts); `t` and `locale_url` come from the locale engine (#427) */
const ENGINE_FILTERS = ['asset_url', 'lexical_html', 'markdown', 'lexical_text', 't', 'locale_url', 'money', 'money_with_currency', 'money_without_currency', 'store_money'];

type Locale = Record<string, unknown>;

function lineOf(source: string, index: number): number {
    return source.slice(0, index).split('\n').length;
}

function lookup(locale: Locale | undefined, key: string): unknown {
    return key.split('.').reduce<unknown>((acc, part) => (isPlainObject(acc) ? acc[part] : undefined), locale);
}

function flattenKeys(value: unknown, prefix = ''): string[] {
    if (!isPlainObject(value)) return prefix ? [prefix] : [];
    return Object.entries(value).flatMap(([key, child]) => flattenKeys(child, prefix ? `${prefix}.${key}` : key));
}

/** Parse-only engine: knows the storefront's v2 tags and filters, does not render */
function buildParser(): Liquid {
    const engine = new Liquid({ strictFilters: true, outputEscape: 'escape' });
    engine.registerTag(
        'schema',
        class extends Tag {
            constructor(token: TagToken, remainTokens: TopLevelToken[], liquid: Liquid) {
                super(token, remainTokens, liquid);
                while (remainTokens.length) {
                    const next = remainTokens.shift();
                    if (TypeGuards.isTagToken(next) && next.name === 'endschema') return;
                }
                throw new Error('{% schema %} kapatılmamış / not closed');
            }
            *render(): Generator<unknown, void, unknown> {}
        },
    );
    for (const name of ['section', 'sections', 'crafter_badge']) {
        engine.registerTag(
            name,
            class extends Tag {
                *render(): Generator<unknown, void, unknown> {}
            },
        );
    }
    for (const name of ENGINE_FILTERS) engine.registerFilter(name, (v: unknown) => v);
    return engine;
}

export async function runThemeCheck(projectDir: string): Promise<CheckResult> {
    const offenses: Offense[] = [];
    const add = (severity: Severity, code: string, file: string, message: string, line?: number) =>
        offenses.push({ severity, code, file, message, ...(line ? { line } : {}) });

    const { files, skipped } = await collectThemeFiles(projectDir, { ignore: buildIgnoreMatcher(projectDir), includeLocalOnly: true });
    for (const s of skipped) add('warning', 'file_skipped', s.key, describeSkipReason(s.reason));

    const sources = new Map<string, string>();
    for (const key of files) {
        if (key.endsWith('.liquid') || key.endsWith('.json') || /^assets\/.+\.js$/.test(key)) sources.set(key, await fs.readFile(path.join(projectDir, key), 'utf8'));
    }
    const has = (key: string) => files.includes(key);

    // Security and size (#253): secret keys, untrusted script sources, requests outside Crafter, large assets
    const SECURITY_MESSAGES: Record<SecurityHit['code'], (detail: string) => [string, string]> = {
        secret_embedded: (kind) => [
            `Temada gizli anahtar var (${kind}). Tema dosyaları ziyaretçilere açıktır; anahtarı kaldırın ve hemen iptal edip yenileyin.`,
            `The theme contains a secret (${kind}). Theme files are public; remove it and revoke/rotate it right away.`,
        ],
        script_untrusted_source: (host) => [
            `Script izinli olmayan bir kaynaktan yükleniyor: ${host}. Dosyayı assets/ altına koyun ya da cdnjs.cloudflare.com, cdn.jsdelivr.net, unpkg.com kullanın.`,
            `A script is loaded from a source that is not allowed: ${host}. Put the file under assets/ or use cdnjs.cloudflare.com, cdn.jsdelivr.net or unpkg.com.`,
        ],
        external_request: (host) => [
            `Crafter dışı bir adrese veri gönderiliyor: ${host}. Marketplace incelemesinde gerekçesi sorulur; müşteri verisi gönderilmemeli.`,
            `Data is sent to a non-Crafter address: ${host}. Marketplace review asks for a reason; customer data must not be sent.`,
        ],
    };
    const addSecurity = (file: string, hit: SecurityHit) => add(hit.severity, hit.code, file, m(...SECURITY_MESSAGES[hit.code](hit.detail)), hit.line);
    let totalBytes = 0;
    for (const key of files) {
        const { size } = await fs.stat(path.join(projectDir, key));
        totalBytes += size;
        if (key.startsWith('assets/') && size > ASSET_SIZE_WARNING_BYTES) {
            const mb = (size / 1024 / 1024).toFixed(1);
            add('warning', 'asset_too_large', key, m(`Dosya ${mb} MB; sayfa yüklenmesini yavaşlatır (öneri: 1 MB altı, görselleri sıkıştırın).`, `File is ${mb} MB; it slows page loads (keep it under 1 MB, compress images).`));
        }
        if (key.endsWith('.css') || key.endsWith('.scss')) {
            for (const hit of findSecurityIssues(key, await fs.readFile(path.join(projectDir, key), 'utf8'))) addSecurity(key, hit);
        }
    }
    if (totalBytes > THEME_SIZE_WARNING_BYTES) {
        const mb = (totalBytes / 1024 / 1024).toFixed(1);
        add('warning', 'theme_too_large', '.', m(`Tema toplam ${mb} MB; ZIP yükleme sınırı 50 MB.`, `The theme is ${mb} MB in total; the ZIP upload limit is 50 MB.`));
    }
    for (const [file, source] of sources) for (const hit of findSecurityIssues(file, source)) addSecurity(file, hit);
    const addHardcodedText = (file: string, hit: HardcodedText) => {
        const [tr, en] =
            hit.kind === 'attribute' ? [`"${hit.attribute}" özniteliğinde çevrilmemiş metin`, `Untranslated text in the "${hit.attribute}" attribute`]
            : hit.kind === 'fallback' ? ['Çevrilmemiş Liquid yedek metni', 'Untranslated Liquid fallback text']
            : hit.kind === 'js' ? ['JS dosyasında çevrilmemiş metin', 'Untranslated text in a JS file']
            : ['Çevrilmemiş metin', 'Untranslated text'];
        const fix = hit.kind === 'js'
            ? m("metinleri layout'taki JSON bloğundan ya da data-* özniteliklerinden okuyun.", 'read strings from a JSON block in the layout or from data-* attributes.')
            : m("{{ 'anahtar' | t }} kullanın.", "use {{ 'key' | t }}.");
        add('warning', 'hardcoded_text', file, `${m(tr, en)} "${hit.text}"; ${fix}`, hit.line);
    };
    // SDK is mandatory in themes (#447): cart, checkout and money display go through window.Crafter
    const SDK_MESSAGES: Record<SdkUsageHit['code'], [string, string]> = {
        sdk_cart_storage: [
            "Sepet localStorage 'cart' ile doğrudan okunuyor/yazılıyor; Crafter.cart (get/add/update/remove) kullanın.",
            "The cart is read/written via localStorage 'cart' directly; use Crafter.cart (get/add/update/remove).",
        ],
        checkout_link_purpose: [
            "/checkout bağlantısında purpose yok (bakiye yüklemeye düşer); Crafter.checkout() ya da '/checkout?purpose=cart' kullanın.",
            "The /checkout link has no purpose (falls back to balance top-up); use Crafter.checkout() or '/checkout?purpose=cart'.",
        ],
        checkout_locale_url: [
            '/checkout dil önekiyle açılmaz (dili gelinen sayfadan okur); locale_url kullanmayın ya da Crafter.checkout() çağırın.',
            '/checkout does not work under a language prefix (it reads the language from the referring page); drop locale_url or call Crafter.checkout().',
        ],
        checkout_without_sdk: [
            "JS /checkout adresine kendisi gidiyor; Crafter.checkout() kullanın (doğru purpose ve önizleme parametreleri).",
            'JS navigates to /checkout itself; use Crafter.checkout() (correct purpose and preview parameters).',
        ],
        money_reimplemented: [
            'Para Intl ile elle biçimleniyor; Crafter.money.format() müşteri para birimi, kur ve sayfa diliyle biçimler.',
            'Money is formatted with Intl by hand; Crafter.money.format() uses the customer currency, rate and page language.',
        ],
    };
    const addSdkUsage = (file: string, hit: SdkUsageHit) => add(hit.severity, hit.code, file, m(...SDK_MESSAGES[hit.code]), hit.line);
    // Output escaping is on in v2 (#245): warn when an HTML field is printed without `| raw` or customer data with `| raw`
    const addOutputEscape = (file: string, hit: OutputEscapeHit) => {
        const [tr, en]: [string, string] =
            hit.code === 'raw_customer_data'
                ? [
                      `{{ ${hit.expression} | raw }} müşteri verisini kaçışsız basıyor (XSS); "| raw" kaldırın, HTML gerekiyorsa "| escape | newline_to_br | raw" gibi önce kaçışlayın.`,
                      `{{ ${hit.expression} | raw }} prints customer data unescaped (XSS); drop "| raw", or escape first (e.g. "| escape | newline_to_br | raw") if you need HTML.`,
                  ]
                : hit.kind === 'capture'
                  ? [
                        `{{ ${hit.expression} }} HTML içeren bir {% capture %} değişkeni; v2'de kaçışlanır. İçindeki değerler zaten kaçışlandıysa "| raw" ekleyin.`,
                        `{{ ${hit.expression} }} is a {% capture %} variable containing HTML; it is escaped in v2. Add "| raw" (values inside were already escaped).`,
                    ]
                : hit.kind === 'rich_text'
                  ? [
                        `{{ ${hit.expression} }} zengin metin (Lexical JSON); v2'de kaçışlanır ve ham JSON görünür. "| lexical_html" ile basın ("| raw" gerekmez; alan HTML ise "| raw").`,
                        `{{ ${hit.expression} }} is rich text (Lexical JSON); in v2 it is escaped and shows raw JSON. Print it with "| lexical_html" (no "| raw" needed; use "| raw" if the field holds HTML).`,
                    ]
                  : [
                        `{{ ${hit.expression} }} HTML içeren bir ayar; v2'de çıktı kaçışı açık olduğu için etiketler metin olarak görünür. "| raw" ekleyin.`,
                        `{{ ${hit.expression} }} is an HTML setting; output escaping is on in v2, so its tags show as text. Add "| raw".`,
                    ];
        add(hit.severity, hit.code, file, m(tr, en), hit.line);
    };

    // JSON files: syntax first
    const json = new Map<string, unknown>();
    for (const [key, source] of sources) {
        if (!key.endsWith('.json')) continue;
        try {
            json.set(key, JSON.parse(source));
        } catch (error: any) {
            add('error', 'json_invalid', key, m(`Geçersiz JSON: ${error?.message}`, `Invalid JSON: ${error?.message}`));
        }
    }

    // Theme version is inferred from the template files, as in Shopify. With a JSON template or section group it is
    // section-based (v2), otherwise a legacy .liquid-template theme (v1). crafter-manifest.json is not required.
    const hasJsonTemplates = files.some((f) => /^templates\/.+\.json$/.test(f) || /^sections\/[^/]+\.json$/.test(f));
    const themeVersion: number = hasJsonTemplates ? 2 : 1;

    // Layout
    const layout = sources.get('layout/theme.liquid');
    if (layout === undefined) {
        add('error', 'layout_missing', 'layout/theme.liquid', m('layout/theme.liquid yok.', 'layout/theme.liquid is missing.'));
    } else {
        if (!/content_for_layout/.test(layout)) add('error', 'layout_content_missing', 'layout/theme.liquid', m('{{ content_for_layout }} yok; sayfa içeriği çizilmez.', '{{ content_for_layout }} is missing; page content will not render.'));
        if (!/content_for_header/.test(layout)) add('warning', 'layout_header_missing', 'layout/theme.liquid', m('{{ content_for_header }} yok; başlık, SEO ve önizleme betikleri eklenmez.', '{{ content_for_header }} is missing; title, SEO and preview scripts are not added.'));
    }

    // Order-completed page (#465): the template is optional; without it the platform default section renders inside the theme layout
    if (themeVersion === 2 && !has('templates/order-complete.json') && !has('templates/order-complete.liquid')) {
        add(
            'info',
            'order_complete_default',
            'templates/order-complete.json',
            m(
                'templates/order-complete.json yok; sipariş tamamlandı sayfasında platformun varsayılan sayfası kullanılacak (order_result nesnesiyle kendi tasarımınızı ekleyebilirsiniz).',
                'templates/order-complete.json is missing; the order complete page will use the platform default (add your own design with the order_result object).',
            ),
        );
    }

    // Locales
    const localeFiles = files.filter((f) => /^locales\/[^/]+\.json$/.test(f));
    const storefrontLocales = localeFiles.filter((f) => !f.endsWith('.schema.json'));
    const schemaLocales = localeFiles.filter((f) => f.endsWith('.schema.json'));
    const defaultLocaleFile = storefrontLocales.find((f) => f.endsWith('.default.json'));
    const defaultSchemaLocaleFile = schemaLocales.find((f) => f.endsWith('.default.schema.json'));
    for (const f of localeFiles) {
        if (json.has(f) && !isPlainObject(json.get(f))) add('error', 'locale_invalid', f, m('Dil dosyası bir JSON nesnesi olmalı.', 'A locale file must be a JSON object.'));
    }
    if (storefrontLocales.length > 0 && !defaultLocaleFile) add('error', 'locale_default_missing', 'locales/', m('Varsayılan dil dosyası yok (ör. locales/en.default.json).', 'No default locale file (e.g. locales/en.default.json).'));
    if (schemaLocales.length > 0 && !defaultSchemaLocaleFile) add('error', 'locale_default_missing', 'locales/', m('Varsayılan şema dil dosyası yok (ör. locales/en.default.schema.json).', 'No default schema locale file (e.g. locales/en.default.schema.json).'));
    const compareLocales = (defaultFile: string | undefined, others: string[]) => {
        if (!defaultFile || !isPlainObject(json.get(defaultFile))) return;
        const keys = flattenKeys(json.get(defaultFile));
        for (const other of others.filter((f) => f !== defaultFile && isPlainObject(json.get(f)))) {
            const otherLocale = json.get(other) as Locale;
            const missing = keys.filter((k) => typeof lookup(otherLocale, k) !== 'string');
            if (missing.length > 0) {
                add('warning', 'locale_key_untranslated', other, m(`${missing.length} anahtar çevrilmemiş: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ' …' : ''}`, `${missing.length} key(s) not translated: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ' …' : ''}`));
            }
            const extra = flattenKeys(otherLocale).filter((k) => typeof lookup(json.get(defaultFile) as Locale, k) !== 'string');
            if (extra.length > 0) add('warning', 'locale_key_unknown', other, m(`Varsayılan dilde olmayan anahtarlar: ${extra.slice(0, 5).join(', ')}`, `Keys missing from the default locale: ${extra.slice(0, 5).join(', ')}`));
        }
    };
    compareLocales(defaultLocaleFile, storefrontLocales);
    compareLocales(defaultSchemaLocaleFile, schemaLocales);
    const defaultLocale = defaultLocaleFile ? (json.get(defaultLocaleFile) as Locale | undefined) : undefined;
    const defaultSchemaLocale = defaultSchemaLocaleFile ? (json.get(defaultSchemaLocaleFile) as Locale | undefined) : undefined;

    /** `t:` strings in schemas must exist in the default schema locale file */
    const checkTranslatable = (file: string, where: string, value: unknown) => {
        if (typeof value !== 'string' || !value.startsWith('t:')) return;
        const key = value.slice(2);
        if (!defaultSchemaLocale) {
            add('error', 'schema_translation_missing', file, m(`${where}: "${value}" için locales/*.default.schema.json yok.`, `${where}: no locales/*.default.schema.json for "${value}".`));
        } else if (typeof lookup(defaultSchemaLocale, key) !== 'string') {
            add('error', 'schema_translation_missing', file, m(`${where}: "${key}" varsayılan şema dil dosyasında yok.`, `${where}: "${key}" is missing from the default schema locale.`));
        }
    };

    /**
     * Translation reference in a setting value (#442): `"t:<key>"` is resolved on the storefront from the UI locale file
     * (locales/<lang>.json) in the visitor's language; the key must exist in the default locale file.
     */
    const checkContentRef = (file: string, where: string, value: unknown) => {
        if (typeof value !== 'string' || !value.startsWith('t:')) return;
        const key = value.slice(2).trim();
        if (!defaultLocale) {
            add('error', 'locale_key_missing', file, m(`${where}: "${value}" için varsayılan dil dosyası (locales/*.default.json) yok.`, `${where}: no default locale (locales/*.default.json) for "${value}".`));
        } else if (typeof lookup(defaultLocale, key) !== 'string') {
            add('error', 'locale_key_missing', file, m(`${where}: "${key}" varsayılan dil dosyasında yok.`, `${where}: "${key}" is missing from the default locale.`));
        }
    };
    const checkContentRefs = (file: string, where: string, settings: unknown) => {
        if (!isPlainObject(settings)) return;
        for (const [id, value] of Object.entries(settings)) checkContentRef(file, `${where}.${id}`, value);
    };

    /** Checks a settings list (section, block or global settings) */
    const checkSettings = (file: string, where: string, settings: unknown, opts: { global: boolean }) => {
        if (settings === undefined) return;
        if (!Array.isArray(settings)) {
            add('error', 'settings_invalid', file, m(`${where}: "settings" bir dizi olmalı.`, `${where}: "settings" must be an array.`));
            return;
        }
        const seen = new Set<string>();
        const known = opts.global ? GLOBAL_SETTING_TYPES : SECTION_SETTING_TYPES;
        const idPattern = opts.global ? /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/ : INSTANCE_ID_PATTERN;
        settings.forEach((raw: unknown, index: number) => {
            const at = `${where}.settings[${index}]`;
            if (!isPlainObject(raw) || typeof raw.type !== 'string') {
                add('error', 'setting_invalid', file, m(`${at}: ayar bir nesne olmalı ve "type" içermeli.`, `${at}: a setting must be an object with a "type".`));
                return;
            }
            const setting = raw as SettingSchema;
            if (!known.has(setting.type)) {
                add('warning', 'setting_type_unknown', file, m(`${at}: bilinmeyen ayar tipi "${setting.type}"; kısa metin gibi işlenir.`, `${at}: unknown setting type "${setting.type}"; treated as short text.`));
            }
            for (const field of ['label', 'info', 'content']) checkTranslatable(file, `${at}.${field}`, setting[field]);
            if (INFO_SETTING_TYPES.has(setting.type)) {
                if (!setting.content) add('warning', 'setting_content_missing', file, m(`${at}: "${setting.type}" için "content" yok.`, `${at}: "${setting.type}" has no "content".`));
                return;
            }
            if (typeof setting.id !== 'string' || !idPattern.test(setting.id)) {
                add('error', 'setting_id_invalid', file, m(`${at}: geçersiz ya da eksik "id" (harf, rakam, _ ve -).`, `${at}: invalid or missing "id" (letters, digits, _ and -).`));
                return;
            }
            if (seen.has(setting.id)) add('error', 'setting_id_duplicate', file, m(`${at}: "${setting.id}" kimliği tekrar ediyor.`, `${at}: duplicate id "${setting.id}".`));
            seen.add(setting.id);
            if (!setting.label) add('warning', 'setting_label_missing', file, m(`${at}: "label" yok.`, `${at}: no "label".`));
            if (setting.type === 'select' || setting.type === 'radio') {
                const options = setting.options;
                if (!Array.isArray(options) || options.length === 0 || options.some((o) => !isPlainObject(o) || typeof o.value !== 'string')) {
                    add('error', 'setting_options_invalid', file, m(`${at}: "options" boş olmayan bir { value, label } dizisi olmalı.`, `${at}: "options" must be a non-empty array of { value, label }.`));
                } else {
                    options.forEach((o, i) => checkTranslatable(file, `${at}.options[${i}].label`, o.label));
                }
            }
            if (setting.type === 'range') {
                if (typeof setting.min !== 'number' || typeof setting.max !== 'number' || setting.min >= setting.max || (setting.step !== undefined && !(Number(setting.step) > 0))) {
                    add('error', 'setting_range_invalid', file, m(`${at}: "range" için min < max ve pozitif step gerekir.`, `${at}: "range" needs min < max and a positive step.`));
                }
            }
            checkContentRef(file, `${at}.default`, setting.default);
            if (setting.default !== undefined && !isValidSettingValue(setting, setting.default)) {
                add('error', 'setting_default_invalid', file, m(`${at}: "default" değeri "${setting.type}" tipine uymuyor.`, `${at}: "default" does not match type "${setting.type}".`));
            }
        });
    };

    // Global settings
    const settingsFile = 'config/settings_schema.json';
    if (!has(settingsFile)) {
        add('warning', 'settings_schema_missing', settingsFile, m('config/settings_schema.json yok; tema ayarları editörde görünmez.', 'config/settings_schema.json is missing; theme settings will not show in the editor.'));
    } else if (json.has(settingsFile)) {
        const groups = json.get(settingsFile);
        if (!Array.isArray(groups)) {
            add('error', 'settings_schema_invalid', settingsFile, m('Bir dizi olmalı: [{ "name", "settings": [...] }].', 'Must be an array: [{ "name", "settings": [...] }].'));
        } else {
            // Theme identity (Shopify theme_info): name, version, author, docs/support URL. Holds no settings.
            const info = groups.find((g: unknown) => isPlainObject(g) && g.name === 'theme_info') as Record<string, unknown> | undefined;
            if (!info) {
                add('warning', 'theme_info_missing', settingsFile, m('"theme_info" bloğu yok (theme_name, theme_version, theme_author …).', 'No "theme_info" block (theme_name, theme_version, theme_author …).'));
            } else {
                for (const key of ['theme_name', 'theme_version', 'theme_author']) {
                    if (typeof info[key] !== 'string' || !(info[key] as string).trim()) {
                        add('warning', 'theme_info_incomplete', settingsFile, m(`theme_info: "${key}" yok.`, `theme_info: "${key}" is missing.`));
                    }
                }
                for (const key of ['theme_documentation_url', 'theme_support_url']) {
                    if (info[key] !== undefined && !(typeof info[key] === 'string' && /^https?:\/\/\S+$/.test(info[key] as string))) {
                        add('warning', 'theme_info_incomplete', settingsFile, m(`theme_info: "${key}" http(s) adresi olmalı.`, `theme_info: "${key}" must be an http(s) URL.`));
                    }
                }
            }
            groups.forEach((group: unknown, index: number) => {
                if (isPlainObject(group) && group.name === 'theme_info') return;
                if (!isPlainObject(group)) {
                    add('error', 'settings_schema_invalid', settingsFile, m(`[${index}] bir nesne olmalı.`, `[${index}] must be an object.`));
                    return;
                }
                checkTranslatable(settingsFile, `[${index}].name`, group.name);
                checkSettings(settingsFile, `[${index}]`, group.settings ?? [], { global: true });
            });
        }
    }

    // Settings that produce HTML (#245): richtext / inline_richtext / html
    const htmlIdsOf = (settings: unknown): Set<string> =>
        new Set((Array.isArray(settings) ? settings : []).filter((x) => isPlainObject(x) && HTML_SETTING_TYPES.has(String(x.type)) && typeof x.id === 'string').map((x) => x.id as string));
    const globalSettingGroups = json.get(settingsFile);
    const globalHtmlIds = new Set((Array.isArray(globalSettingGroups) ? globalSettingGroups : []).flatMap((g: unknown) => [...htmlIdsOf(isPlainObject(g) ? g.settings : undefined)]));

    // Section schemas
    const sectionSchemas = new Map<string, SectionSchema>();
    const sectionFiles = files.filter((f) => /^sections\/[^/]+\.liquid$/.test(f));
    for (const file of sectionFiles) {
        const type = path.basename(file, '.liquid');
        const source = sources.get(file) ?? '';
        if (!INSTANCE_ID_PATTERN.test(type)) {
            add('error', 'section_type_invalid', file, m('Bölüm dosya adı (tip) yalnızca harf, rakam, _ ve - içerebilir.', 'Section file names (types) may only contain letters, digits, _ and -.'));
            continue;
        }
        const match = SCHEMA_BLOCK.exec(source);
        if (!match) {
            add('warning', 'schema_missing', file, m('{% schema %} yok; bölüm editörün katalogunda görünmez ve ayarı olmaz.', 'No {% schema %}; the section is not in the editor catalog and has no settings.'));
            sectionSchemas.set(type, {});
            continue;
        }
        let schema: unknown;
        try {
            schema = JSON.parse(match[1]);
        } catch (error: any) {
            add('error', 'schema_invalid_json', file, m(`{% schema %} geçerli JSON değil: ${error?.message}`, `{% schema %} is not valid JSON: ${error?.message}`), lineOf(source, match.index));
            continue;
        }
        if (!isPlainObject(schema)) {
            add('error', 'schema_invalid_json', file, m('{% schema %} bir JSON nesnesi olmalı.', '{% schema %} must be a JSON object.'));
            continue;
        }
        const s = schema as SectionSchema;
        sectionSchemas.set(type, s);
        if (!s.name) add('warning', 'schema_name_missing', file, m('Şemada "name" yok; editörde dosya adı görünür.', 'The schema has no "name"; the editor shows the file name.'));
        checkTranslatable(file, 'name', s.name);
        if (s.tag !== undefined && !WRAPPER_TAGS.includes(String(s.tag))) {
            add('error', 'schema_tag_invalid', file, m(`"tag" şunlardan biri olmalı: ${WRAPPER_TAGS.join(', ')}.`, `"tag" must be one of: ${WRAPPER_TAGS.join(', ')}.`));
        }
        if (s.class !== undefined && typeof s.class !== 'string') add('error', 'schema_class_invalid', file, m('"class" metin olmalı.', '"class" must be a string.'));
        for (const key of ['limit', 'max_blocks'] as const) {
            if (s[key] !== undefined && !(Number.isInteger(s[key]) && (s[key] as number) > 0)) {
                add('error', 'schema_limit_invalid', file, m(`"${key}" pozitif bir tam sayı olmalı.`, `"${key}" must be a positive integer.`));
            }
        }
        checkSettings(file, 'schema', s.settings, { global: false });

        const blockTypes = new Set<string>();
        if (s.blocks !== undefined && !Array.isArray(s.blocks)) add('error', 'schema_blocks_invalid', file, m('"blocks" bir dizi olmalı.', '"blocks" must be an array.'));
        (Array.isArray(s.blocks) ? s.blocks : []).forEach((block: any, index: number) => {
            const at = `blocks[${index}]`;
            if (!isPlainObject(block) || typeof block.type !== 'string') {
                add('error', 'schema_block_invalid', file, m(`${at}: blok bir nesne olmalı ve "type" içermeli.`, `${at}: a block must be an object with a "type".`));
                return;
            }
            if (block.type === '@app') {
                // Theme app blocks (#410): the section accepts blocks from installed apps; the placeholder has no name or settings
                if (blockTypes.has('@app')) add('error', 'schema_block_duplicate', file, m(`${at}: "@app" tekrar ediyor.`, `${at}: duplicate "@app".`));
                blockTypes.add('@app');
                return;
            } else if (!INSTANCE_ID_PATTERN.test(block.type)) {
                add('error', 'schema_block_invalid', file, m(`${at}: geçersiz blok tipi "${block.type}".`, `${at}: invalid block type "${block.type}".`));
            }
            if (blockTypes.has(block.type)) add('error', 'schema_block_duplicate', file, m(`${at}: "${block.type}" blok tipi tekrar ediyor.`, `${at}: duplicate block type "${block.type}".`));
            blockTypes.add(block.type);
            if (!block.name) add('warning', 'schema_block_name_missing', file, m(`${at}: "name" yok.`, `${at}: no "name".`));
            checkTranslatable(file, `${at}.name`, block.name);
            if (block.limit !== undefined && !(Number.isInteger(block.limit) && block.limit > 0)) {
                add('error', 'schema_limit_invalid', file, m(`${at}: "limit" pozitif bir tam sayı olmalı.`, `${at}: "limit" must be a positive integer.`));
            }
            checkSettings(file, at, block.settings, { global: false });
        });

        // Presets: the editor's "add section" list. An added section must be savable.
        if (s.presets !== undefined && !Array.isArray(s.presets)) add('error', 'schema_presets_invalid', file, m('"presets" bir dizi olmalı.', '"presets" must be an array.'));
        (Array.isArray(s.presets) ? s.presets : []).forEach((preset: any, index: number) => {
            const at = `presets[${index}]`;
            if (!isPlainObject(preset)) {
                add('error', 'schema_presets_invalid', file, m(`${at}: bir nesne olmalı.`, `${at}: must be an object.`));
                return;
            }
            if (!preset.name) add('error', 'preset_name_missing', file, m(`${at}: "name" yok.`, `${at}: no "name".`));
            checkTranslatable(file, `${at}.name`, preset.name);
            checkContentRefs(file, `${at}.settings`, preset.settings);
            const blocks: Record<string, unknown> = {};
            (Array.isArray(preset.blocks) ? preset.blocks : []).forEach((b: unknown, i: number) => {
                blocks[`b${i + 1}`] = b;
                if (isPlainObject(b)) checkContentRefs(file, `${at}.blocks[${i}].settings`, b.settings);
            });
            const instance = { type, ...(preset.settings !== undefined ? { settings: preset.settings } : {}), ...(preset.blocks !== undefined ? { blocks } : {}) };
            for (const issue of validateSectionList({ sections: { preset: instance }, order: ['preset'] }, sectionSchemas, 'template')) {
                add('error', 'preset_invalid', file, m(`${at}: ${issue.code} (${issue.path.replace(/^sections\.preset\.?/, '') || 'preset'})`, `${at}: ${issue.code} (${issue.path.replace(/^sections\.preset\.?/, '') || 'preset'})`));
            }
        });
    }

    // Liquid: syntax, filters and file references
    const parser = buildParser();
    const snippetExists = (name: string) => has(`snippets/${name}.liquid`) || has(`${name}.liquid`);
    for (const [file, source] of sources) {
        if (!file.endsWith('.liquid')) continue;
        try {
            parser.parse(source, file);
        } catch (error: any) {
            const line = Array.isArray(error?.token?.getPosition?.()) ? error.token.getPosition()[0] : undefined;
            const code = /undefined filter/.test(error?.message ?? '') ? 'liquid_unknown_filter' : 'liquid_syntax';
            add('error', code, file, String(error?.message ?? error).replace(/, (?:line|file):[\s\S]*$/, ''), line);
        }
        const scan = (pattern: RegExp, fn: (name: string, line: number) => void) => {
            for (const match of source.matchAll(pattern)) fn(match[1], lineOf(source, match.index ?? 0));
        };
        scan(/(?:\{%-?|\n)\s*(?:render|include)\s+['"]([^'"]+)['"]/g, (name, line) => {
            if (!snippetExists(name)) add('error', 'missing_snippet', file, m(`Snippet yok: snippets/${name}.liquid`, `Missing snippet: snippets/${name}.liquid`), line);
        });
        scan(/\{%-?\s*section\s+['"]([^'"]+)['"]/g, (name, line) => {
            if (!has(`sections/${name}.liquid`)) add('error', 'missing_section', file, m(`Bölüm yok: sections/${name}.liquid`, `Missing section: sections/${name}.liquid`), line);
        });
        scan(/\{%-?\s*sections\s+['"]([^'"]+)['"]/g, (name, line) => {
            if (!has(`sections/${name}.json`)) add('error', 'missing_section_group', file, m(`Section grubu yok: sections/${name}.json`, `Missing section group: sections/${name}.json`), line);
        });
        scan(/['"]([^'"{}]+)['"]\s*\|\s*asset_url\b/g, (name, line) => {
            const key = name.replace(/^\/+/, '').startsWith('assets/') ? name.replace(/^\/+/, '') : `assets/${name.replace(/^\/+/, '')}`;
            if (!has(key)) add('error', 'missing_asset', file, m(`Dosya yok: ${key}`, `Missing file: ${key}`), line);
        });
        scan(/['"]([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+)['"]\s*\|\s*t\b/g, (key, line) => {
            if (!defaultLocale) add('error', 'locale_key_missing', file, m(`"${key}" için varsayılan dil dosyası (locales/*.default.json) yok.`, `No default locale (locales/*.default.json) for "${key}".`), line);
            else if (typeof lookup(defaultLocale, key) !== 'string') add('error', 'locale_key_missing', file, m(`"${key}" varsayılan dil dosyasında yok.`, `"${key}" is missing from the default locale.`), line);
        });
        if (themeVersion === 2) for (const hit of findHardcodedTextInLiquid(source)) addHardcodedText(file, hit);
        if (themeVersion === 2) for (const hit of findSdkUsageInLiquid(source)) addSdkUsage(file, hit);
        if (themeVersion === 2) {
            // Section files know their own schema's HTML settings; snippets and layouts only know global settings
            const schema = /^sections\/[^/]+\.liquid$/.test(file) ? sectionSchemas.get(path.basename(file, '.liquid')) : undefined;
            const ids = {
                section: htmlIdsOf(schema?.settings),
                block: new Set((Array.isArray(schema?.blocks) ? schema!.blocks : []).flatMap((b: any) => [...htmlIdsOf(isPlainObject(b) ? b.settings : undefined)])),
                global: globalHtmlIds,
            };
            for (const hit of findOutputEscapeIssues(source, ids)) addOutputEscape(file, hit);
        }
        if (file !== 'snippets/money.liquid') {
            scan(/(₺)/g, (_symbol, line) => {
                add('warning', 'money_hardcoded', file, m('Para birimi sembolü elle yazılmış; tutarları snippets/money.liquid ile basın.', 'Currency symbol is hardcoded; print amounts through snippets/money.liquid.'), line);
            });
        }
    }

    // hardcoded_text only in v2: legacy (.liquid-template) themes write text directly.
    // JS files don't contain text: it is read from the layout's JSON block (theme-strings) or from data-* attributes
    for (const [file, source] of themeVersion === 2 ? sources : []) {
        if (file.endsWith('.js')) for (const hit of findHardcodedTextInJs(source)) addHardcodedText(file, hit);
        if (file.endsWith('.js')) for (const hit of findSdkUsageInJs(source)) addSdkUsage(file, hit);
    }

    // JSON templates and section groups (v2 only)
    if (themeVersion === 2) {
        for (const file of files) {
            const template = /^templates\/(.+)\.json$/.exec(file);
            const group = /^sections\/([^/]+)\.json$/.exec(file);
            if (!template && !group) continue;
            const name = (template ?? group)![1];
            if (!TEMPLATE_NAME_PATTERN.test(name)) {
                add('error', 'template_name_invalid', file, m('Şablon adı yalnızca harf, rakam, _, -, . ve / içerebilir.', 'Template names may only contain letters, digits, _, -, . and /.'));
                continue;
            }
            if (!json.has(file)) continue;
            const data = json.get(file);
            for (const issue of validateSectionList(data, sectionSchemas, template ? 'template' : 'section_group')) {
                add('error', issue.code, file, issue.path || m('dosyanın kökü', 'file root'));
            }
            const sections = isPlainObject(data) && isPlainObject(data.sections) ? data.sections : {};
            for (const [id, instance] of Object.entries(sections)) {
                if (!isPlainObject(instance)) continue;
                checkContentRefs(file, `sections.${id}.settings`, instance.settings);
                for (const [blockId, block] of Object.entries(isPlainObject(instance.blocks) ? instance.blocks : {})) {
                    if (isPlainObject(block)) checkContentRefs(file, `sections.${id}.blocks.${blockId}.settings`, block.settings);
                }
            }
        }
    }

    return { offenses, files: files.length, themeVersion };
}
