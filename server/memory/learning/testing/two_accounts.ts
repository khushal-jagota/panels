import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { add_account, add_first_accounts, change_account } from '../../../agent_accounts/index.ts';
import { remove_account } from '../../../agent_accounts/removal.ts';
import type { ConversationSystem } from '../../../conversation/contracts.ts';
import { read_account } from '../../../conversation/account_readings/index.ts';
import { seed_card } from '../../../conversation/account_readings/fixture.ts';
import type { BackendHttpRuntime } from '../../../conversation/snapshot/contracts.ts';
import { Signal } from '../../../core/changes/index.ts';
import type { Config } from '../../../core/config.ts';
import { OWNER } from '../../../core/contracts.ts';
import type { Database } from '../../../core/database/index.ts';
import { claude_manifest } from '../../../drivers/claude/manifest.ts';
import { codex_manifest } from '../../../drivers/codex/manifest.ts';
import { parse_backend_instance_id } from '../../../drivers/core/identity.ts';
import { HOME_MACHINE_ID } from '../../../execution_identity.ts';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import { AgentTokens } from '../../agent_tokens.ts';
import { MemoryAgents, type MemoryAgentsOptions } from '../../agents/agents.ts';
import { home_agents } from '../../agents/home.ts';
import { MemoryFolder } from '../../folder.ts';
import { Memory } from '../../memory.ts';
import { MemoryService, type MemoryServiceOptions } from '../../service.ts';
import type { WorkingTextStore } from '../../working_text/store.ts';
import type { Learning } from '../learning.ts';

const SIZES = {
  notes_model: 'small',
  memory_model: 'middle',
  deep_model: 'large',
  subagent_model: 'helper',
} as const;
type Account = 'first' | 'work';

/** A home with two accounts of a stand-in program, which writes down whose folder each question had. */
export async function home_with_two_accounts(
  database: Database,
  learning: Learning,
  tool: 'claude' | 'codex' = 'claude',
) {
  const backend_key = parse_backend_instance_id(tool);
  const label = tool === 'claude' ? 'Claude' : 'Codex';
  const folder_name = tool === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME';
  const root = mkdtempSync(join(tmpdir(), 'memory-accounts-'));
  const log = join(root, 'asked');
  const program = join(root, tool);
  writeFileSync(
    program,
    `#!/bin/sh
cat > /dev/null
while [ "$1" != --model ] && [ "$1" != -m ]; do shift; done
echo "$${folder_name} $2" >> '${log}'
if [ -e "$${folder_name}/used-up" ]; then cat "$${folder_name}/used-up"; exit 1; fi
echo '${
      tool === 'claude'
        ? '{"result":"DONE"}'
        : '{"item":{"type":"agent_message","text":"DONE"}}\n{"type":"turn.completed","usage":{}}'
    }'
`,
  );
  chmodSync(program, 0o755);
  const work = database.write((tx) => {
    add_first_accounts(tx, 0);
    const { account_id } = add_account(tx, { program: backend_key, name: 'Work', now: 0 });
    const available_models = Object.values(SIZES).map((model_id) => ({ model_id }));
    for (const id of [backend_key, account_id])
      seed_card(
        tx,
        HOME_MACHINE_ID,
        backend_key,
        { installed: true, available_models },
        undefined,
        id,
      );
    return account_id;
  });
  const accounts = { first: backend_key as string, work };
  const folders = {
    first: join(root, 'first'),
    work: join(root, 'executor/agent-accounts', tool, work),
  };
  for (const folder of [join(root, 'home'), ...Object.values(folders)])
    mkdirSync(folder, { recursive: true });
  writeFileSync(log, '');
  vi.stubEnv('HOME', join(root, 'home'));
  vi.stubEnv(folder_name, folders.first);
  vi.stubEnv('PATH', `${root}:${process.env.PATH}`);
  vi.stubEnv('REGULAR_STAFF_EXECUTOR_ROOT', join(root, 'executor'));
  vi.stubEnv('REGULAR_STAFF_CLAUDE_EXECUTABLE', program);
  const child_processes = new ChildProcesses();
  const changes = new Signal();
  const announce = () => changes.emit();
  const agents = new MemoryAgents({
    ...home_agents({
      config: {} as Config,
      database,
      child_processes,
      one_shot_children: new OneShotChildren(child_processes),
      backends: {
        machine_catalog: () => null,
        backend_snapshots: {
          retained: (_: string, account_id: string) =>
            database.read((sql) =>
              read_account(sql, { machine_id: HOME_MACHINE_ID, backend_key, account_id }),
            ).snapshot,
        },
      } as unknown as BackendHttpRuntime,
    }),
    backend_ids: [backend_key],
    driver_of: () => ({
      client: { label },
      manifest: tool === 'claude' ? claude_manifest : codex_manifest,
    }),
    question_folder: join(root, 'questions'),
    tools: { commands: async () => [], use: async () => ({}), skills_folder: null },
  } as unknown as MemoryAgentsOptions);
  const folder = new MemoryFolder(join(root, 'home.db'));
  folder.make();
  writeFileSync(
    folder.choices_file,
    JSON.stringify({
      enabled: true,
      only_my_taste: false,
      days_between_nights: 1,
      time_zone: 'UTC',
      setup_step: null,
      brings_at_start: true,
      brings_with_messages: true,
      suggests_claims: false,
      publish_skills: true,
      publish_advisor: true,
      saves_during_chat: false,
      notes_model: { backend_key, model_id: 'small' },
      memory_model: { backend_key, model_id: 'middle' },
      deep_model: { backend_key, model_id: 'large' },
      subagent_model: { backend_key, model_id: 'helper' },
    }),
  );
  const service = new MemoryService({
    folder,
    brain: {
      available: true,
      activity: 'on',
      run: async () => {},
      stop: async () => {},
      try_again: async () => {},
    },
    agents,
    agent_tokens: new AgentTokens(database),
    search: { refused: false, stop: async () => {} },
    mac: { close: () => {} },
    agents_work: () => true,
    works_without: () => false,
    now: () => new Date('2026-03-02T12:00:00Z'),
    announce,
  } as unknown as MemoryServiceOptions);
  const memory = new Memory(
    service,
    {
      start: () => {},
      close: async () => {},
      agents_changed: () => learning.agents_changed(),
    } as unknown as Memory['learning'],
    {} as WorkingTextStore,
    undefined,
    changes,
  );
  memory.start();
  await service.settled();
  const chosen = () => {
    const choices = folder.read_choices()!;
    return {
      small: choices.notes_model,
      middle: choices.memory_model,
      deep: choices.deep_model,
      subagent: choices.subagent_model,
    };
  };
  /** The questions since the last look, such as `work small`. */
  const asked = () => {
    const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    writeFileSync(log, '');
    return lines.map((line) => {
      const [of, model] = line.split(' ');
      return `${Object.entries(folders).find(([, path]) => path === of)?.[0] ?? of} ${model}`;
    });
  };
  return {
    service,
    accounts,
    asked,
    use_up(account: Account, words: string) {
      const line =
        tool === 'claude'
          ? { type: 'result', is_error: true, result: words }
          : { type: 'turn.failed', error: { message: words } };
      writeFileSync(join(folders[account], 'used-up'), JSON.stringify(line));
    },
    give_room: (account: Account) => rmSync(join(folders[account], 'used-up')),
    async choose(account: Account | null) {
      const account_id = account && accounts[account];
      const choices = Object.entries(SIZES).map(([name, model_id]) => [
        name,
        { backend_key, account_id, model_id },
      ]);
      await service.change(Object.fromEntries(choices));
      await service.settled();
    },
    /** The check at the start, the questions of GBrain, and the work of each size. */
    async ask_all() {
      // A change wakes the learning, and it can ask a question of its own.
      await learning.drain();
      asked();
      rmSync(join(folders.work, 'used-up'), { force: true });
      const seen: string[][] = [];
      if (await agents.check(chosen())) throw new Error('An agent did not answer');
      seen.push(asked());
      const { models } = await agents.models(chosen());
      const { address, key } = await agents.start();
      for (const size of ['small', 'middle', 'deep', 'subagent'] as const)
        await fetch(`${address}/chat/completions`, {
          method: 'POST',
          headers: { authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model: models![size]!.name,
            messages: [{ role: 'user', content: 'Hello' }],
          }),
        });
      seen.push(asked());
      for (const size of ['small', 'middle', 'large'] as const)
        await service.run_agent({ size, text: 'Hello', uses_memory: false });
      seen.push([...asked(), `${seen[0]!.find((line) => line.endsWith('helper'))}`]);
      const [check, ...others] = seen.map((lines) => lines.sort());
      for (const other of others)
        if (`${other}` !== `${check}`) throw new Error(`${other} is not ${check}`);
      return check;
    },
    change_accounts(change: 'work is the default' | 'work is removed') {
      if (change === 'work is the default')
        database.write((tx) => change_account(tx, work, { is_default: true }));
      else
        remove_account(
          {
            database,
            conversations: { force_stop: async () => {} } as unknown as ConversationSystem,
          },
          { account_id: work, new_default: backend_key, principal: OWNER, now: 5 },
        );
      announce();
    },
    async close() {
      await memory.close({ deadline: 0 });
      await agents.stop();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
