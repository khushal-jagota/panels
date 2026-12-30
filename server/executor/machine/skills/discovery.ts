import { createHash } from 'node:crypto';
import { constants, fstatSync, lstatSync, readSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseDocument } from 'yaml';
import { without_known_keys } from '../../../conversation/backends/known_keys.ts';
import { path_is_within } from '../../../core/path_containment.ts';
import { frontmatter_bounds } from '../../../skills/frontmatter.ts';
import { skill_description } from '../../../skills/logic.ts';
import { reserved_skill_name, skill_revision } from '../../../skills/personal_revision.ts';
import { COPY_MARKER } from '../../../skills/native_publication.ts';
import { is_new_skill_name } from '../../../skills/new_name.ts';
import type {
  DiscoveryRequest,
  DiscoveryResult,
  DiscoveredSkill,
  SkillFile,
} from '../../../skills/personal_contracts.ts';
import { MAX_ENVELOPE_BYTES } from '../../configuration.ts';
import {
  close_native_descriptor,
  directory_open_flags,
  open_directory_components,
  open_directory_descriptor,
  open_relative,
  read_directory_names,
  stat_darwin_entry,
} from '../platform.ts';

const roots = new Map([
  ['.claude', 'Claude Code'],
  ['.codex', 'Codex'],
  ['.agents', 'Shared'],
]);
// Leave space for the envelope, base64 expansion, JSON escapes and file names.
const result_limit = MAX_ENVELOPE_BYTES - 16 * 1024;
const max_bytes = MAX_ENVELOPE_BYTES / 2;
const changed = 'This skill changed. Check it again before copying.';
const too_large = 'This skill is too large to copy.';
const key_found = 'This skill contains a key. Remove the key before copying.';
const unreadable = 'This skill could not be read.';
function private_entry(name: string): boolean {
  if (name.startsWith('.') || name.toLowerCase() === 'synced') return true;
  const private_name =
    /(?:^|[-_.])(?:mcp(?:servers?|settings|credentials)?|settings|config|auth|credentials?|logins?|oauth|tokens?)(?:[-_.]|$)/i;
  return (
    private_name.test(name) &&
    (!name.includes('.') || /\.(?:jsonc?|toml|ya?ml|db|sqlite|txt|ini|conf|env)$/i.test(name))
  );
}

class Refused extends Error {}

function check_keys(value: string): void {
  if (without_known_keys(value) !== value) throw new Refused(key_found);
}

function with_fd<T>(fd: number, use: (fd: number) => T): T {
  try {
    return use(fd);
  } finally {
    close_native_descriptor(fd);
  }
}

// Only the skill directory itself can be a link. Reopen its target from the held home.
function skill_folder(
  home: string,
  root: string,
  name: string,
  parent: number,
): string[] | undefined {
  if (name.startsWith('.') || reserved_skill_name(name)) return;
  const type = entry_type(parent, name);
  if (type === constants.S_IFDIR) return [root, 'skills', name];
  if (type !== constants.S_IFLNK) return;
  const target = realpathSync.native(join(home, root, 'skills', name));
  if (!path_is_within(home, target) || target === home) return;
  const parts = relative(home, target).split('/');
  const visible = roots.has(parts[0]) && parts[1] === 'skills' ? parts.slice(2) : parts;
  if (!visible.length || visible.some((part) => part.startsWith('.') || reserved_skill_name(part)))
    return;
  if (/\/skills\/[0-9a-f]{64}\/skills\//.test(target)) return;
  return parts;
}

function entry_type(parent: number, name: string): number {
  const stat =
    process.platform === 'darwin'
      ? stat_darwin_entry(parent, name)
      : lstatSync(`/proc/self/fd/${parent}/${name}`);
  return stat.mode & constants.S_IFMT;
}

// Get names and types without opening any supporting file.
function supporting_files(folder: number): string[] {
  const files: string[] = [];
  let entries = 0;
  function walk(dir: number, prefix: string, depth: number): void {
    if (depth > 32) throw new Refused(too_large);
    for (const name of read_directory_names(dir)) {
      if (private_entry(name) || (!prefix && name === 'SKILL.md')) continue;
      if (++entries > 1024) throw new Refused(too_large);
      if (/[\\\p{Cc}\p{Cs}]/u.test(name)) throw new Refused(unreadable);
      const path = prefix + name;
      const type = entry_type(dir, name);
      if (type === constants.S_IFDIR)
        with_fd(open_relative(dir, name, directory_open_flags), (child) =>
          walk(child, path + '/', depth + 1),
        );
      if (type === constants.S_IFREG) {
        check_keys(path);
        files.push(path);
      }
    }
  }
  walk(folder, '', 0);
  return files.sort();
}

function read_file(parent: number, name: string, remaining: number) {
  return with_fd(
    open_relative(parent, name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK),
    (fd) => {
      const stat = fstatSync(fd, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n) throw new Refused(unreadable);
      if (stat.size > remaining) throw new Refused(too_large);
      const bytes = Buffer.alloc(Number(stat.size));
      let offset = 0;
      while (offset < bytes.length) {
        const read = readSync(fd, bytes, offset, bytes.length - offset, null);
        if (!read) throw new Refused(changed);
        offset += read;
      }
      if (fstatSync(fd, { bigint: true }).ctimeNs !== stat.ctimeNs) throw new Refused(changed);
      return { bytes, executable: (stat.mode & 0o111n) !== 0n };
    },
  );
}

function copy_files(folder: number, paths: string[], remaining: number): SkillFile[] {
  return paths.map((path) => {
    const parts = path.split('/');
    const name = parts.pop()!;
    const read = (parent: number) => read_file(parent, name, remaining);
    const { bytes, executable } = parts.length
      ? with_fd(open_directory_components(folder, parts), read)
      : read(folder);
    check_keys(bytes.toString('utf8'));
    remaining -= bytes.length;
    return { path, content: bytes.toString('base64'), executable };
  });
}

function inspect(
  folder: number,
  id: string,
  agent: string,
  alias: string,
  request: DiscoveryRequest,
): DiscoveredSkill | DiscoveryResult | undefined {
  if (
    entry_type(folder, 'SKILL.md') !== constants.S_IFREG ||
    read_directory_names(folder).includes(COPY_MARKER)
  )
    return;
  let name = without_known_keys(alias);
  try {
    const { bytes } = read_file(folder, 'SKILL.md', max_bytes);
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    check_keys(text);
    const [lines] = frontmatter_bounds(text);
    const doc = parseDocument(lines.join(''), { uniqueKeys: false, version: '1.1' });
    const declared = doc.get('name');
    if (typeof declared === 'string' && reserved_skill_name(declared)) return;
    if (doc.errors.length || typeof declared !== 'string' || !is_new_skill_name(declared))
      throw new Refused('This skill needs a valid name.');
    const description = skill_description(text, declared);
    check_keys(declared);
    check_keys(description);
    name = declared;
    const files = supporting_files(folder);
    const revision = skill_revision(text, files);
    if (request.operation === 'list')
      return { id, name, description, revision, files, agents: [agent] };
    if (request.revision !== revision) return { error: changed };
    if (request.operation === 'preview') return { text };
    if (request.operation === 'copy')
      return { text, files: copy_files(folder, files, max_bytes - bytes.length) };
    return { error: unreadable };
  } catch (error) {
    const reason = error instanceof Refused ? error.message : unreadable;
    if (request.operation !== 'list') return { error: reason };
    return { id, name, description: '', revision: '', files: [], agents: [agent], error: reason };
  }
}

function scan(home: string, fd: number, request: DiscoveryRequest): DiscoveryResult {
  const found = new Map<string, DiscoveredSkill>();
  let remaining = result_limit;
  // The same folder can have a link in both programs. Keep the shared name for this machine.
  const locations = request.operation === 'copy' ? [...roots].reverse() : roots;
  for (const [root, agent] of locations) {
    let parent: number;
    try {
      parent = open_directory_components(fd, [root, 'skills']);
    } catch {
      continue;
    }
    try {
      for (const name of read_directory_names(parent).sort()) {
        try {
          const parts = skill_folder(home, root, name, parent);
          if (!parts) continue;
          const id = createHash('sha256').update(parts.join('/')).digest('hex');
          if (request.operation !== 'list' && id !== request.id) continue;
          const prior = found.get(id);
          if (prior) {
            if (!prior.agents.includes(agent)) prior.agents.push(agent);
            continue;
          }
          const result = with_fd(open_directory_components(fd, parts), (folder) =>
            inspect(folder, id, agent, name, request),
          );
          if (!result) continue;
          if (!('id' in result)) {
            if (root === '.agents' && result.files && without_known_keys(name) === name)
              result.shared_folder = name;
            return result;
          }
          remaining -= Buffer.byteLength(JSON.stringify(result));
          if (remaining < 0) return { error: 'The skill list is too large.' };
          found.set(id, result);
        } catch {
          // A broken link or a disappearing folder must not hide the other skills.
        }
      }
    } finally {
      close_native_descriptor(parent);
    }
  }
  return request.operation === 'list' ? { skills: [...found.values()] } : { error: changed };
}

export function discover_skills(home: string, request: DiscoveryRequest): DiscoveryResult {
  try {
    const canonical = realpathSync.native(home);
    const result = with_fd(open_directory_descriptor(canonical), (fd) =>
      scan(canonical, fd, request),
    );
    if (Buffer.byteLength(JSON.stringify(result)) > result_limit)
      return { error: request.operation === 'list' ? 'The skill list is too large.' : too_large };
    return result;
  } catch {
    return { error: unreadable };
  }
}
