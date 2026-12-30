/**
 * Machine-side reader for MCP servers across all supported agent programs.
 *
 * Security invariants:
 * - Scan (`list_found_connections`) NEVER returns keys, header values, or full URLs (host only).
 * - Safe-by-default URL sealing: any URL not in our catalog and not made purely of plain short
 *   path words (such as `mcp` or `sse`) is treated as secret-bearing and sealed.
 * - Inline login fields (`oauth`, `oauth_client_secret`, etc.) are dropped immediately on read.
 * - Command helpers (`headersHelper`, `!command`) are never executed.
 * - Environment variables are NEVER read during scan; during copy, only the single named variable
 *   for that specific server is read.
 * - Symlinks on parent folders (e.g. ~/.claude, ~/.config) and files are resolved strictly within
 *   account_home. Unreadable files report only the program name, never any file contents.
 */
import { createHash } from 'node:crypto';
import { constants, fstatSync, lstatSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { path_is_within } from '../../../core/path_containment.ts';
import { BUILT_IN_MANIFESTS } from '../../../drivers/built_in_manifests.ts';
import type {
  DriverMcpConfig,
  DriverMcpEnvSyntax,
  DriverManifest,
} from '../../../drivers/core/manifest.ts';
import { home_path } from '../../../drivers/core/paths.ts';
import { SIGN_IN_ADDRESSES } from '../../../connections/catalog/sign_in_addresses.ts';
import type {
  FoundConnectionItem,
  FoundKeyState,
  HeaderCopyEntry,
  MachineFoundConnections,
  ObservedRuntimeTool,
} from '../../../connections/found_contracts.ts';
import {
  close_native_descriptor,
  open_directory_components,
  open_directory_descriptor,
  open_relative,
} from '../platform.ts';
import { list_observed_runtime_tools } from './observed_tools.ts';
import { parse_mcp_config_text } from './parsers.ts';

const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const UNPROVEN_VAR_HINT = /\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[^}]+\})|\{env:[^}]+\}/;
/** Plain short path words allowed in an unsealed MCP URL (no UUIDs, no base64, no mixed-case tokens). */
const SAFE_PATH_SEGMENT = /^(?:[a-z]{1,12}|v[0-9]{1,2})$/;
const KNOWN_CATALOG_URLS = new Set(
  Object.values(SIGN_IN_ADDRESSES).map((addr) => {
    try {
      const u = new URL(addr);
      return u.origin + u.pathname.replace(/\/+$/, '');
    } catch {
      return addr;
    }
  }),
);

interface ExtractedServer {
  readonly id: string;
  readonly name: string;
  readonly program: string;
  readonly host: string | null;
  readonly kind: 'remote' | 'local';
  readonly key_state: FoundKeyState;
  readonly revision: string;
  readonly key_hash?: string;
  readonly project?: string;
  /** Secret fields kept strictly in machine memory during a copy operation; never returned by list. */
  readonly secret?: {
    readonly endpoint: string;
    readonly endpoint_has_secret: boolean;
    readonly key_hash: string;
    readonly raw_headers: readonly { name: string; value: string; env_var?: string }[];
    readonly bearer_env_var?: string;
    readonly env_syntax: DriverMcpEnvSyntax;
    readonly no_auth: boolean;
  };
}

export interface ConnectionCopyReadResult {
  readonly ok: true;
  readonly id: string;
  readonly revision: string;
  readonly name: string;
  readonly host: string;
  readonly endpoint: string;
  readonly endpoint_has_secret: boolean;
  readonly key_hash: string;
  readonly headers: readonly HeaderCopyEntry[];
  readonly no_auth: boolean;
}

export interface ConnectionCopyReadError {
  readonly ok: false;
  readonly code: 'changed' | 'missing_env' | 'not_copyable' | 'unreadable';
  readonly message: string;
}

export interface DiscoveryEnvironment {
  readonly account_home: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly manifests?: readonly Pick<DriverManifest, 'home' | 'mcp_config'>[];
  readonly observed_tools?: readonly ObservedRuntimeTool[];
}

type SafeReadResult =
  | { readonly status: 'missing' }
  | { readonly status: 'unreadable' }
  | { readonly status: 'ok'; readonly text: string };

function is_obj(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Resolve symlinks on both parent directories (e.g. ~/.claude, ~/.config) and the target file,
 * staying strictly inside `account_home`. Never includes file contents in errors.
 */
function read_safe_file(account_home: string, file_path: string): SafeReadResult {
  let canonical_home: string;
  try {
    canonical_home = realpathSync.native(account_home);
  } catch {
    return { status: 'missing' };
  }

  let resolved: string;
  try {
    resolved = realpathSync.native(file_path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      // Check if a broken symlink exists at file_path itself.
      try {
        lstatSync(file_path);
        return { status: 'unreadable' };
      } catch {
        return { status: 'missing' };
      }
    }
    return { status: 'unreadable' };
  }

  if (!path_is_within(canonical_home, resolved) || resolved === canonical_home) {
    return { status: 'unreadable' };
  }

  const rel = relative(canonical_home, resolved);
  const parts = rel.split('/').filter(Boolean);
  const name = parts.pop();
  if (!name) return { status: 'unreadable' };

  try {
    const home_fd = open_directory_descriptor(canonical_home);
    try {
      const parent_fd = parts.length ? open_directory_components(home_fd, parts) : home_fd;
      try {
        const fd = open_relative(
          parent_fd,
          name,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const file_stat = fstatSync(fd);
          if (!file_stat.isFile() || file_stat.size > MAX_CONFIG_BYTES) {
            return { status: 'unreadable' };
          }
          const buf = Buffer.alloc(file_stat.size);
          let offset = 0;
          while (offset < buf.length) {
            const n = readSync(fd, buf, offset, buf.length - offset, null);
            if (!n) break;
            offset += n;
          }
          return { status: 'ok', text: buf.subarray(0, offset).toString('utf8') };
        } finally {
          close_native_descriptor(fd);
        }
      } finally {
        if (parent_fd !== home_fd) close_native_descriptor(parent_fd);
      }
    } finally {
      close_native_descriptor(home_fd);
    }
  } catch {
    return { status: 'unreadable' };
  }
}

function resolve_driver_files(
  manifest: Pick<DriverManifest, 'home' | 'mcp_config'>,
  account_home: string,
  environment: Readonly<Record<string, string | undefined>>,
): string[] {
  const mcp = manifest.mcp_config;
  if (!mcp) return [];
  const files: string[] = [];
  const home_spec = manifest.home;
  const env_override = home_spec ? environment[home_spec.environment_name]?.trim() : undefined;
  const resolved_home = home_spec
    ? home_path(home_spec, environment, account_home, { unset: '||', expand_configured: true })
    : account_home;

  if (mcp.account_home_files && (!env_override || mcp.files.length === 0)) {
    for (const rel of mcp.account_home_files) files.push(join(account_home, rel));
  }
  if (env_override || !mcp.account_home_files) {
    for (const rel of mcp.files) files.push(join(resolved_home, rel));
  }
  if (mcp.extra_file_globs) {
    for (const glob of mcp.extra_file_globs) {
      const base = glob.base === 'home' ? resolved_home : account_home;
      files.push(...expand_simple_glob(base, glob.pattern));
    }
  }
  return [...new Set(files)];
}

/** Expand simple single-star patterns like `config.d/*.toml` or `.omp/profiles/*\/agent/mcp.json`. */
function expand_simple_glob(base: string, pattern: string): string[] {
  const segments = pattern.split('/');
  let dirs = [base];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const is_last = i === segments.length - 1;
    const next: string[] = [];
    for (const dir of dirs) {
      if (!seg.includes('*')) {
        next.push(join(dir, seg));
        continue;
      }
      const regex = new RegExp(
        '^' + seg.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^/]+') + '$',
      );
      try {
        for (const entry of readdirSync(dir)) {
          if (entry.startsWith('.') || !regex.test(entry)) continue;
          const full = join(dir, entry);
          if (is_last || lstatSync(full).isDirectory()) next.push(full);
        }
      } catch {
        // Folder absent or unreadable.
      }
    }
    dirs = next;
  }
  return dirs;
}

function get_dot_path(obj: Record<string, unknown>, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (!is_obj(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

/**
 * Safe-by-default check: an MCP URL is plain ONLY if it has no query, fragment, or userinfo, AND
 * either matches a known catalog address or has only plain short path words (e.g. `mcp`, `sse`, `v1`).
 * Everything else (UUIDs, base64 tokens, mixed-case IDs, query params, userinfo) is sealed.
 */
export function url_needs_sealing(url: URL): boolean {
  if (url.search || url.hash || url.username || url.password) return true;
  const normalized = url.origin + url.pathname.replace(/\/+$/, '');
  if (KNOWN_CATALOG_URLS.has(normalized)) return false;
  const segments = url.pathname.split('/').filter(Boolean);
  for (const segment of segments) {
    if (!SAFE_PATH_SEGMENT.test(segment)) return true;
  }
  return false;
}

interface VarAnalysis {
  readonly has_var: boolean;
  readonly has_command: boolean;
  readonly has_unproven_var: boolean;
}

function analyze_value(
  value: string,
  syntax: DriverMcpEnvSyntax,
  bang_command: boolean | undefined,
): VarAnalysis {
  if (bang_command && value.startsWith('!')) {
    return { has_var: false, has_command: true, has_unproven_var: false };
  }
  if (syntax === 'unproven') {
    return {
      has_var: false,
      has_command: false,
      has_unproven_var: UNPROVEN_VAR_HINT.test(value),
    };
  }
  if (syntax === 'literal') {
    return { has_var: false, has_command: false, has_unproven_var: false };
  }
  if (syntax === 'env_brace') {
    return {
      has_var: /\{env:[A-Za-z_][A-Za-z0-9_]*\}/.test(value),
      has_command: false,
      has_unproven_var: false,
    };
  }
  if (syntax === 'dollar_brace_upper') {
    return {
      has_var: /\$\{[A-Z_][A-Z0-9_]*\}/.test(value),
      has_command: false,
      has_unproven_var: false,
    };
  }
  if (syntax === 'dollar_brace_strict') {
    return {
      has_var: /\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(value),
      has_command: false,
      has_unproven_var: false,
    };
  }
  if (syntax === 'dollar_or_env_brace') {
    return {
      has_var: /\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}/.test(value),
      has_command: false,
      has_unproven_var: false,
    };
  }
  if (syntax === 'dollar_var') {
    return {
      has_var: /\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\})/.test(value),
      has_command: false,
      has_unproven_var: false,
    };
  }
  // dollar_brace: ${VAR} or ${VAR:-default}
  return {
    has_var: /\$\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}/.test(value),
    has_command: false,
    has_unproven_var: false,
  };
}

/** Resolve variable references in a string using ONLY the named variables (never listing the env). */
function resolve_env_value(
  value: string,
  syntax: DriverMcpEnvSyntax,
  environment: Readonly<Record<string, string | undefined>>,
): { ok: true; value: string } | { ok: false } {
  let missing = false;
  const lookup = (name: string, fallback?: string): string => {
    const found = environment[name];
    if (found !== undefined && found !== '') return found;
    if (fallback !== undefined) return fallback;
    missing = true;
    return '';
  };

  let resolved = value;
  if (syntax === 'env_brace') {
    resolved = value.replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, n: string) => lookup(n));
  } else if (syntax === 'dollar_brace_upper') {
    resolved = value.replace(/\$\{([A-Z_][A-Z0-9_]*)\}/g, (_, n: string) => lookup(n));
  } else if (syntax === 'dollar_brace_strict') {
    resolved = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, n: string) => lookup(n));
  } else if (syntax === 'dollar_or_env_brace') {
    resolved = value.replace(/\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, n: string) =>
      lookup(n),
    );
  } else if (syntax === 'dollar_var') {
    resolved = value.replace(
      /\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\})/g,
      (_, bare: string | undefined, braced: string | undefined, def: string | undefined) =>
        lookup(bare ?? braced!, def),
    );
  } else if (syntax === 'dollar_brace') {
    resolved = value.replace(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
      (_, n: string, def: string | undefined) => lookup(n, def),
    );
  }
  return missing ? { ok: false } : { ok: true, value: resolved };
}

function split_header_prefix(name: string, value: string): HeaderCopyEntry {
  if (name.toLowerCase() === 'authorization') {
    const match = /^(Bearer |Basic |Token )(.+)$/i.exec(value);
    if (match) return { name, prefix: match[1]!, value: match[2]! };
  }
  return { name, prefix: '', value };
}

/** One-way fingerprint of a server's endpoint + credentials for cross-program/reload deduplication. */
function compute_key_hash(
  host: string,
  endpoint: string,
  headers: readonly { name: string; value: string; env_var?: string }[],
  bearer_env_var?: string,
): string {
  const normalized_headers = [...headers]
    .map((h) => [h.name.toLowerCase(), h.value, h.env_var ?? ''])
    .sort((a, b) => a[0]!.localeCompare(b[0]!));
  return createHash('sha256')
    .update(
      JSON.stringify([
        'rs-mcp-fp',
        host.toLowerCase(),
        endpoint,
        normalized_headers,
        bearer_env_var ?? '',
      ]),
    )
    .digest('hex')
    .slice(0, 24);
}

function extract_one_server(
  name: string,
  raw_entry: Record<string, unknown>,
  mcp: DriverMcpConfig,
  project?: string,
): ExtractedServer | null {
  // Drop inline login fields immediately in machine code before anything inspects them.
  let had_inline_login = false;
  const entry: Record<string, unknown> = {};
  const strip_set = new Set(mcp.strip_login_keys ?? []);
  for (const [k, v] of Object.entries(raw_entry)) {
    if (strip_set.has(k)) {
      if (v !== null && v !== undefined && v !== false) had_inline_login = true;
      continue;
    }
    entry[k] = v;
  }

  // Unwrap nested `transport` object (e.g. Cline) if present.
  const transport = mcp.nested_transport && is_obj(entry.transport) ? entry.transport : null;
  const source = transport ? { ...entry, ...transport } : entry;

  if (source.disabled === true || source.enabled === false) return null;

  const is_managed_gateway = Boolean(
    mcp.managed_gateway_field && source[mcp.managed_gateway_field],
  );

  const url_fields = mcp.url_fields ?? ['url'];
  let raw_url: string | null = null;
  for (const field of url_fields) {
    if (typeof source[field] === 'string' && source[field].trim()) {
      raw_url = source[field].trim();
      break;
    }
  }

  if (!raw_url) {
    if (!source.command && !is_managed_gateway) return null;
    const rev = createHash('sha256')
      .update(
        JSON.stringify([mcp.program_name, name, 'local', source.command ?? '', project ?? '']),
      )
      .digest('hex')
      .slice(0, 24);
    const id = createHash('sha256')
      .update(JSON.stringify([mcp.program_name, name, 'local', rev]))
      .digest('hex')
      .slice(0, 24);
    return {
      id,
      name,
      program: mcp.program_name,
      host: null,
      kind: 'local',
      key_state: is_managed_gateway ? 'stays' : 'elsewhere',
      revision: rev,
      ...(project ? { project } : {}),
    };
  }

  let parsed_url: URL;
  try {
    parsed_url = new URL(raw_url);
  } catch {
    return null;
  }
  if (parsed_url.protocol !== 'https:' && parsed_url.protocol !== 'http:') return null;

  const host = parsed_url.host;
  const url_var = analyze_value(raw_url, mcp.env_syntax, mcp.bang_command_values);
  const endpoint_has_secret =
    !url_var.has_var && !url_var.has_unproven_var && url_needs_sealing(parsed_url);

  const headers_field = mcp.headers_field ?? 'headers';
  const raw_headers: { name: string; value: string; env_var?: string }[] = [];
  let has_command_helper = Boolean(mcp.headers_helper_field && source[mcp.headers_helper_field]);
  let has_var = url_var.has_var;
  let has_unproven_var = url_var.has_unproven_var;
  if (url_var.has_command) has_command_helper = true;

  if (is_obj(source[headers_field])) {
    for (const [hname, hval] of Object.entries(source[headers_field])) {
      if (typeof hval !== 'string') continue;
      const analysis = analyze_value(hval, mcp.env_syntax, mcp.bang_command_values);
      if (analysis.has_command) has_command_helper = true;
      if (analysis.has_var) has_var = true;
      if (analysis.has_unproven_var) has_unproven_var = true;
      raw_headers.push({ name: hname, value: hval });
    }
  }

  let bearer_env_var: string | undefined;
  const bearer_raw = mcp.bearer_env_field ? source[mcp.bearer_env_field] : undefined;
  if (typeof bearer_raw === 'string' && bearer_raw.trim()) {
    bearer_env_var = bearer_raw.trim();
    has_var = true;
  }
  const header_env_raw = mcp.header_env_field ? source[mcp.header_env_field] : undefined;
  if (is_obj(header_env_raw)) {
    for (const [hname, env_name] of Object.entries(header_env_raw)) {
      if (typeof env_name === 'string' && env_name.trim()) {
        raw_headers.push({ name: hname, value: '', env_var: env_name.trim() });
        has_var = true;
      }
    }
  }

  let key_state: FoundKeyState;
  if (had_inline_login || is_managed_gateway) {
    key_state = 'stays';
  } else if (has_command_helper || has_unproven_var) {
    key_state = 'elsewhere';
  } else if (has_var) {
    key_state = 'in_env';
  } else if (endpoint_has_secret) {
    key_state = 'in_address';
  } else if (raw_headers.length > 0) {
    key_state = 'in_file';
  } else {
    key_state = 'none';
  }

  const key_hash = compute_key_hash(host, raw_url, raw_headers, bearer_env_var);

  const revision = createHash('sha256')
    .update(
      JSON.stringify([
        mcp.program_name,
        name,
        raw_url,
        key_state,
        raw_headers,
        bearer_env_var ?? '',
      ]),
    )
    .digest('hex')
    .slice(0, 24);

  // Deduplication ID intentionally excludes `project` so identical servers across projects merge into one row.
  const id = createHash('sha256')
    .update(JSON.stringify([mcp.program_name, name, host, revision]))
    .digest('hex')
    .slice(0, 24);

  const can_copy =
    key_state === 'in_file' ||
    key_state === 'in_env' ||
    key_state === 'in_address' ||
    key_state === 'none';

  return {
    id,
    name,
    program: mcp.program_name,
    host,
    kind: 'remote',
    key_state,
    revision,
    key_hash,
    ...(project ? { project } : {}),
    ...(can_copy
      ? {
          secret: {
            endpoint: raw_url,
            endpoint_has_secret,
            key_hash,
            raw_headers,
            bearer_env_var,
            env_syntax: mcp.env_syntax,
            no_auth: key_state === 'none',
          },
        }
      : {}),
  };
}

function collect_servers_from_doc(
  doc: Record<string, unknown>,
  mcp: DriverMcpConfig,
  account_home: string,
  unreadable_programs: Set<string>,
  override_project?: string,
  override_paths?: readonly string[],
): ExtractedServer[] {
  const out: ExtractedServer[] = [];
  const seen_names = new Set<string>();
  const paths = override_paths ?? mcp.server_paths;

  for (const path of paths) {
    const container = get_dot_path(doc, path);
    if (mcp.list_entries && Array.isArray(container)) {
      for (const item of container) {
        if (!is_obj(item) || typeof item.name !== 'string' || !item.name.trim()) continue;
        const server = extract_one_server(item.name.trim(), item, mcp, override_project);
        if (server) out.push(server);
      }
      continue;
    }
    if (!is_obj(container)) continue;
    for (const [name, value] of Object.entries(container)) {
      if (
        name === 'servers' &&
        path === 'mcp' &&
        is_obj(value) &&
        !('url' in value) &&
        !('command' in value)
      )
        continue;
      if (!is_obj(value) || seen_names.has(name)) continue;
      seen_names.add(name);
      const server = extract_one_server(name, value, mcp, override_project);
      if (server) out.push(server);
    }
  }

  if (!override_project && mcp.project_servers) {
    const projects = get_dot_path(doc, mcp.project_servers.root);
    if (is_obj(projects)) {
      for (const [folder_path, project_config] of Object.entries(projects)) {
        if (!is_obj(project_config)) continue;
        const servers = project_config[mcp.project_servers.nested_key];
        if (!is_obj(servers)) continue;
        const folder_label = basename(folder_path) || folder_path;
        for (const [name, value] of Object.entries(servers)) {
          if (!is_obj(value)) continue;
          const server = extract_one_server(name, value, mcp, folder_label);
          if (server) out.push(server);
        }
      }
    }
  }

  // Project-local MCP files (such as `.mcp.json` or `.codex/config.toml`) in folders listed by the program.
  if (!override_project && mcp.project_dir_files) {
    const dirs = get_dot_path(doc, mcp.project_dir_files.dirs_root);
    if (is_obj(dirs)) {
      for (const folder_path of Object.keys(dirs)) {
        const folder_label = basename(folder_path) || folder_path;
        for (const rel of mcp.project_dir_files.files) {
          const read = read_safe_file(account_home, join(folder_path, rel));
          if (read.status === 'missing') continue;
          if (read.status === 'unreadable') {
            unreadable_programs.add(mcp.program_name);
            continue;
          }
          const subdoc = parse_mcp_config_text(read.text, mcp.project_dir_files.format);
          if (!subdoc) {
            unreadable_programs.add(mcp.program_name);
            continue;
          }
          out.push(
            ...collect_servers_from_doc(
              subdoc,
              mcp,
              account_home,
              unreadable_programs,
              folder_label,
              mcp.project_dir_files.server_paths,
            ),
          );
        }
      }
    }
  }

  if (!override_project && mcp.agent_list_servers) {
    const list = doc[mcp.agent_list_servers.list_key];
    if (Array.isArray(list)) {
      for (const agent of list) {
        if (!is_obj(agent)) continue;
        const label =
          typeof agent[mcp.agent_list_servers.name_key] === 'string'
            ? (agent[mcp.agent_list_servers.name_key] as string).trim()
            : 'agent';
        const servers = agent[mcp.agent_list_servers.servers_key];
        if (!Array.isArray(servers)) continue;
        for (const item of servers) {
          if (!is_obj(item) || typeof item.name !== 'string' || !item.name.trim()) continue;
          const server = extract_one_server(item.name.trim(), item, mcp, label);
          if (server) out.push(server);
        }
      }
    }
  }

  return out;
}

function scan_all_servers(env: DiscoveryEnvironment): {
  readonly servers: ExtractedServer[];
  readonly unreadable_programs: string[];
} {
  const manifests = env.manifests ?? BUILT_IN_MANIFESTS.map((d) => d.manifest);
  const merged = new Map<string, ExtractedServer & { projects_list: string[] }>();
  const unreadable_programs = new Set<string>();

  for (const manifest of manifests) {
    const mcp = manifest.mcp_config;
    if (!mcp) continue;
    const files = resolve_driver_files(manifest, env.account_home, env.environment);
    for (const file_path of files) {
      const read = read_safe_file(env.account_home, file_path);
      if (read.status === 'missing') continue;
      if (read.status === 'unreadable') {
        unreadable_programs.add(mcp.program_name);
        continue;
      }
      const doc = parse_mcp_config_text(read.text, mcp.format);
      if (!doc) {
        unreadable_programs.add(mcp.program_name);
        continue;
      }
      for (const server of collect_servers_from_doc(
        doc,
        mcp,
        env.account_home,
        unreadable_programs,
      )) {
        const existing = merged.get(server.id);
        if (existing) {
          if (server.project && !existing.projects_list.includes(server.project)) {
            existing.projects_list.push(server.project);
          }
          continue;
        }
        merged.set(server.id, {
          ...server,
          projects_list: server.project ? [server.project] : [],
        });
      }
    }
  }

  return {
    servers: [...merged.values()].map(({ projects_list, ...rest }) => ({
      ...rest,
      ...(projects_list.length ? { project: projects_list.join(', ') } : {}),
    })),
    unreadable_programs: [...unreadable_programs].sort(),
  };
}

/** Secret-free list of MCP servers and observed runtime account/plugin tools on this machine. */
export function list_found_connections(
  env: DiscoveryEnvironment,
  options: { include_runtime_tools?: boolean } = {},
): MachineFoundConnections {
  const manifests = env.manifests ?? BUILT_IN_MANIFESTS.map((d) => d.manifest);
  const merged = new Map<string, { item: FoundConnectionItem; projects: string[] }>();
  const unreadable_programs = new Set<string>();

  for (const manifest of manifests) {
    const mcp = manifest.mcp_config;
    if (!mcp) continue;
    const files = resolve_driver_files(manifest, env.account_home, env.environment);
    for (const file_path of files) {
      const read = read_safe_file(env.account_home, file_path);
      if (read.status === 'missing') continue;
      if (read.status === 'unreadable') {
        unreadable_programs.add(mcp.program_name);
        continue;
      }
      const doc = parse_mcp_config_text(read.text, mcp.format);
      if (!doc) {
        unreadable_programs.add(mcp.program_name);
        continue;
      }
      for (const server of collect_servers_from_doc(
        doc,
        mcp,
        env.account_home,
        unreadable_programs,
      )) {
        const existing = merged.get(server.id);
        if (existing) {
          if (server.project && !existing.projects.includes(server.project)) {
            existing.projects.push(server.project);
          }
          continue;
        }
        merged.set(server.id, {
          item: {
            id: server.id,
            name: server.name,
            program: server.program,
            host: server.host,
            kind: server.kind,
            key_state: server.key_state,
            revision: server.revision,
            ...(server.key_hash ? { key_hash: server.key_hash } : {}),
          },
          projects: server.project ? [server.project] : [],
        });
      }
    }
  }

  const items: FoundConnectionItem[] = [...merged.values()].map(({ item, projects }) => ({
    ...item,
    ...(projects.length ? { projects } : {}),
  }));

  if (options.include_runtime_tools !== false) {
    const observed = env.observed_tools ?? list_observed_runtime_tools();
    for (const tool of observed) {
      const id = createHash('sha256')
        .update(JSON.stringify([tool.kind, tool.program, tool.account ?? '', tool.name]))
        .digest('hex')
        .slice(0, 24);
      items.push({
        id,
        name: tool.name,
        program: tool.program,
        host: null,
        kind: tool.kind,
        key_state: 'stays',
        revision: id,
        ...(tool.account ? { account: tool.account } : {}),
      });
    }
  }

  return {
    items,
    unreadable_programs: [...unreadable_programs].sort(),
  };
}

/**
 * Re-read one specific server after the User presses Copy or Bring.
 * Resolves any referenced environment variable by name. Never logs or persists the result.
 */
export function read_connection_for_copy(
  env: DiscoveryEnvironment,
  id: string,
  expected_revision: string,
): ConnectionCopyReadResult | ConnectionCopyReadError {
  const { servers } = scan_all_servers(env);
  const match = servers.find((s) => s.id === id);
  if (!match || match.revision !== expected_revision) {
    return {
      ok: false,
      code: 'changed',
      message: 'This connection changed on the computer. Look again before copying.',
    };
  }
  if (!match.secret || !match.host) {
    return {
      ok: false,
      code: 'not_copyable',
      message: 'This connection cannot be copied automatically.',
    };
  }

  const { endpoint, raw_headers, bearer_env_var, env_syntax } = match.secret;

  const resolved_url_res = resolve_env_value(endpoint, env_syntax, env.environment);
  if (!resolved_url_res.ok) {
    return {
      ok: false,
      code: 'missing_env',
      message: 'Its key is not set on this computer.',
    };
  }
  const resolved_endpoint = resolved_url_res.value;
  let parsed_endpoint: URL;
  try {
    parsed_endpoint = new URL(resolved_endpoint);
  } catch {
    return {
      ok: false,
      code: 'unreadable',
      message: 'This connection address could not be read.',
    };
  }
  const endpoint_has_secret = url_needs_sealing(parsed_endpoint);

  const headers: HeaderCopyEntry[] = [];
  if (bearer_env_var) {
    const val = env.environment[bearer_env_var];
    if (!val) {
      return {
        ok: false,
        code: 'missing_env',
        message: 'Its key is not set on this computer.',
      };
    }
    headers.push({ name: 'Authorization', prefix: 'Bearer ', value: val });
  }
  for (const h of raw_headers) {
    if (h.env_var) {
      const val = env.environment[h.env_var];
      if (!val) {
        return {
          ok: false,
          code: 'missing_env',
          message: 'Its key is not set on this computer.',
        };
      }
      headers.push(split_header_prefix(h.name, val));
    } else {
      const res = resolve_env_value(h.value, env_syntax, env.environment);
      if (!res.ok) {
        return {
          ok: false,
          code: 'missing_env',
          message: 'Its key is not set on this computer.',
        };
      }
      headers.push(split_header_prefix(h.name, res.value));
    }
  }

  return {
    ok: true,
    id: match.id,
    revision: match.revision,
    name: match.name,
    host: parsed_endpoint.host,
    endpoint: resolved_endpoint,
    endpoint_has_secret,
    key_hash: match.secret.key_hash,
    headers,
    no_auth: headers.length === 0 && !endpoint_has_secret,
  };
}
