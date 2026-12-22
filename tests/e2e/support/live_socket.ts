import type { BrowserContext, Page } from '@playwright/test';

export async function refuseLiveSubscriptions(
  target: Page | BrowserContext,
  kind: 'navigation' | 'conversation_view' | 'conversation_events',
  refusing: () => boolean | Promise<boolean>,
): Promise<void> {
  await target.routeWebSocket(/\/api\/live$/, (socket) => {
    const server = socket.connectToServer();
    let injected = 0;
    let last = 0;
    const kinds = new Map<string, string>();
    server.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (frame.kind === 'ready') frame.data.requests = false;
      frame.seq += injected;
      last = frame.seq;
      socket.send(JSON.stringify(frame));
    });
    socket.onMessage(async (message) => {
      const frame = JSON.parse(String(message));
      if (frame.op === 'subscribe') kinds.set(frame.id, frame.kind);
      const matches = (frame.op === 'subscribe' && frame.kind === kind) ||
        (frame.op === 'rescope' && kinds.get(frame.id) === kind);
      if (matches && await refusing()) {
        injected += 1;
        socket.send(JSON.stringify({ seq: ++last, sub: frame.id, kind: 'ended', data: { status: 503, detail: 'Refused by the test.' } }));
        if (frame.op === 'rescope') server.send(JSON.stringify({ op: 'unsubscribe', id: frame.id }));
        return;
      }
      server.send(message);
    });
  });
}

export async function keepHttpRequests(context: BrowserContext, beforeTranscript?: () => Promise<void>): Promise<void> {
  await context.routeWebSocket(/\/api\/live$/, socket => {
    const server = socket.connectToServer();
    if (beforeTranscript) socket.onMessage(async message => {
      const frame = JSON.parse(String(message));
      if (frame.op === 'subscribe' && frame.kind === 'conversation_view' && frame.params.transcript === 'true') {
        await beforeTranscript();
      }
      server.send(message);
    });
    server.onMessage(message => {
      const frame = JSON.parse(String(message));
      if (frame.kind === 'ready') frame.data.requests = false;
      socket.send(JSON.stringify(frame));
    });
  });
}
