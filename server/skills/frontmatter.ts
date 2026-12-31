import { PlannerError } from '../core/contracts.ts';
function fail(message: string): never {
  throw new PlannerError('validation', message, {});
}
export function frontmatter_bounds(text: string): [string[], string] {
  const lines = text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)?.filter(Boolean) ?? [];
  if (!lines.length || lines[0].trim() !== '---') fail('skill frontmatter is missing');
  for (let i = 1; i < lines.length; i++)
    if (lines[i].trim() === '---') return [lines.slice(1, i), lines.slice(i + 1).join('')];
  return fail('skill frontmatter is not closed');
}
