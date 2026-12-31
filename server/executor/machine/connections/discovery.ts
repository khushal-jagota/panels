/**
 * What the MCP files of the agent programs hold. These reads can wait for a person or a network,
 * so only `read_main.ts` does them, in a process of its own. `reader.ts` is the way in.
 *
 * - A look never gives a key, a header value or a full address. Only a copy does, for one server.
 * - A login field in a file is dropped at once, and a command that prints a key never runs.
 * - A link is followed only inside `account_home`. An error never holds text of a file.
 */
import { createHash } from 'node:crypto';
import {
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  readdirSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { path_is_within } from '../../../core/path_containment.ts';
import { BUILT_IN_MANIFESTS } from '../../../drivers/built_in_manifests.ts';
import type {
  DriverMcpConfig,
  DriverMcpEnvSyntax,
  DriverManifest,
} from '../../../drivers/core/manifest.ts';
import { home_path } from '../../../drivers/core/paths.ts';
import { compute_key_hash, url_needs_sealing } from '../../../connections/address_fingerprint.ts';
import type {
  FoundConnectionItem,
  FoundKeyState,
  HeaderCopyEntry,
  ObservedRuntimeTool,
} from '../../../connections/found_contracts.ts';
import {
  close_native_descriptor,
  open_directory_components,
  open_directory_descriptor,
  open_relative,
} from '../platform.ts';
import { parse_mcp_config_text } from './parsers.ts';

const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
/** The connection sets these itself, and none of them holds a key. */
const TRANSPORT_HEADERS =
  /^(?:host|content-length|content-type|accept|connection|transfer-encoding|mcp-session-id|mcp-protocol-version)$/i;
const UNPROVEN_VAR_HINT = /\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[^}]+\})|\{env:[^}]+\}/;
export interface ExtractedServer {
  readonly id: string;
  readonly name: string;
  readonly program: string;
  readonly host: string | null;
  readonly kind: 'remote' | 'local';
  readonly key_state: FoundKeyState;
  readonly revision: string;
  readonly key_hash?: string;
  readonly project?: string;
  /** The project folder that it works in. The path stays on this computer. */
  readonly folder?: string;
  /** It stands in a file inside that folder, and not in the settings of the program. */
  readonly in_folder?: true;
  /** It stands in the file of another program that this one also reads. */
  readonly borrowed?: true;
  /** Only a copy gets this. A look drops it before it leaves the process that reads. */
  readonly secret?: {
    readonly endpoint: string;
    readonly endpoint_has_secret: boolean;
    readonly key_hash: string;
    readonly raw_headers: readonly { name: string; value: string; env_var?: string }[];
    readonly bearer_env_var?: string;
    readonly env_syntax: DriverMcpEnvSyntax;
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
  readonly found_hash: string;
  readonly headers: readonly HeaderCopyEntry[];
}

export interface ConnectionCopyReadError {
  readonly ok: false;
  readonly code:
    'changed' | 'missing_env' | 'key_elsewhere' | 'needs_sign_in' | 'not_copyable' | 'unreadable';
  readonly message: string;
  /** For the person who finishes it by hand. Only an address that can hold no key. */
  readonly mcp_address?: string;
  /** The header that the missing key belongs in, if it is not the usual one. */
  readonly header_name?: string;
}

type Environment = Readonly<Record<string, string | undefined>>;
type ReadManifest = Pick<DriverManifest, 'home' | 'mcp_config'>;
export interface ScanRequest {
  readonly account_home: string;
  /** Only the variables of `HOME_VARIABLES`. */
  readonly environment: Environment;
  /** Files that an earlier read still waits for. */
  readonly skip?: readonly string[];
  /** Only the settings of this program, and no folder that they list. */
  readonly only_program?: string;
  /** Folders of runs, each with the program that ran there. */
  readonly folders?: readonly RunFolder[];
}
export interface RunFolder {
  readonly program: string;
  readonly folder: string;
}
export type ScanStep =
  | {
      readonly step: 'reading';
      readonly program: string;
      readonly folder?: string;
      readonly path: string;
    }
  | { readonly step: 'unreadable'; readonly program: string }
  | { readonly step: 'server'; readonly server: ExtractedServer };

const MANIFESTS: readonly ReadManifest[] = BUILT_IN_MANIFESTS.map(({ manifest }) => manifest);
/** The variables that move the settings folder of a program. */
export const HOME_VARIABLES: readonly string[] = [
  ...new Set(MANIFESTS.flatMap(({ home }) => (home ? [home.environment_name] : []))),
];

type SafeReadResult =
  | { readonly status: 'missing' }
  | { readonly status: 'unreadable' }
  | { readonly status: 'ok'; readonly text: string };

function is_obj(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Resolve symlinks on both parent directories (e.g. ~/.claude, ~/.config) and the target file,
 * staying strictly inside this folder. Never includes file contents in errors.
 */
function read_safe_file(inside: string, file_path: string): SafeReadResult {
  let canonical_home: string;
  try {
    canonical_home = realpathSync.native(inside);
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

const own_folder = (
  { home }: ReadManifest,
  account_home: string,
  environment: Environment,
): string =>
  home
    ? home_path(home, environment, account_home, { unset: '||', expand_configured: true })
    : account_home;

/** A program also reads the files above the folder of its run. */
export function folders_above(folder: string, account_home: string): string[] {
  const above: string[] = [];
  const in_home = path_is_within(account_home, folder);
  for (let place = dirname(folder); place !== dirname(place); place = dirname(place)) {
    if (in_home && !(place !== account_home && path_is_within(account_home, place))) break;
    above.push(place);
  }
  return above;
}

function resolve_driver_files(
  manifest: ReadManifest,
  account_home: string,
  environment: Environment,
): string[] {
  const mcp = manifest.mcp_config;
  if (!mcp) return [];
  const files: string[] = [];
  const home_spec = manifest.home;
  const env_override = home_spec ? environment[home_spec.environment_name]?.trim() : undefined;
  const resolved_home = own_folder(manifest, account_home, environment);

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
  environment: Environment,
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
      if (typeof hval !== 'string' || TRANSPORT_HEADERS.test(hname)) continue;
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

  // A variable is not read here, so this value names the reference and not its key.
  const key_hash = compute_key_hash(
    raw_url,
    raw_headers.map((header) => split_header_prefix(header.name, header.value)),
    [
      ...raw_headers.flatMap(({ name, env_var }) => (env_var ? [`${name}=${env_var}`] : [])),
      ...(bearer_env_var ? [bearer_env_var] : []),
    ].sort(),
  );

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
    secret: {
      endpoint: raw_url,
      endpoint_has_secret,
      key_hash,
      raw_headers,
      bearer_env_var,
      env_syntax: mcp.env_syntax,
    },
  };
}

function collect_servers_from_doc(
  doc: Record<string, unknown>,
  mcp: DriverMcpConfig,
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
          if (server) out.push({ ...server, folder: folder_path });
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

/** Says what it reads before each read, because the read can wait for a person. */
export function* scan_servers(request: ScanRequest): Generator<ScanStep> {
  const { account_home, environment } = request;
  const skip = new Set(request.skip);
  const in_projects: { folder: string; mcp: DriverMcpConfig; inside: string }[] = [];
  function* read(
    mcp: DriverMcpConfig,
    path: string,
    format: DriverMcpConfig['format'],
    folder?: string,
    inside = account_home,
  ): Generator<ScanStep, Record<string, unknown> | null> {
    if (skip.has(path)) return null;
    yield { step: 'reading', program: mcp.program_name, ...(folder ? { folder } : {}), path };
    const file = read_safe_file(inside, path);
    if (file.status === 'missing') return null;
    const doc = file.status === 'ok' ? parse_mcp_config_text(file.text, format) : null;
    if (!doc) yield { step: 'unreadable', program: mcp.program_name };
    return doc;
  }
  for (const manifest of MANIFESTS) {
    const mcp = manifest.mcp_config;
    if (!mcp || (request.only_program && request.only_program !== mcp.program_name)) continue;
    yield { step: 'reading', program: mcp.program_name, path: account_home };
    for (const path of resolve_driver_files(manifest, account_home, environment)) {
      const doc = yield* read(mcp, path, mcp.format);
      if (!doc) continue;
      for (const server of collect_servers_from_doc(doc, mcp)) yield { step: 'server', server };
      const listed = mcp.project_dir_files?.dirs_root;
      const folders = listed && !request.only_program && get_dot_path(doc, listed);
      if (is_obj(folders))
        for (const folder of Object.keys(folders))
          in_projects.push({ folder, mcp, inside: account_home });
    }
    const borrowed = mcp.borrowed_files;
    if (borrowed && existsSync(own_folder(manifest, account_home, environment)))
      for (const file of borrowed.files) {
        const doc = yield* read(mcp, join(account_home, file), borrowed.format);
        if (!doc) continue;
        for (const server of collect_servers_from_doc(doc, mcp, undefined, borrowed.server_paths))
          yield { step: 'server', server: { ...server, borrowed: true } };
      }
    for (const { program, folder } of request.folders ?? [])
      if (program === mcp.program_name && mcp.project_dir_files)
        for (const place of [folder, ...folders_above(folder, account_home)])
          if (!in_projects.some((other) => other.mcp === mcp && other.folder === place))
            in_projects.push({
              folder: place,
              mcp,
              // A run can work in a project on another disk.
              inside: path_is_within(account_home, place) ? account_home : place,
            });
  }
  // These come last. A Mac can ask the person about such a folder, and the rest must not wait.
  for (const { folder, mcp, inside } of in_projects) {
    const { files, format, server_paths } = mcp.project_dir_files!;
    const label = basename(folder) || folder;
    for (const file of files) {
      const doc = yield* read(mcp, join(folder, file), format, label, inside);
      if (!doc) continue;
      for (const server of collect_servers_from_doc(doc, mcp, label, server_paths))
        yield { step: 'server', server: { ...server, folder, in_folder: true } };
    }
  }
}

/** One item for each server, without anything secret. */
export function found_items(
  servers: readonly ExtractedServer[],
  observed: readonly ObservedRuntimeTool[],
): FoundConnectionItem[] {
  // Null stands for a server that works in every folder.
  const merged = new Map<
    string,
    { server: ExtractedServer; places: Set<string | null>; borrowed: boolean }
  >();
  for (const server of servers) {
    const place = server.project ?? null;
    const existing = merged.get(server.id);
    const borrowed = server.borrowed === true;
    if (existing) {
      existing.places.add(place);
      existing.borrowed &&= borrowed;
    } else merged.set(server.id, { server, places: new Set([place]), borrowed });
  }
  const items = [...merged.values()].map(({ server, places, borrowed }): FoundConnectionItem => {
    const { id, name, program, host, kind, key_state, revision, key_hash } = server;
    const projects = places.has(null) ? [] : [...places].filter((place) => place !== null);
    return {
      ...{ id, name, program, host, kind, key_state, revision },
      ...(key_hash ? { key_hash } : {}),
      ...(projects.length ? { projects } : {}),
      ...(borrowed ? { borrowed } : {}),
    };
  });
  for (const tool of observed) {
    const id = createHash('sha256')
      .update(JSON.stringify([tool.kind, tool.program, tool.account ?? '', tool.name]))
      .digest('hex')
      .slice(0, 24);
    items.push({
      ...{ id, name: tool.name, program: tool.program, host: null, kind: tool.kind },
      ...{ key_state: 'stays', revision: id },
      ...(tool.account ? { account: tool.account } : {}),
    });
  }
  return items;
}

/** Puts the value of each variable that this one server names in its place. */
export function prepare_copy(
  match: ExtractedServer | null,
  expected_revision: string,
  environment: Environment,
): ConnectionCopyReadResult | ConnectionCopyReadError {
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
  const named_header = raw_headers.find(({ name }) => !/^authorization$/i.test(name));
  const by_hand = {
    // A variable in an address makes no plain word, so that address needs sealing too.
    ...(url_needs_sealing(new URL(endpoint)) ? {} : { mcp_address: endpoint }),
    ...(!bearer_env_var && raw_headers.length === 1 && named_header
      ? { header_name: named_header.name }
      : {}),
  };
  const missing_env = {
    ok: false,
    code: 'missing_env',
    message: 'Its key is not set on this computer.',
    ...by_hand,
  } as const;
  if (match.key_state === 'elsewhere')
    return {
      ok: false,
      code: 'key_elsewhere',
      message: 'Its key is not in the file.',
      ...by_hand,
    };
  if (match.key_state === 'stays')
    return {
      ok: false,
      code: 'needs_sign_in',
      message: 'Its login stays in its program.',
      ...by_hand,
    };

  const resolved_url_res = resolve_env_value(endpoint, env_syntax, environment);
  if (!resolved_url_res.ok) {
    return missing_env;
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
    const val = environment[bearer_env_var];
    if (!val) {
      return missing_env;
    }
    headers.push({ name: 'Authorization', prefix: 'Bearer ', value: val });
  }
  for (const h of raw_headers) {
    if (h.env_var) {
      const val = environment[h.env_var];
      if (!val) {
        return missing_env;
      }
      headers.push(split_header_prefix(h.name, val));
    } else {
      const res = resolve_env_value(h.value, env_syntax, environment);
      if (!res.ok) {
        return missing_env;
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
    key_hash: compute_key_hash(resolved_endpoint, headers),
    found_hash: match.secret.key_hash,
    headers,
  };
}
