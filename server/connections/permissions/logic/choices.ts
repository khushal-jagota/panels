import type {
  ConnectionPermission,
  PermissionSnapshot,
  ToolChoice,
  ToolEffect,
} from '../../../shared/connections.ts';

export const DEFAULT_PERMISSION: ConnectionPermission = 'changes';
/** A service can start on another choice than the rest. */
const SERVICE_DEFAULTS: Readonly<Record<string, ConnectionPermission>> = {
  github: 'none',
};
export function default_permission(service: string): ConnectionPermission {
  return SERVICE_DEFAULTS[service] ?? DEFAULT_PERMISSION;
}

/** What one tool does now. A request outside the list of tools never has a choice of its own. */
export function tool_choice(
  account: PermissionSnapshot,
  tool: { name: string; effect: ToolEffect } | 'direct',
): ToolChoice {
  if (account.permission === 'none') return 'allow';
  if (tool === 'direct') return 'ask';
  if (account.permission === 'custom') {
    const own = Object.hasOwn(account.choices, tool.name) ? account.choices[tool.name] : undefined;
    if (own) return own;
    if (account.custom_base === 'none')
      return account.custom_tools?.includes(tool.name) ? 'allow' : 'ask';
  }
  return tool.effect === 'read' ? 'allow' : 'ask';
}

/** The first Custom starts from what the account does now. A later one brings back its choices. */
export function with_permission(
  account: PermissionSnapshot,
  permission: ConnectionPermission,
): PermissionSnapshot {
  if (permission !== 'custom' || account.permission === 'custom' || account.custom_base !== null)
    return { ...account, permission };
  return { ...account, permission, custom_base: account.permission };
}

/**
 * "Always allow" on a card opens this one tool only, so Custom starts again from what the account
 * does now. An older Allow must not come back, because the person did not see the list.
 */
export function with_tool_always_allowed(
  account: PermissionSnapshot,
  tool: string,
): PermissionSnapshot {
  if (account.permission === 'custom')
    return { ...account, choices: { ...account.choices, [tool]: 'allow' } };
  if (account.permission === 'none') return account;
  return { permission: 'custom', custom_base: account.permission, choices: { [tool]: 'allow' } };
}
