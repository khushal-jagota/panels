import { expect, vi } from 'vitest';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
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
  const signal = new AbortController().signal;
  const offsets: number[] = [];
  const transfer = new SkillTransfer(
    root,
    async (key, offset) => {
      offsets.push(offset);
      if (interrupt && offset > 0) throw new Error('Connection lost');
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
    const bytes = Buffer.alloc(MAX_ENVELOPE_BYTES + 1, 19);
    const current = save(bytes, original.revision);
    await client.lease({ ...lease, personal_skills: true });
    registry.get(machine)!.runs.record_missing_skills(['report']);
    expect(registry.skill_status(machine)).toMatch(/Update.*report/);
    const next = await version();
    expect(registry.skill_status(machine)).toMatch(/wait/);
    interrupt = true;
    await expect(transfer.ensure(next)).rejects.toThrow('Connection lost');
    expect(readFileSync(file, 'utf8')).toBe('original');
    interrupt = false;
    offsets.length = 0;
    await transfer.ensure(next);
    expect(offsets).toEqual([MAX_ENVELOPE_BYTES]);
    await publish();
    expect(statSync(file).mode & 0o100).toBeTruthy();
    expect(readFileSync(file).equals(bytes)).toBe(true);
    await transfer.ensure(await version());
    expect(registry.skill_status(machine)).toBeUndefined();
    expect(offsets).toHaveLength(1);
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
    db.write((tx) => remove_personal_skill(tx, 'report', current.revision));
    await transfer.ensure(await version());
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(join(root, 'skills/personal'))).toEqual([]);
    expect(readdirSync(join(root, 'skill-downloads'))).toEqual([transfer.installed]);
  } finally {
    await publisher.stop({ deadline: performance.now() / 1000 + 5 });
  }
}
