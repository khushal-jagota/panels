import { Ajv2020 } from 'ajv/dist/2020.js';
import { expect, test } from 'vitest';
import { decode_value } from './protocol_values.ts';
import { WIRE_SCHEMA } from './wire.generated.ts';

// protocol_values.ts does not check the schema itself, because that takes 100 ms at each start.
test('the wire schema is a valid JSON Schema', () => {
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  expect(ajv.validateSchema({ $defs: WIRE_SCHEMA.$defs }), ajv.errorsText()).toBe(true);
});

test('a value that breaks the wire schema is refused with its reason', () => {
  const request = {
    request_id: 'sample',
    operation: 'read',
    child_id: 'child_sample',
    capability: 'c'.repeat(43),
    payload: {},
    response_deadline: 1,
  };
  expect(decode_value(structuredClone(request), 'IpcRequest')).toMatchObject(request);
  expect(() => decode_value({ ...request, operation: 'guess' }, 'IpcRequest')).toThrow(
    /^Invalid IpcRequest: data\/operation must be equal to /,
  );
  expect(() => decode_value({ ...request, request_id: 7 }, 'IpcRequest')).toThrow(
    'Invalid IpcRequest: data/request_id must be string',
  );
  expect(() => decode_value({ ...request, capability: undefined }, 'IpcRequest')).toThrow(
    "Invalid IpcRequest: data must have required property 'capability'",
  );
});
