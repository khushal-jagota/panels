import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';

const words = ({ instancePath, message, params }: ErrorObject): string => {
  const field = instancePath.slice(1).replaceAll('/', '.');
  const extra = params.additionalProperty as string | undefined;
  return extra === undefined
    ? `${field || 'The input'} ${message}`
    : `${field ? `${field} has` : 'There is'} no field ${extra}`;
};
/** Why the tool refuses this input each time, or null. */
export function input_refusal(schema: unknown, input: unknown): string | null {
  let accepts: ValidateFunction;
  try {
    accepts = new Ajv2020({ strict: false, validateFormats: false }).compile(schema as object);
  } catch (error) {
    // Some MCP tools give rules that nobody can read. Then only the service knows.
    console.warn('the input rules of a tool could not be read', String(error));
    return null;
  }
  return accepts(input) ? null : accepts.errors!.map(words).join('. ');
}
