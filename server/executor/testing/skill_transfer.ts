import { expect, vi } from 'vitest';
import { join } from 'node:path';
import { symlinkSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { copy_skill, remove_personal_skill } from '../../skills/personal.ts';
import { skill_revision } from '../../skills/personal_revision.ts';
import type { Database } from '../../core/database/contracts.ts';
import type { HomeExecutorRegistry } from '../registry.ts';
import type { LeaseRequest } from '../wire.generated.ts';
import { MachineSkillsPublisher } from '../machine/skills/index.ts';
import { SkillTransfer } from '../machine/skills/transfer.ts';
import type { MachineHttpClient } from '../machine/transport/http.ts';
import { MAX_ENVELOPE_BYTES } from '../configuration.ts';

// A mailbox-only fixture cannot catch a transport truncation or a partial replacement.
export async function prove_skill_transfer(
  db: Database,
  registry: HomeExecutorRegistry,
  client: MachineHttpClient,
  machine: string,
  lease: LeaseRequest,
  root: string,
) {
  const home = join(root, 'test-account');
  mkdirSync(home, { recursive: true });
  const publisher = new MachineSkillsPublisher((error) => {
    throw error;
  });
  let interrupt = false;
  const interrupted = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const signal = new AbortController().signal;
  const offsets: number[] = [];
  const transfer = new SkillTransfer(
    root,
    async (key, offset) => {
      if (key !== 'current') offsets.push(offset);
      if (interrupt && offset > 0) {
        interrupted.resolve();
        await resume.promise;
        throw new Error('Connection lost');
      }
      return client.skill_part(key, offset, signal);
    },
    async (copies) => {
      await publisher.update_personal(
        root,
        [{ path: home, skills_directory: 'skills', skill_form: 'copies' }],
        copies,
      );
    },
  );
  const version = async () => {
    const reply = await client.lease({
      ...lease,
      personal_skills: true,
      installed_skills: transfer.installed,
    });
    if ('error' in reply || !reply.skill_version) throw new Error('Missing version');
    return reply.skill_version;
  };
  const publish = async () => {
    const snapshot = {
      personal_version: transfer.installed,
      required_skill_names: ['panels'],
      sources: [
        { skill_name: 'panels', source_text: '---\nname: panels\ndescription: Test\n---\nText' },
      ],
    };
    await publisher.install_native_skill_snapshot(snapshot, {
      native_home: home,
      root,
      native_skills_directory: 'skills',
      skill_form: 'copies',
      owner_kind: 'conversation',
    });
  };
  const text = '---\nname: report\ndescription: Example\n---\nBody';
  const save = (bytes: Buffer, prior?: string) =>
    db.write((tx) =>
      copy_skill(
        tx,
        { machine_id: '', computer: 'test' },
        text,
        [{ path: 'run', content: bytes.toString('base64'), executable: true }],
        skill_revision(text, ['run']),
        prior,
      ),
    );
  const file = join(home, 'skills/report/run');
  try {
    const original = save(Buffer.from('original'));
    await transfer.ensure(await version());
    await publish();
    const queued = transfer.installed;
    const bytes = Buffer.alloc(MAX_ENVELOPE_BYTES + 1, 19);
    const current = save(bytes, original.revision);
    await client.lease({ ...lease, personal_skills: true });
    registry.get(machine)!.runs.record_missing_skills(['report']);
    expect(registry.skill_status(machine)).toMatch(/Update.*report/);
    const next = await version();
    expect(registry.skill_status(machine)).toMatch(/wait/);
    interrupt = true;
    const lease_download = expect(transfer.ensure(next)).rejects.toThrow('Connection lost');
    await interrupted.promise;
    const waiting = vi.fn();
    const start = transfer.for_start(signal, waiting);
    expect(waiting).toHaveBeenCalledOnce();
    expect(readFileSync(file, 'utf8')).toBe('original');
    interrupt = false;
    resume.resolve();
    await lease_download;
    offsets.length = 0;
    expect(await start).toBe(next);
    expect(offsets).toEqual([0, MAX_ENVELOPE_BYTES]);
    expect(next).not.toBe(queued);
    // A second queued command arrives after the newer version was installed.
    expect(await transfer.for_start(signal, waiting)).toBe(next);
    expect(waiting).toHaveBeenCalledOnce();
    await publish();
    expect(statSync(file).mode & 0o100).toBeTruthy();
    expect(readFileSync(file).equals(bytes)).toBe(true);
    await transfer.ensure(await version());
    expect(registry.skill_status(machine)).toBeUndefined();
    expect(offsets).toHaveLength(2);
    const mailbox = registry.get(machine)!.mailbox;
    const sent = vi.spyOn(mailbox, 'put_discovery_request');
    const answers = vi.spyOn(mailbox, 'wait_result').mockImplementationOnce(async (command_id) => {
      const id = sent.mock.calls[0][0].transfer_id!;
      await client.send_skills(
        id,
        Buffer.from(
          JSON.stringify({
            text,
            files: [{ path: 'run', content: bytes.toString('base64'), executable: true }],
          }),
        ),
        signal,
      );
      return { command_id, child_outcome: null, model_list: null, discovery_result: {} };
    });
    const copied = await registry.ask_discovery(
      machine,
      { operation: 'copy', id: 'report', revision: current.revision },
      10,
    );
    expect(Buffer.from(copied!.files![0].content, 'base64').equals(bytes)).toBe(true);
    sent.mockRestore();
    answers.mockRestore();
    const other = text.replace('report', 'other');
    const saved = db.write((tx) =>
      copy_skill(
        tx,
        { machine_id: '', computer: 'test' },
        other,
        [],
        skill_revision(other, []),
        undefined,
      ),
    );
    const key = db.read(
      (sql) =>
        sql.get<{ digest: string }>('SELECT digest FROM personal_skill_index WHERE name=?', [
          'other',
        ])!.digest,
    );
    // This filesystem will not allow a regular file at that location.
    const blocked = join(root, 'skill-downloads', key + '.part');
    symlinkSync('.', blocked);
    await transfer.for_start(signal, waiting);
    await publish();
    expect(transfer.issues.join(' ')).toMatch(/other.*folder/);
    await client.lease({
      ...lease,
      personal_skills: true,
      installed_skills: transfer.installed,
      skill_issues: true,
    });
    expect(registry.has_skill_issues(machine)).toBe(true);
    expect(readFileSync(file).equals(bytes)).toBe(true);
    expect(existsSync(join(home, 'skills/other'))).toBe(false);
    db.write((tx) => {
      remove_personal_skill(tx, 'report', current.revision);
      remove_personal_skill(tx, 'other', saved.revision);
    });
    await transfer.ensure(await version());
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(join(root, 'skills/personal'))).toEqual([]);
    expect(readdirSync(join(root, 'skill-downloads'))).toEqual([]);
  } finally {
    await publisher.stop({ deadline: performance.now() / 1000 + 5 });
  }
}
