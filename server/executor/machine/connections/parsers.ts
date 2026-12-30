/** Secret-safe parsers for JSON, JSONC, TOML, and YAML agent MCP configuration files. */
import { parse as parse_toml } from 'smol-toml';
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
function strip_jsonc(input: string): string {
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
