import { shell_quote } from '../../conversation/worker_unit/logic.ts';

export function scripted_launcher(
  node: string,
  script: string,
  environment: Record<string, string>,
): string {
  const exports = Object.entries(environment).map(
    ([name, value]) => `export ${name}=${shell_quote(value)}\n`,
  );
  return `#!/bin/sh\n${exports.join('')}exec ${shell_quote(node)} ${shell_quote(script)} "$@"\n`;
}
