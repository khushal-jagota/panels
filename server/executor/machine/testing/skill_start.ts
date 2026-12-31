import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { ExecutorPaths } from '../configuration.ts';
import { MachineNativeChildren } from '../runner/start_stop.ts';
import { native_fixture_options } from '../testing/runner_fixture.ts';
import { MachineSkillsPublisher } from '../skills/index.ts';

// The usual native start fixture bypasses installation, where an existing skill stopped launch.
export async function check_start_with_personal_folder(skill_form: 'links' | 'copies') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skill-start-')));
  const skills = join(root, 'skills');
  mkdirSync(join(skills, 'panels'), { recursive: true });
  writeFileSync(join(skills, 'panels', 'SKILL.md'), 'personal');
  mkdirSync(join(root, 'machine', 'original'), { recursive: true });
  symlinkSync('../machine/original', join(skills, 'garden'));
  writeFileSync(join(root, 'machine', 'original', 'SKILL.md'), 'local version');
  const on_failure = (error: Error) => {
    throw error;
  };
  const unexpected = async (): Promise<never> => {
    throw new Error('No prompt belongs to this start');
  };
  const start = vi.fn(async () => {});
  const owner = new MachineNativeChildren({
    ...native_fixture_options({
      paths: new ExecutorPaths(join(root, 'machine')),
      workspace_home: root,
      native_skill_home: () => ({ path: root, skills_directory: 'skills', skill_form }),
      snapshot_directory: root,
      on_failure,
      factory: () => () => ({
        withdraw_delivery: unexpected,
        detach: unexpected,
        write_prompt: unexpected,
        steer: unexpected,
        cancel_running_turn: unexpected,
        answer_permission_ask: unexpected,
        answer_user_input: unexpected,
        decline_user_input: unexpected,
        start,
        async stop() {},
      }),
    }),
    skills: new MachineSkillsPublisher(on_failure),
    event_sink: () => ({ async report() {} }),
  });
  const reference = {
    executor_incarnation: 'inc',
    child_id: 'child',
    conversation_id: 'conversation',
  };
  try {
    await owner.start(
      reference,
      {
        canonical_skill_snapshot: {
          required_skill_names: ['panels', 'panels-worker'],
          sources: ['panels', 'panels-worker', 'garden'].map((skill_name) => ({
            skill_name,
            source_text: `---\nname: ${skill_name}\ndescription: Test\n---\n\nApproved.\n`,
            ...(skill_name === 'garden' ? { personal: true, shared_folder: 'garden-source' } : {}),
          })),
        },
        resolved_start: {
          conversation_id: reference.conversation_id,
          backend_key: 'claude',
          model: 'synthetic',
          reasoning_effort: null,
          access: 'full',
          workspace_folder: root,
          workspace_path_policy: 'absolute',
          role_materials: {
            role_text: 'Worker instructions',
            identity_environment_variables: [['PLAN_TICKET_ID', 't_one']],
          },
        },
      },
      () => {},
    );
    expect(start).toHaveBeenCalledOnce();
    expect(vi.mocked(start).mock.calls[0]).toContainEqual(
      expect.objectContaining({
        shared_skill_originals: [join(root, '.agents', 'skills', 'garden-source', 'SKILL.md')],
      }),
    );
    expect(readFileSync(join(skills, 'panels', 'SKILL.md'), 'utf8')).toBe('personal');
    expect(readlinkSync(join(skills, 'garden'))).toBe('../machine/original');
    expect(readFileSync(join(skills, 'garden', 'SKILL.md'), 'utf8')).toBe('local version');
    expect(readFileSync(join(skills, 'panels-worker', 'SKILL.md'), 'utf8')).toContain('Approved.');
  } finally {
    await owner.stop({ deadline: performance.now() / 1000 + 5 });
    await owner.settled();
    rmSync(root, { recursive: true, force: true });
  }
}
