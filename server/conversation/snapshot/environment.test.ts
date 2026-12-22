import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { claude_manifest } from '../../drivers/claude/manifest.ts';
import { executable_override } from './environment.ts';

const claude_executable_override = (
  environment: Readonly<NodeJS.ProcessEnv>,
  expand: (path: string) => string,
) => executable_override(claude_manifest.executable, environment, expand);

test('retired executable matching preserves parent components in an override', () => {
  const suffix = 'agent_backends/node_modules/@anthropic-ai/claude-code/bin/claude.exe';
  const app = mkdtempSync(join(tmpdir(), 'retired-override-'));
  const environment = { PLAN_APP_ROOT: app, PLAN_CLAUDE_EXECUTABLE: `${app}/${suffix}` };
  const override = () => claude_executable_override(environment, (value) => value);
  try {
    mkdirSync(join(app, suffix, '..'), { recursive: true });
    mkdirSync(join(app, 'link'));
    writeFileSync(join(app, suffix), '');
    expect(override()).toBeUndefined();
    environment.PLAN_CLAUDE_EXECUTABLE = `${app}/link/../${suffix}`;
    expect(override()).toBe(environment.PLAN_CLAUDE_EXECUTABLE);
    // A setting outlives the release that it names, and the lookup then finds the kept copy.
    rmSync(join(app, suffix));
    expect(override()).toBeUndefined();
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});
