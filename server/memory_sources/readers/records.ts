import { is_record } from '../../core/records.ts';

/** An ID of a service as one part of the name of a page. */
export const page_part = (id: string): string => id.replace(/[^\w-]/g, '-');
/** The answers come from outside, so nothing about their shape is certain. */
export function text_of(value: unknown, key: string): string {
  const found = is_record(value) ? value[key] : undefined;
  return typeof found === 'string' ? found : '';
}
export function list_of(value: unknown, key: string): readonly unknown[] {
  const found = is_record(value) ? value[key] : undefined;
  return Array.isArray(found) ? found : [];
}
export function record_of(value: unknown, key: string): Record<string, unknown> {
  const found = is_record(value) ? value[key] : undefined;
  return is_record(found) ? found : {};
}
