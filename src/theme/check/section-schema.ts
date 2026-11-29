/**
 * Theme v2 section schema and JSON template rules.
 * JSON template and section group validation matches the backend rules
 * (backend: src/modules/website/v2/theme/editor/section-schema.ts, `validateSectionList`): a template the editor
 * cannot save does not pass `crafter theme check` either. If the rules change, update both sides together.
 */

export interface SettingSchema {
    id?: string;
    type: string;
    label?: string;
    default?: unknown;
    min?: number;
    max?: number;
    step?: number;
    options?: { value: string; label?: string }[];
    [key: string]: unknown;
}

export interface BlockSchema {
    type: string;
    name?: string;
    limit?: number;
    settings?: SettingSchema[];
}

export interface SectionSchema {
    name?: string;
    tag?: string;
    class?: string;
    limit?: number;
    settings?: SettingSchema[];
    blocks?: BlockSchema[];
    max_blocks?: number;
    presets?: unknown[];
    [key: string]: unknown;
}

export interface ValidationIssue {
    path: string;
    code: string;
}

export type SectionListKind = 'template' | 'section_group';

/** Template/group name: index, store/product, page.contact, header-group */
export const TEMPLATE_NAME_PATTERN = /^[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*$/;
/** Section/block instance ids, section and block types, setting ids */
export const INSTANCE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** Tags allowed for the section wrapper (storefront WRAPPER_TAGS) */
export const WRAPPER_TAGS = ['div', 'section', 'header', 'footer', 'aside', 'nav', 'article', 'main'];

export const LIMITS = {
    sectionsPerList: 25,
    defaultMaxBlocks: 50,
    payloadBytes: 512 * 1024,
    templateName: 100,
    shortText: 5000,
    longText: 50000,
} as const;

/** Informational setting types: carry no value, no `id` needed */
export const INFO_SETTING_TYPES = new Set(['header', 'paragraph']);
const LONG_TEXT_TYPES = new Set(['richtext', 'inline_richtext', 'html', 'textarea']);
const STRING_TYPES = new Set([
    'text',
    'textarea',
    'richtext',
    'inline_richtext',
    'html',
    'image_picker',
    'video_url',
    'product',
    'category',
    'server',
    'page',
    'font',
]);
/** All setting types the engine and editor recognise in section schemas */
export const SECTION_SETTING_TYPES = new Set([...STRING_TYPES, 'number', 'range', 'checkbox', 'select', 'radio', 'color', 'url', ...INFO_SETTING_TYPES]);
/** Extra types the CMS global settings form recognises in config/settings_schema.json */
export const GLOBAL_SETTING_TYPES = new Set([...SECTION_SETTING_TYPES, 'image', 'category_picker', 'array']);

export function isPlainObject(value: unknown): value is Record<string, any> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `{% schema %}…{% endschema %}` content (storefront and backend use the same pattern) */
export const SCHEMA_BLOCK = /{%-?\s*schema\s*-?%}([\s\S]*?){%-?\s*endschema\s*-?%}/;

function isSafeUrl(value: string): boolean {
    if (value === '') return true;
    if (value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\')) return true;
    return /^https?:\/\/[^\s]+$/i.test(value);
}

/** Checks a single setting value against its schema type (backend `isValidSettingValue`) */
export function isValidSettingValue(setting: SettingSchema, value: unknown): boolean {
    if (value === null) return true;
    const type = setting.type;
    if (type === 'checkbox') return typeof value === 'boolean';
    if (type === 'number' || type === 'range') {
        if (typeof value !== 'number' || !Number.isFinite(value)) return false;
        if (type === 'range') {
            if (typeof setting.min === 'number' && value < setting.min) return false;
            if (typeof setting.max === 'number' && value > setting.max) return false;
        }
        return true;
    }
    if (type === 'select' || type === 'radio') {
        const options = Array.isArray(setting.options) ? setting.options : [];
        return typeof value === 'string' && options.some((option) => option?.value === value);
    }
    if (type === 'color') {
        return typeof value === 'string' && (value === '' || /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value));
    }
    if (type === 'url') {
        return typeof value === 'string' && value.length <= LIMITS.shortText && isSafeUrl(value);
    }
    if (STRING_TYPES.has(type)) {
        const max = LONG_TEXT_TYPES.has(type) ? LIMITS.longText : LIMITS.shortText;
        return typeof value === 'string' && value.length <= max;
    }
    if (typeof value === 'string') return value.length <= LIMITS.shortText;
    return typeof value === 'number' || typeof value === 'boolean';
}

function validateSettings(schemaSettings: SettingSchema[] | undefined, stored: unknown, path: string, issues: ValidationIssue[]): void {
    if (stored === undefined) return;
    if (!isPlainObject(stored)) {
        issues.push({ path, code: 'invalid_settings' });
        return;
    }
    const byId = new Map<string, SettingSchema>();
    for (const setting of Array.isArray(schemaSettings) ? schemaSettings : []) {
        if (setting && typeof setting.id === 'string' && INSTANCE_ID_PATTERN.test(setting.id) && !INFO_SETTING_TYPES.has(setting.type)) {
            byId.set(setting.id, setting);
        }
    }
    for (const [key, value] of Object.entries(stored)) {
        const setting = byId.get(key);
        if (!setting) issues.push({ path: `${path}.${key}`, code: 'unknown_setting' });
        else if (!isValidSettingValue(setting, value)) issues.push({ path: `${path}.${key}`, code: 'invalid_setting_value' });
    }
}

function validateOrder(
    order: unknown,
    ids: string[],
    path: string,
    issues: ValidationIssue[],
    codes: { unknown: string; missing: string; itemPath: (id: string) => string },
): void {
    if (!Array.isArray(order)) {
        issues.push({ path, code: 'invalid_order' });
        return;
    }
    const seen = new Set<string>();
    for (const [index, id] of order.entries()) {
        if (typeof id !== 'string' || !ids.includes(id)) issues.push({ path: `${path}[${index}]`, code: codes.unknown });
        else if (seen.has(id)) issues.push({ path: `${path}[${index}]`, code: 'order_duplicate' });
        else seen.add(id);
    }
    for (const id of ids) {
        if (!seen.has(id)) issues.push({ path: codes.itemPath(id), code: codes.missing });
    }
}

/** Validates a JSON template or section group against section schemas (same codes as backend `validateSectionList`) */
export function validateSectionList(input: unknown, sections: Map<string, SectionSchema>, kind: SectionListKind): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    if (!isPlainObject(input) || !isPlainObject(input.sections)) {
        issues.push({ path: '', code: 'invalid_structure' });
        return issues;
    }
    if (Buffer.byteLength(JSON.stringify(input), 'utf8') > LIMITS.payloadBytes) {
        issues.push({ path: '', code: 'payload_too_large' });
        return issues;
    }
    if (kind === 'section_group') {
        for (const key of ['type', 'name'] as const) {
            if (input[key] === undefined) continue;
            if (!(typeof input[key] === 'string' && input[key].length <= LIMITS.templateName)) issues.push({ path: key, code: 'invalid_value' });
        }
    }

    const ids = Object.keys(input.sections);
    if (ids.length > LIMITS.sectionsPerList) issues.push({ path: 'sections', code: 'too_many_sections' });

    const typeCounts = new Map<string, number>();
    for (const id of ids) {
        const path = `sections.${id}`;
        const instance = input.sections[id];
        if (!INSTANCE_ID_PATTERN.test(id)) {
            issues.push({ path, code: 'invalid_id' });
            continue;
        }
        if (!isPlainObject(instance) || typeof instance.type !== 'string') {
            issues.push({ path, code: 'invalid_section' });
            continue;
        }
        const schema = sections.get(instance.type);
        if (!schema) {
            issues.push({ path: `${path}.type`, code: 'unknown_section_type' });
            continue;
        }
        typeCounts.set(instance.type, (typeCounts.get(instance.type) ?? 0) + 1);
        if (typeof schema.limit === 'number' && (typeCounts.get(instance.type) ?? 0) > schema.limit) {
            issues.push({ path, code: 'section_limit_exceeded' });
        }
        validateSettings(schema.settings, instance.settings, `${path}.settings`, issues);
        if (instance.disabled !== undefined && typeof instance.disabled !== 'boolean') issues.push({ path: `${path}.disabled`, code: 'invalid_value' });

        if (instance.blocks === undefined && instance.block_order === undefined) continue;
        const blocks = instance.blocks === undefined ? {} : instance.blocks;
        if (!isPlainObject(blocks)) {
            issues.push({ path: `${path}.blocks`, code: 'invalid_blocks' });
            continue;
        }
        const blockIds = Object.keys(blocks);
        const maxBlocks = typeof schema.max_blocks === 'number' ? schema.max_blocks : LIMITS.defaultMaxBlocks;
        if (blockIds.length > maxBlocks) issues.push({ path: `${path}.blocks`, code: 'max_blocks_exceeded' });
        const blockSchemas = Array.isArray(schema.blocks) ? schema.blocks : [];
        const blockTypeCounts = new Map<string, number>();
        for (const blockId of blockIds) {
            const blockPath = `${path}.blocks.${blockId}`;
            const block = blocks[blockId];
            if (!INSTANCE_ID_PATTERN.test(blockId)) {
                issues.push({ path: blockPath, code: 'invalid_id' });
                continue;
            }
            if (!isPlainObject(block) || typeof block.type !== 'string') {
                issues.push({ path: blockPath, code: 'invalid_block' });
                continue;
            }
            const blockSchema = blockSchemas.find((candidate) => candidate?.type === block.type);
            if (!blockSchema) {
                issues.push({ path: `${blockPath}.type`, code: 'unknown_block_type' });
                continue;
            }
            blockTypeCounts.set(block.type, (blockTypeCounts.get(block.type) ?? 0) + 1);
            if (typeof blockSchema.limit === 'number' && (blockTypeCounts.get(block.type) ?? 0) > blockSchema.limit) {
                issues.push({ path: blockPath, code: 'block_limit_exceeded' });
            }
            validateSettings(blockSchema.settings, block.settings, `${blockPath}.settings`, issues);
            if (block.disabled !== undefined && typeof block.disabled !== 'boolean') issues.push({ path: `${blockPath}.disabled`, code: 'invalid_value' });
        }
        validateOrder(instance.block_order === undefined ? blockIds : instance.block_order, blockIds, `${path}.block_order`, issues, {
            unknown: 'block_order_unknown_block',
            missing: 'block_not_in_order',
            itemPath: (blockId) => `${path}.blocks.${blockId}`,
        });
    }

    validateOrder(input.order, ids, 'order', issues, {
        unknown: 'order_unknown_section',
        missing: 'section_not_in_order',
        itemPath: (id) => `sections.${id}`,
    });
    return issues;
}
