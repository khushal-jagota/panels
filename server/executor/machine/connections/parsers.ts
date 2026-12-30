/** Secret-safe parsers for JSON, JSONC, TOML, and YAML agent MCP configuration files. */
import { parse as parseYaml } from 'yaml';
import type { DriverMcpFormat } from '../../../drivers/core/manifest.ts';

/**
 * Parse a config file without ever throwing a message that includes file contents.
 * Returns null if the file is not a valid object.
 */
export function parse_mcp_config_text(
  text: string,
  format: DriverMcpFormat,
): Record<string, unknown> | null {
  try {
    let parsed: unknown;
    if (format === 'json') parsed = JSON.parse(text);
    else if (format === 'jsonc') parsed = JSON.parse(strip_jsonc(text));
    else if (format === 'yaml') parsed = parseYaml(text);
    else if (format === 'toml') parsed = parse_toml(text);
    else return null;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Strip // and /* *\/ comments and trailing commas from JSONC while respecting string literals. */
export function strip_jsonc(input: string): string {
  let out = '';
  let in_string = false;
  let escape = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    const next = input[i + 1];
    if (in_string) {
      out += ch;
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') in_string = false;
      continue;
    }
    if (ch === '"') {
      in_string = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      i += 2;
      while (i < input.length && input[i] !== '\n') i++;
      if (i < input.length) out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < input.length && !(input[i] === '*' && input[i + 1] === '/')) i++;
      i++;
    } else {
      out += ch;
    }
  }
  // Remove trailing commas before } or ] outside strings.
  let cleaned = '';
  in_string = false;
  escape = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i]!;
    if (in_string) {
      cleaned += ch;
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') in_string = false;
      continue;
    }
    if (ch === '"') {
      in_string = true;
      cleaned += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j]!)) j++;
      if (out[j] === '}' || out[j] === ']') continue;
    }
    cleaned += ch;
  }
  return cleaned;
}

/**
 * Lightweight TOML parser covering tables ([a.b]), arrays of tables ([[a]]),
 * inline tables ({ k = "v" }), arrays ([...]), basic/literal strings, booleans, and numbers.
 */
export function parse_toml(input: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let current: Record<string, unknown> = root;
  const lines = input.split(/\r?\n/);

  for (let line_index = 0; line_index < lines.length; line_index++) {
    let line = strip_toml_comment(lines[line_index]!).trim();
    if (!line) continue;

    // Join multi-line arrays or inline tables.
    while (has_unclosed_delimiters(line) && line_index + 1 < lines.length) {
      line_index++;
      line += ' ' + strip_toml_comment(lines[line_index]!).trim();
    }

    if (line.startsWith('[[') && line.endsWith(']]')) {
      const keys = split_toml_key_path(line.slice(2, -2).trim());
      if (!keys.length) continue;
      let target: Record<string, unknown> = root;
      for (let i = 0; i < keys.length - 1; i++) {
        target = ensure_table(target, keys[i]!);
      }
      const last = keys[keys.length - 1]!;
      const existing = target[last];
      const list = Array.isArray(existing) ? existing : [];
      if (!Array.isArray(existing)) target[last] = list;
      const entry: Record<string, unknown> = {};
      list.push(entry);
      current = entry;
      continue;
    }

    if (line.startsWith('[') && line.endsWith(']')) {
      const keys = split_toml_key_path(line.slice(1, -1).trim());
      if (!keys.length) continue;
      let target: Record<string, unknown> = root;
      for (const key of keys) {
        target = ensure_table(target, key);
      }
      current = target;
      continue;
    }

    const eq = find_unquoted_char(line, '=');
    if (eq === -1) continue;
    const raw_key = line.slice(0, eq).trim();
    const raw_val = line.slice(eq + 1).trim();
    const keys = split_toml_key_path(raw_key);
    if (!keys.length) continue;
    let target = current;
    for (let i = 0; i < keys.length - 1; i++) {
      target = ensure_table(target, keys[i]!);
    }
    target[keys[keys.length - 1]!] = parse_toml_value(raw_val);
  }
  return root;
}

function ensure_table(parent: Record<string, unknown>, key: string): Record<string, unknown> {
  const existing = parent[key];
  if (Array.isArray(existing) && existing.length > 0) {
    const last = existing[existing.length - 1];
    if (last && typeof last === 'object' && !Array.isArray(last))
      return last as Record<string, unknown>;
  }
  if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
    return existing as Record<string, unknown>;
  }
  const next: Record<string, unknown> = {};
  parent[key] = next;
  return next;
}

function strip_toml_comment(line: string): string {
  let in_double = false;
  let in_single = false;
  let escape = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (in_double) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') in_double = false;
    } else if (in_single) {
      if (ch === "'") in_single = false;
    } else if (ch === '"') {
      in_double = true;
    } else if (ch === "'") {
      in_single = true;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function has_unclosed_delimiters(line: string): boolean {
  let brackets = 0;
  let braces = 0;
  let in_double = false;
  let in_single = false;
  let escape = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (in_double) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') in_double = false;
    } else if (in_single) {
      if (ch === "'") in_single = false;
    } else if (ch === '"') in_double = true;
    else if (ch === "'") in_single = true;
    else if (ch === '[') brackets++;
    else if (ch === ']') brackets--;
    else if (ch === '{') braces++;
    else if (ch === '}') braces--;
  }
  return brackets > 0 || braces > 0;
}

function find_unquoted_char(text: string, target: string): number {
  let in_double = false;
  let in_single = false;
  let escape = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (in_double) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') in_double = false;
    } else if (in_single) {
      if (ch === "'") in_single = false;
    } else if (ch === '"') in_double = true;
    else if (ch === "'") in_single = true;
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
    else if (depth === 0 && ch === target) return i;
  }
  return -1;
}

function split_toml_key_path(path: string): string[] {
  const parts: string[] = [];
  let buf = '';
  let in_double = false;
  let in_single = false;
  let escape = false;
  for (let i = 0; i < path.length; i++) {
    const ch = path[i]!;
    if (in_double) {
      if (escape) {
        buf += ch;
        escape = false;
      } else if (ch === '\\') {
        buf += ch;
        escape = true;
      } else if (ch === '"') {
        in_double = false;
        buf += ch;
      } else buf += ch;
    } else if (in_single) {
      buf += ch;
      if (ch === "'") in_single = false;
    } else if (ch === '"') {
      in_double = true;
      buf += ch;
    } else if (ch === "'") {
      in_single = true;
      buf += ch;
    } else if (ch === '.') {
      const cleaned = unquote_toml_key(buf.trim());
      if (cleaned) parts.push(cleaned);
      buf = '';
    } else {
      buf += ch;
    }
  }
  const cleaned = unquote_toml_key(buf.trim());
  if (cleaned) parts.push(cleaned);
  return parts;
}

function unquote_toml_key(key: string): string {
  if (key.startsWith('"') && key.endsWith('"')) {
    try {
      return JSON.parse(key) as string;
    } catch {
      return key.slice(1, -1);
    }
  }
  if (key.startsWith("'") && key.endsWith("'")) return key.slice(1, -1);
  return key;
}

function split_top_level_commas(text: string): string[] {
  const parts: string[] = [];
  let buf = '';
  let in_double = false;
  let in_single = false;
  let escape = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (in_double) {
      buf += ch;
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') in_double = false;
    } else if (in_single) {
      buf += ch;
      if (ch === "'") in_single = false;
    } else if (ch === '"') {
      in_double = true;
      buf += ch;
    } else if (ch === "'") {
      in_single = true;
      buf += ch;
    } else if (ch === '[' || ch === '{') {
      depth++;
      buf += ch;
    } else if (ch === ']' || ch === '}') {
      depth--;
      buf += ch;
    } else if (depth === 0 && ch === ',') {
      if (buf.trim()) parts.push(buf.trim());
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

function parse_toml_value(raw: string): unknown {
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (/^[+-]?\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  if (raw.startsWith('[') && raw.endsWith(']')) {
    const inner = raw.slice(1, -1).trim();
    if (!inner) return [];
    return split_top_level_commas(inner).map(parse_toml_value);
  }
  if (raw.startsWith('{') && raw.endsWith('}')) {
    const inner = raw.slice(1, -1).trim();
    const table: Record<string, unknown> = {};
    if (!inner) return table;
    for (const part of split_top_level_commas(inner)) {
      const eq = find_unquoted_char(part, '=');
      if (eq === -1) continue;
      const keys = split_toml_key_path(part.slice(0, eq).trim());
      if (!keys.length) continue;
      let target = table;
      for (let i = 0; i < keys.length - 1; i++) {
        target = ensure_table(target, keys[i]!);
      }
      target[keys[keys.length - 1]!] = parse_toml_value(part.slice(eq + 1).trim());
    }
    return table;
  }
  return raw;
}
