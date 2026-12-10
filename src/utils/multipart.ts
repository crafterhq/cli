import { randomBytes } from 'crypto';

/**
 * Minimal multipart/form-data body with one file field. Built by hand so the CLI needs no extra dependency
 * and tests can inspect the exact bytes.
 */
export function buildMultipartFile(field: string, filename: string, contentType: string, data: Buffer): { body: Buffer; contentType: string } {
    const boundary = `----crafter-cli-${randomBytes(12).toString('hex')}`;
    const safeName = filename.replace(/["\r\n]/g, '_');
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${safeName}"\r\nContent-Type: ${contentType}\r\n\r\n`, 'utf8');
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    return { body: Buffer.concat([head, data, tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}
