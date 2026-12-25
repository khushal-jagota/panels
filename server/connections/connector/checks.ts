/**
 * The ready-made checks of the connector, as reading tools. A check says what is new since a
 * starting point. The first call without one gives only a starting point.
 */
import { is_record } from '../../core/records.ts';
import type { ConnectorTool } from './client.ts';

const PREFIX = 'check:';
interface Trigger {
  key: string;
  type: string;
  description?: string;
  configInputs?: Array<{
    handle?: string;
    jsonSchema?: Record<string, unknown>;
    nullable?: boolean;
    value?: unknown;
    description?: string;
  }>;
}
/** The other kinds of triggers need an address that the service can call. */
export function check_tools(triggers: readonly Trigger[]): ConnectorTool[] {
  return triggers
    .filter(({ type }) => type === 'poll')
    .map(({ key, description, configInputs = [] }) => {
      const fields = configInputs.filter(({ handle }) => handle !== undefined);
      return {
        tool: PREFIX + key.slice(key.indexOf('.') + 1),
        description: `Ready-made check. ${description ?? ''} Without a checkpoint it gives only a starting point. Send the checkpoint of the last answer to get what is new since then. If hasMore is true, more news waits behind the new checkpoint.`,
        effect: 'read',
        input_schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            config: {
              type: 'object',
              additionalProperties: false,
              properties: Object.fromEntries(
                fields.map(({ handle, jsonSchema, value, description }) => [
                  handle,
                  {
                    ...jsonSchema,
                    ...(description === undefined ? {} : { description }),
                    ...(value === undefined ? {} : { default: value }),
                  },
                ]),
              ),
              required: fields
                .filter(({ nullable, value }) => nullable === false && value === undefined)
                .map(({ handle }) => handle),
            },
            checkpoint: { description: 'The checkpoint of the last answer, or null.' },
          },
        },
      };
    });
}
/** The address and the body of a check. Null if the tool is an ordinary one. */
export function check_request(
  service: string,
  tool: string,
  input: unknown,
): { path: string; body: unknown } | null {
  if (!tool.startsWith(PREFIX)) return null;
  const { config = {}, checkpoint = null } = is_record(input) ? input : {};
  const trigger = `${service}.${tool.slice(PREFIX.length)}`;
  return {
    path: `/v1/providers/${encodeURIComponent(service)}/triggers/${encodeURIComponent(trigger)}/execute`,
    body: { operation: 'read', config, checkpoint },
  };
}
