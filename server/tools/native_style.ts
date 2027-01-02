import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Finding {
  path: string;
  line: number;
  message: string;
}
const flock_owner = 'server/core/locks/flock.ts';
const removed_python_helpers =
  /\b(?:python_(?:(?:string_)?repr(?:_unicode)?|truth|sum|json_equal|os_error_message)|posix_child_path|os_errors|value_error)\b/;
const retired_python_error_class =
  /\b(?:ValueError|KeyError|PydanticSerializationError|CalledProcessError)\b/;
const fake_python_error_name =
  /(?:\.name\s*(?:={1,3}|!={1,2})|\bname\s*:)\s*['"](?:ValueError|RuntimeError|OSError|FileNotFoundError|PermissionError|NotADirectoryError|IsADirectoryError|JSONDecodeError|KeyError|IndexError|OverflowError|UnicodeDecodeError|UnicodeEncodeError|PydanticSerializationError|CalledProcessError|BlockingIOError)['"]/;

/**
 * The only ways into Connections from outside, with the files that can use each one. Null is any
 * file. No permit, no login and no place of the key file leaves through these.
 */
const connection_doors: Readonly<Record<string, RegExp | null>> = {
  'service.ts': null,
  'contracts.ts': null,
  'found_contracts.ts': null,
  'connected.ts': null,
  'waiting.ts': null,
  'configuration.ts': null,
  'keys/index.ts': null,
  /** Only the sign-ins of the home read its private texts. */
  'private_texts.ts': /^server\/(?:agent_sign_ins\/|core\/server_services\.ts$)/,
  'home_files.ts': /^server\/(?:environments\/(?:backup|server_state)|server_move)\//,
  'compose.ts': /^server\/core\/server_services\.ts$/,
  'routes.ts': /^server\/core\/server_services\.ts$/,
  'found_routes.ts': /^server\/core\/server_services\.ts$/,
  'found_marks.ts': /^server\/core\/server_services\.ts$/,
  'service_match.ts': /^server\/executor\/machine\/connections\/old_copies\.ts$/,
  'old_copies.ts':
    /^server\/executor\/(?:home_runs|machine\/(?:host\/service|runner\/contracts|testing\/connection_discovery))\.ts$/,
  'address_fingerprint.ts':
    /^server\/executor\/machine\/(?:connections\/discovery|testing\/connection_discovery)\.ts$/,
  'reader.ts': /^server\/executor\/machine\//,
  'read_main.ts': /^server\/(?:executor\/machine\/|environments\/release\/configuration\.ts$)/,
  'copy_inbox.ts': /^server\/(?:app\.ts$|core\/server_services\.ts$|executor\/app_transport\.ts$)/,
  'observed_tools.ts': /^server\/(?:drivers\/|executor\/machine\/)/,
  'discovery.ts': /^server\/executor\/machine\//,
  'keys/requests/routes.ts': /^server\/core\/server_services\.ts$/,
  'keys/requests/service.ts': /^server\/core\/server_services\.ts$/,
  'keys/routes.ts': /^server\/areas\.ts$/,
  'keys/requests/data.ts': /^server\/areas\.ts$/,
  'cards/data.ts': /^server\/areas\.ts$/,
  'restored.ts': /^server\/(?:areas|core\/server_services)\.ts$/,
  'copies.ts': /^server\/(?:app\.ts$|cloud\/data\.ts$|executor\/app_transport\.ts$|machines\/)/,
  'request.ts': /^server\/executor\/machine\/ipc\//,
  'replica/door.ts': /^server\/(?:executor\/machine|github\/relay)\//,
  'replica/contracts.ts': /^server\/executor\/(?:app_transport\.ts$|machine\/transport\/)/,
  'cli/index.ts': /^server\/cli\/main\.ts$/,
  'keys/cli/index.ts': /^server\/cli\/main\.ts$/,
};
const connection_path = /['"`][^'"`\s]*\bconnections\/([\w/.-]+\.ts)['"`]/;
const connector_package = /['"`]@oomol-lab\/open-connector/;
/** `areas.ts` puts two of these records into the conversations, and has no SQL. */
const connection_tables =
  /\bconnection_(?:accounts|copies|tool_choices|permission_changes|cards|card_delivery_attempts|files|dangerous_mode|store|keys|key_values|keys_to_move|key_requests|key_request_delivery_attempts|private_texts)\b/;
const connection_table_owners =
  /^server\/(?:areas\.ts$|connections\/|core\/database\/schema_steps\/|environments\/updates\/installer\/testing\/|tools\/)|\.test\.ts$/;
const connector_import = /['"][^'"]*\bconnector\/(?:client|process|child)\.ts['"]/;
const connector_owners =
  /^server\/connections\/(?:connector\/|accounts\/|act\.ts$|replica\/machine\.ts$|service\.ts$|compose\.ts$|testing\/(?:connector_borders|found_connections|plain_addresses)\.ts$)/;
const permission_tables = /\bconnection_(?:tool_choices|permission_changes|dangerous_mode)\b/;
const permission_table_owners =
  /^server\/(?:connections\/permissions\/|core\/database\/schema_steps\/|environments\/updates\/installer\/testing\/|tools\/)|\.test\.ts$/;
/** For one line, or for one whole import that has more lines. */
export function goes_around_connections(path: string, text: string, imported: boolean): boolean {
  if (connection_tables.test(text) && !connection_table_owners.test(path)) return true;
  if (!path.startsWith('server/connections/') && !path.endsWith('.test.ts')) {
    const door = connection_path.exec(text)?.[1];
    if (door && connection_doors[door] !== null && !connection_doors[door]?.test(path)) return true;
    if (connector_package.test(text)) return true;
  }
  return passes_permissions(path, text, imported);
}
function passes_permissions(path: string, text: string, imported: boolean): boolean {
  if (permission_tables.test(text) && !permission_table_owners.test(path)) return true;
  if (!imported || path.endsWith('.test.ts')) return false;
  if (!path.startsWith('server/connections/')) return false;
  // A type cannot act.
  return (
    !/^\s*import type\b/.test(text) && connector_import.test(text) && !connector_owners.test(path)
  );
}

/** Each of these folders of `server/` has one door, its `index.ts`. `areas.ts` adds its routes. */
const modules_with_one_door = ['things', 'notebook'];
/** Other parts can read the view `thing_state` in their own questions. */
const thing_tables = /\bthing_(?:acts|answers|lines|line_things|outside_ids|merges)\b/;
const thing_table_owners =
  /^server\/(?:things\/|core\/database\/schema_steps\/|environments\/updates\/installer\/testing\/|tools\/)|\.test\.ts$/;
function goes_around_a_door(path: string, text: string): boolean {
  const [, name, file] = /['"`](?:\.{1,2}\/)+(\w+)\/([\w/.-]+\.ts)['"`]/.exec(text) ?? [];
  return (
    modules_with_one_door.includes(name!) &&
    file !== 'index.ts' &&
    !(file === 'routes.ts' && path === 'server/areas.ts') &&
    !path.startsWith(`server/${name}/`)
  );
}

/** A read for a page in the main line. While it runs, every screen and agent waits. */
function reads_page_in_main_line(path: string, text: string): boolean {
  if (/\.test\.ts$|\/testing\//.test(path)) return false;
  if (path === 'server/resource_versions/registry.ts') return /^\s*new \w+\(/.test(text);
  return /routes\.ts$/.test(path) && /\bdatabase\.read\(/.test(text);
}
const short_read_reason = /\/\/ Short read: \S/;

export function native_style_findings(diff: string): Finding[] {
  const findings: Finding[] = [];
  let path = '',
    line = 0,
    above = '';
  for (const entry of diff.split('\n')) {
    if (entry.startsWith('+++ b/')) {
      path = entry.slice(6);
      continue;
    }
    const hunk = /^@@ .* \+(\d+)(?:,\d+)? @@/.exec(entry);
    if (hunk) {
      line = Number(hunk[1]);
      above = '';
      continue;
    }
    if (!entry.startsWith('+')) {
      if (entry.startsWith(' ')) {
        line++;
        above = entry;
      }
      continue;
    }
    const text = entry.slice(1),
      at = line++,
      line_above = above;
    above = text;
    if (!/^server\/.*\.[cm]?tsx?$/.test(path)) continue;
    const add = (message: string) => findings.push({ path, line: at, message });
    if (
      reads_page_in_main_line(path, text) &&
      !short_read_reason.test(line_above) &&
      !short_read_reason.test(text)
    )
      add(
        'Read a page with read_answer from database_readers/. If the read stays short on the largest home, write why above it: // Short read: <reason>',
      );
    if (
      !/\.test\.ts$|\/(?:tests|testing)\//.test(path) &&
      /\b(?:employee_|manager_|default_)?account_id['"]?\s*[:=]\s*['"`][^'"`]+['"`]/.test(text)
    )
      add('Use the account from the model choice instead of a fixed account ID.');
    const imported = /^\s*(?:import\b|export\s*(?:\{|\*)|\}\s*from\b)/.test(text);
    if (imported && removed_python_helpers.test(text))
      add('Use native JavaScript values instead of removed Python helpers.');
    if (
      (imported || /^\s*(?:export\s+)?(?:default\s+)?class\s+/.test(text)) &&
      retired_python_error_class.test(text)
    )
      add('Use native errors instead of retired Python exception classes.');
    const wire_consumer = path.startsWith('server/executor/');
    if (
      imported &&
      !wire_consumer &&
      (/(?:\bpure_posix_path\b|['"][^'"]*\/python_path\.ts['"])/.test(text) ||
        (path !== 'server/execution_identity.ts' &&
          /['"][^'"]*\/(?:python_integer|whitespace)\.ts['"]/.test(text)))
    )
      add('Keep Python path, integer and whitespace compatibility at the executor wire boundary.');
    if (goes_around_connections(path, text, imported))
      add(
        'Go through Connections: run or use in service.ts, SavedKeys in keys/index.ts, waiting.ts, connected.ts or home_files.ts.',
      );
    if ((imported || /^\s*[^'"`+]*\bimport\(/.test(text)) && goes_around_a_door(path, text))
      add('Import this module through its index.ts. That file is its one door.');
    if (thing_tables.test(text) && !thing_table_owners.test(path))
      add('Only server/things/ reads and writes its tables. Call it through things/index.ts.');
    if (fake_python_error_name.test(text))
      add('Use native error classes instead of Python error-name assignments or branches.');
    if (imported && /['"]koffi(?:\/[^'"]*)?['"]/.test(text) && path !== flock_owner)
      add(`Keep the native binding in ${flock_owner}.`);
    const name =
      /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([\w$]+)/.exec(text)?.[1] ??
      (/=>|\bfunction\b/.test(text)
        ? /^\s*(?:export\s+)?(?:const|let)\s+([\w$]+)\s*=/.exec(text)?.[1]
        : undefined);
    if (
      name &&
      (removed_python_helpers.test(name) || (name === 'pure_posix_path' && !wire_consumer))
    )
      add('Do not recreate removed Python compatibility helpers.');
    const binding =
      /^\s*(?:export\s+)?(?:const|let)\s+[\w$]+\s*=\s*[\w$.]+\.func\(\s*['"][^'"]*\bflock\b/.test(
        text,
      );
    if (path !== flock_owner && (binding || (name && /flock/i.test(name))))
      add(`Use the shared flock helper in ${flock_owner}.`);
    if (name && /^(?:bounded|within|deadline|with_deadline|with_timeout)$/.test(name))
      add(
        'Use AbortSignal.timeout/any or the shared promise observer instead of another deadline helper.',
      );
  }
  return findings;
}

/** A whole-branch diff runs to megabytes, past the 1 MiB default of execFileSync. */
const SERVER_DIFF_MAX_BYTES = 256 * 1024 * 1024;
export function server_diff(base: string, cwd = process.cwd()): string {
  return execFileSync('git', ['diff', '--unified=1', '--no-ext-diff', base, '--', 'server'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: SERVER_DIFF_MAX_BYTES,
  });
}

function main(base: string): void {
  const findings = native_style_findings(server_diff(base));
  for (const finding of findings)
    console.error(`${finding.path}:${finding.line}: ${finding.message}`);
  if (findings.length) process.exitCode = 1;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Pass the pull request base commit.');
  main(process.argv[2]);
}
