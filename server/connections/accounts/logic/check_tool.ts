import type { ToolEffect } from '../../../shared/connections.ts';

const PREFERRED = [
  /^(get|read|fetch)_(me|my|self|current|authenticated|viewer|profile|account|user_info|userinfo)/,
  /(whoami|_me$|_profile$|current_user|authenticated_user|auth_test)/,
  /^list_/,
];
/** A small read that needs no input. It shows if the sign-in still works, and it changes nothing. */
export function check_tool(
  tools: ReadonlyArray<{ tool: string; effect: ToolEffect; input_schema: Record<string, unknown> }>,
): string | null {
  const harmless = tools.filter(({ effect, input_schema }) => {
    const required = input_schema.required;
    return (
      effect === 'read' &&
      !(Array.isArray(required) && required.length > 0) &&
      !input_schema.anyOf &&
      !input_schema.oneOf
    );
  });
  for (const pattern of PREFERRED) {
    const found = harmless.find(({ tool }) => pattern.test(tool.toLowerCase()));
    if (found) return found.tool;
  }
  return null;
}
