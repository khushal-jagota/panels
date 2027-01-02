import { fileURLToPath } from 'node:url';

// Generated peers run outside the checkout, in both CommonJS and ES modules.
const source = new URL('../record_stream.ts', import.meta.url);
export const require_records = `require(${JSON.stringify(fileURLToPath(source))}).read_records`;
export const import_records = `import { read_records } from ${JSON.stringify(source.href)};`;
