/**
 * The sender. One Node process in a container that only the front can reach. It owns the
 * connections to Apple and holds the key in memory. The front starts it from this text, so it
 * imports nothing except Node and types.
 */
import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { connect, type ClientHttp2Session } from 'node:http2';
import type { AppleAnswer, AppleRequest, SenderHealth } from './contracts.ts';

const APPLE = 'https://api.push.apple.com';
const MINUTE_MS = 60_000;
/** Apple refuses a sign-in after an hour, and more than one change in 20 minutes. */
const SIGN_IN_MS = 50 * MINUTE_MS;
const SIGN_IN_LEAST_MS = 20 * MINUTE_MS;
/** A home waits ten seconds for the whole answer. */
export const ANSWER_MS = 7_000;
const HEALTH_HOLD_MS = 5 * MINUTE_MS;
const WINDOW_MINUTES = 15;
/** Proofs on their way. Anyone can ask for one with a false token. */
const OPEN_PROOFS = 10;
/** Apple's answers about one phone. A person can cause them with a false token of a card. */
const WRONG_TOKEN = ['BadDeviceToken', 'DeviceTokenNotForTopic'];
const NO_PHONE = '0'.repeat(64);

export interface SignInKey {
  key: string;
  key_id: string;
  team_id: string;
}
class SignIn {
  private readonly key: KeyObject;
  private readonly names: SignInKey;
  private text = '';
  private made_at = -Infinity;
  constructor(given: SignInKey) {
    this.key = createPrivateKey(given.key);
    this.names = given;
  }
  /** One sign-in for both connections. */
  current(now: number): string {
    const age = now - this.made_at;
    if (age >= SIGN_IN_MS || age < 0) {
      const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const words =
        part({ alg: 'ES256', kid: this.names.key_id, typ: 'JWT' }) +
        '.' +
        part({ iss: this.names.team_id, iat: Math.floor(now / 1000) });
      const signature = sign('sha256', Buffer.from(words), {
        key: this.key,
        dsaEncoding: 'ieee-p1363',
      });
      this.text = `${words}.${signature.toString('base64url')}`;
      this.made_at = now;
    }
    return this.text;
  }
  refused(now: number): void {
    if (now - this.made_at >= SIGN_IN_LEAST_MS) this.made_at = -Infinity;
  }
}

/** One long connection to Apple. It opens again when it is lost. */
class Connection {
  private session: ClientHttp2Session | undefined;
  private readonly origin: string;
  private readonly sign_in: SignIn;
  private readonly answer_ms: number;
  constructor(origin: string, sign_in: SignIn, answer_ms: number) {
    this.origin = origin;
    this.sign_in = sign_in;
    this.answer_ms = answer_ms;
  }
  private open(): ClientHttp2Session {
    if (this.session && !this.session.closed && !this.session.destroyed) return this.session;
    const session = connect(this.origin);
    session.on('error', () => session.destroy());
    session.on('goaway', () => session.close());
    this.session = session;
    return session;
  }
  /** Finds a dead connection before a message needs it. */
  check(): void {
    const session = this.session;
    if (!session || session.connecting || session.closed || session.destroyed) return;
    const timer = setTimeout(() => this.replace(session), this.answer_ms);
    session.ping(() => clearTimeout(timer));
  }
  /** New messages get a new connection. Messages on the old one can still get their answer. */
  private replace(session: ClientHttp2Session): void {
    if (this.session === session) this.session = undefined;
    session.close();
    setTimeout(() => session.destroy(), this.answer_ms).unref();
  }
  close(): void {
    this.session?.close();
  }
  ask(request: AppleRequest, now: number): Promise<AppleAnswer> {
    return new Promise((resolve) => {
      const none = (reason: string) => resolve({ status: 0, reason, dead_at: null });
      const session = this.open();
      const stream = session.request({
        ':method': 'POST',
        ':path': `/3/device/${request.token}`,
        authorization: `bearer ${this.sign_in.current(now)}`,
        'content-type': 'application/json',
        'apns-topic': request.topic,
        'apns-push-type': request.push_type,
        'apns-priority': '10',
        'apns-expiration': String(request.expiration),
        ...(request.collapse_id ? { 'apns-collapse-id': request.collapse_id } : {}),
      });
      const timer = setTimeout(() => {
        none('Timeout');
        stream.close();
        this.replace(session);
      }, this.answer_ms);
      let status = 0;
      let text = '';
      stream.setEncoding('utf8');
      stream.on('response', (headers) => (status = Number(headers[':status'])));
      stream.on('data', (part: string) => (text += part));
      stream.on('error', () => none('NoConnection'));
      stream.on('close', () => {
        clearTimeout(timer);
        if (!status) return none('NoConnection');
        let detail: { reason?: unknown; timestamp?: unknown } = {};
        try {
          detail = JSON.parse(text) ?? {};
        } catch {}
        const reason = typeof detail.reason === 'string' ? detail.reason : null;
        if (reason === 'ExpiredProviderToken') this.sign_in.refused(now);
        const dead_at = Number.isSafeInteger(detail.timestamp) ? Number(detail.timestamp) : null;
        resolve({ status, reason, dead_at });
      });
      stream.end(request.payload);
    });
  }
}

/** The results of the last 15 minutes, as counts without tokens. */
class Results {
  private readonly minutes = new Map<number, { all: number; failed: number }>();
  add(request: AppleRequest, answer: AppleAnswer, now: number): void {
    const minute = Math.floor(now / MINUTE_MS);
    const counts = this.minutes.get(minute) ?? { all: 0, failed: 0 };
    counts.all += 1;
    // A dead token is normal. The phone is gone, and the way to Apple works.
    const of_phone =
      answer.status === 410 ||
      answer.reason === 'TooManyRequests' ||
      (request.push_type === 'liveactivity' && WRONG_TOKEN.includes(answer.reason ?? ''));
    if (answer.status !== 200 && !of_phone) counts.failed += 1;
    this.minutes.set(minute, counts);
  }
  ok(now: number): boolean {
    let all = 0;
    let failed = 0;
    for (const [minute, counts] of this.minutes) {
      if (minute <= Math.floor(now / MINUTE_MS) - WINDOW_MINUTES) this.minutes.delete(minute);
      else {
        all += counts.all;
        failed += counts.failed;
      }
    }
    return failed < 5 || failed * 5 <= all;
  }
}

class Sender {
  private readonly results = new Results();
  /** Null without a usable key. */
  private readonly messages: Connection | null = null;
  /** Test requests make errors at Apple, so they stay away from the messages. */
  private readonly tests: Connection | null = null;
  private readonly proofs: Connection | null = null;
  private open_proofs = 0;
  private readonly clock: () => number;
  private held: { at: number; answers: Promise<Record<string, string>> } | undefined;
  constructor(key: string, apple: string, clock: () => number, answer_ms: number) {
    this.clock = clock;
    try {
      const sign_in = new SignIn(JSON.parse(key));
      sign_in.current(clock());
      this.messages = new Connection(apple, sign_in, answer_ms);
      this.tests = new Connection(apple, sign_in, answer_ms);
      this.proofs = new Connection(apple, sign_in, answer_ms);
    } catch {
      // Say nothing about the content. Health shows NoKey.
      console.warn('The Apple key is missing or has the wrong form.');
    }
  }
  check(): void {
    this.messages?.check();
    this.tests?.check();
    this.proofs?.check();
  }
  close(): void {
    this.messages?.close();
    this.tests?.close();
    this.proofs?.close();
  }
  private async ask(connection: Connection | null, request: AppleRequest): Promise<AppleAnswer> {
    if (!connection) return { status: 0, reason: 'NoKey', dead_at: null };
    return connection
      .ask(request, this.clock())
      .catch(() => ({ status: 0, reason: 'NoConnection', dead_at: null }));
  }
  async send(request: AppleRequest): Promise<AppleAnswer> {
    if (request.proof) return this.send_proof(request);
    const answer = await this.ask(this.messages, request);
    this.results.add(request, answer, this.clock());
    return answer;
  }
  private async send_proof(request: AppleRequest): Promise<AppleAnswer> {
    if (this.open_proofs >= OPEN_PROOFS)
      return { status: 0, reason: 'TooManyProofs', dead_at: null };
    this.open_proofs += 1;
    try {
      return await this.ask(this.proofs, request);
    } finally {
      this.open_proofs -= 1;
    }
  }
  private async test(topics: string[]): Promise<Record<string, string>> {
    const answers = topics.map(async (topic) => {
      const { status, reason } = await this.ask(this.tests, {
        token: NO_PHONE,
        topic,
        push_type: topic.endsWith('.liveactivity') ? 'liveactivity' : 'alert',
        expiration: 0,
        payload: '{"aps":{}}',
      });
      return [topic, reason ?? String(status)];
    });
    return Object.fromEntries(await Promise.all(answers));
  }
  async health(topics: string[]): Promise<SenderHealth> {
    const now = this.clock();
    if (!this.held || now - this.held.at >= HEALTH_HOLD_MS)
      this.held = { at: now, answers: this.test(topics) };
    const apple = await this.held.answers;
    // Apple knows our sign-in and our topic, and does not know the phone.
    const apple_ok = topics.every((topic) => apple[topic] === 'BadDeviceToken');
    return { apple, apple_ok, sends_ok: this.results.ok(now) };
  }
}

async function json_of(request: IncomingMessage) {
  let text = '';
  request.setEncoding('utf8');
  for await (const part of request) text += part;
  return JSON.parse(text);
}
export function serve(
  port: number,
  key: string,
  options: { apple?: string; clock?: () => number; answer_ms?: number } = {},
): Server {
  const sender = new Sender(
    key,
    options.apple ?? APPLE,
    options.clock ?? Date.now,
    options.answer_ms ?? ANSWER_MS,
  );
  const checks = setInterval(() => sender.check(), MINUTE_MS);
  const server = createServer(async (request, response) => {
    try {
      let result: object = {};
      if (request.url === '/send') result = await sender.send(await json_of(request));
      else if (request.url === '/health') result = await sender.health(await json_of(request));
      else if (request.url !== '/ready') response.statusCode = 404;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(result));
    } catch {
      response.statusCode = 500;
      response.end();
    }
  });
  const stop = () => server.close();
  server.on('close', () => {
    process.off('SIGTERM', stop);
    clearInterval(checks);
    sender.close();
  });
  // Messages on the way get their answer before the process ends.
  process.on('SIGTERM', stop);
  return server.listen(port);
}
