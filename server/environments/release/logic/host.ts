import type { RuntimeContract, NodeRuntimeContract } from '../contracts.ts';
import { AppValidationError } from '../contracts.ts';

export interface RuntimeHostFacts {
  system: string;
  architecture: string;
  distribution: string;
  version: string;
  glibc: string | null;
  feature_sets: readonly (readonly string[])[];
}
export function at_least(found_version: string, minimum_version: string): boolean {
  const found = found_version.split('.').map(Number),
    minimum = minimum_version.split('.').map(Number);
  for (let index = 0; index < Math.max(found.length, minimum.length); index++) {
    const left = found[index] ?? 0,
      right = minimum[index] ?? 0;
    if (left !== right) return left > right;
  }
  return true;
}
export function verify_runtime_host_facts(
  contract: RuntimeContract,
  facts: RuntimeHostFacts,
): void {
  if (
    contract.system !== 'linux' ||
    facts.system !== contract.system ||
    facts.architecture !== contract.architecture
  )
    throw new AppValidationError('runtime requires Linux x86_64');
  const minimum =
    contract.minimum_glibc ??
    contract.platforms.find(
      (item) => item.distribution === facts.distribution && item.version === facts.version,
    )?.minimum_glibc;
  if (minimum === undefined)
    throw new AppValidationError(
      `unsupported runtime host: ${facts.distribution} ${facts.version}`.trim(),
    );
  if (
    facts.glibc === null ||
    !/^\d+(?:\.\d+)*$/.test(facts.glibc) ||
    !at_least(facts.glibc, minimum)
  )
    throw new AppValidationError(
      `unsupported runtime host: Regular Staff needs glibc ${minimum} or newer, and this system has ${facts.glibc ?? 'none'}`,
    );
  if (
    !facts.feature_sets.length ||
    facts.feature_sets.some(
      (flags) => !contract.cpu_features.every((feature) => flags.includes(feature)),
    )
  )
    throw new AppValidationError('unsupported runtime host: required CPU features are unavailable');
}
export function require_minimum_node(version: string, contract: NodeRuntimeContract): void {
  const text = version.trim(),
    match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (!match || match[0] !== text)
    throw new AppValidationError(
      `unreadable Node version: ${Array.from(version).slice(0, 40).join('')}`,
    );
  // Node is held to major 22 because native modules use that ABI, and a newer major can load them
  // incorrectly.
  if (Number(match[1]) !== contract.node_major || !at_least(text, contract.minimum_node_version))
    throw new AppValidationError(
      `runtime requires Node ${contract.minimum_node_version} or a later Node ${contract.node_major}`,
    );
}
export function require_host_node(version: string, contract: RuntimeContract): void {
  if (version.split('.')[0] !== `v${contract.node_major}`)
    throw new AppValidationError(`runtime requires Node ${contract.node_major}`);
  if (contract.version === 2) require_minimum_node(version.replace(/^v/, ''), contract);
}
export function os_release_values(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z0-9_]+)=(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2]!;
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    )
      value = value.slice(1, -1);
    values[match[1]!] = value.replace(/\\([\\$"'`])/g, '$1');
  }
  return values;
}
