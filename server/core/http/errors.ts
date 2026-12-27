export class HttpError extends Error {
  readonly statusCode: number;
  readonly detail: unknown;
  constructor(statusCode: number, detail: unknown) {
    super(typeof detail === 'string' ? detail : 'request validation failed');
    this.statusCode = statusCode;
    this.detail = detail;
  }
  toPayload() {
    return { detail: this.detail };
  }
}
export class ResponseDepthError extends Error {}
export function log_server_error(
  request: { method: string; url: string },
  status: number,
  error: unknown,
): void {
  console.error(`HTTP ${status}`, request.method, request.url, error);
}
