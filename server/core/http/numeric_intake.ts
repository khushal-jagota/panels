import type { FastifyInstance, FastifyRequest } from 'fastify';
import { JsonNumber, parse_numeric_json, stringify_numeric_json } from './numeric_json.ts';
import { MAX_PYTHON_JSONDICT_DEPTH } from './configuration.ts';
import { ResponseDepthError } from './errors.ts';
export function stringify_numeric_response(
  payload: unknown,
  checkDepth = true,
  maxDepth = MAX_PYTHON_JSONDICT_DEPTH,
): string {
  let needsReplacer = false;
  const stackValue: unknown[] = [payload];
  const stackDepth: number[] = [0];
  while (stackValue.length) {
    const value = stackValue.pop()!;
    const depth = stackDepth.pop()!;
    if (checkDepth && depth > maxDepth)
      throw new ResponseDepthError('response exceeds the supported JSON depth');
    if (typeof value === 'bigint') {
      needsReplacer = true;
    } else if (typeof value === 'number') {
      if (Number.isInteger(value) && !Number.isSafeInteger(value)) needsReplacer = true;
    } else if (value !== null && typeof value === 'object' && !(value instanceof JsonNumber)) {
      const nextDepth = depth + 1;
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          stackValue.push(value[i]);
          stackDepth.push(nextDepth);
        }
      } else {
        const record = value as Record<string, unknown>;
        for (const key in record) {
          if (Object.prototype.hasOwnProperty.call(record, key)) {
            stackValue.push(record[key]);
            stackDepth.push(nextDepth);
          }
        }
      }
    }
  }
  return needsReplacer ? stringify_numeric_json(payload) : JSON.stringify(payload);
}
/** Area-scoped intake retains numeric token kinds before validation and fingerprints. */
export function install_numeric_json_parser(
  app: FastifyInstance,
  maxDepth = MAX_PYTHON_JSONDICT_DEPTH,
): void {
  app.setReplySerializer((payload, statusCode) =>
    stringify_numeric_response(payload, statusCode >= 200 && statusCode < 300, maxDepth),
  );
  app.removeAllContentTypeParsers();
  const parser = (
    _request: FastifyRequest,
    body: string | Buffer,
    done: (error: Error | null, value?: unknown) => void,
  ): void => {
    try {
      done(null, body.length ? parse_numeric_json(String(body)) : undefined);
    } catch (error) {
      done(
        Object.assign(error as Error, {
          code: 'FST_ERR_CTP_INVALID_JSON_BODY',
          jsonSource: String(body),
        }),
      );
    }
  };
  app.addContentTypeParser(
    /^application\/(?:[^;]+\+)?json(?:;.*)?$/,
    { parseAs: 'string' },
    parser,
  );
  app.addContentTypeParser('*', { parseAs: 'string' }, (request, body, done) => {
    if (!request.headers['content-type']) parser(request, body, done);
    else done(null, body);
  });
}
