import type {
  AuthenticationCreds,
  BinaryNode,
  SignalKeyStore,
  SignalDataTypeMap,
  WASocket,
} from 'baileys';
import type { OpenDevice } from './index.ts';

const silent = {
  level: 'silent',
  child() {
    return this;
  },
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
};
const numberOf = (jid: string | undefined) => jid?.match(/^(\d+)@s\.whatsapp\.net$/)?.[1];
const privateChat = (jid: string) => /^\d+@(s\.whatsapp\.net|lid)$/.test(jid);

export const open_whatsapp: OpenDevice = async (saved, events) => {
  const {
    proto,
    BufferJSON,
    initAuthCreds,
    makeWASocket,
    DisconnectReason,
    jidNormalizedUser,
    generateMessageIDV2,
  } = await import('baileys');
  const state: { creds: AuthenticationCreds; keys: Record<string, unknown> } = saved
    ? JSON.parse(saved, BufferJSON.reviver)
    : { creds: initAuthCreds(), keys: {} };
  const keys: SignalKeyStore = {
    get<T extends keyof SignalDataTypeMap>(type: T, ids: string[]) {
      return Object.fromEntries(
        ids.flatMap((id) => {
          let value = state.keys[type + ':' + id];
          if (type === 'app-state-sync-key' && value)
            value = proto.Message.AppStateSyncKeyData.fromObject(value);
          return value == null ? [] : [[id, value as SignalDataTypeMap[T]]];
        }),
      );
    },
    set(changes) {
      for (const [type, values] of Object.entries(changes)) {
        for (const [id, value] of Object.entries(values)) {
          const key = type + ':' + id;
          if (value === null) delete state.keys[key];
          else state.keys[key] = value;
        }
      }
      events.changed();
    },
  };
  let socket: WASocket;
  let closed = false;
  let connected = false;
  let retry: NodeJS.Timeout | undefined;
  const self = () => numberOf(jidNormalizedUser(state.creds.me?.id));
  const pending = new Map<string, (result: 'sent' | 'unknown') => void>();
  const interrupt = () => {
    connected = false;
    for (const finish of pending.values()) finish('unknown');
  };
  function connect() {
    const current = (socket = makeWASocket({
      auth: { creds: state.creds, keys },
      logger: silent,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      markOnlineOnConnect: false,
      emitOwnEvents: false,
      enableRecentMessageCache: false,
      maxMsgRetryCount: 0,
      shouldIgnoreJid: (jid) => !privateChat(jid),
      getMessage: async () => undefined,
    }));
    current.ev.on('creds.update', (changes) => {
      if (closed || current !== socket) return;
      Object.assign(state.creds, changes);
      events.changed();
    });
    current.ev.on('connection.update', ({ connection, qr, lastDisconnect }) => {
      if (closed || current !== socket) return;
      if (qr) {
        if (saved || state.creds.me) {
          closed = true;
          events.lost();
          void current.end(undefined);
        } else events.qr(qr);
      }
      if (connection === 'open') connected = true;
      if (connection !== 'close') return;
      interrupt();
      const code = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output
        ?.statusCode;
      if (
        !state.creds.me ||
        code === DisconnectReason.loggedOut ||
        code === DisconnectReason.badSession ||
        code === DisconnectReason.connectionReplaced ||
        code === DisconnectReason.multideviceMismatch
      ) {
        closed = true;
        events.lost();
        return;
      }
      retry = setTimeout(
        () => {
          if (!closed) connect();
        },
        code === DisconnectReason.restartRequired ? 0 : 3000,
      );
    });
    const resolving = new Map<string, string>();
    const clear = (jid: string) => {
      resolving.delete(jid);
      events.clear(jid);
    };
    current.ev.on('messages.upsert', ({ type, messages }) => {
      if (closed || current !== socket || type !== 'notify') return;
      for (const { key, message } of messages) {
        const jid = key.remoteJid;
        if (!jid || !privateChat(jid)) continue;
        const original = message?.conversation ?? message?.extendedTextMessage?.text;
        const id = key.id;
        if (key.fromMe || !id || !original) {
          clear(jid);
          continue;
        }
        const accept = (number: string | undefined) => {
          if (!number || number === self()) return clear(jid);
          events.incoming({ chat: jid, recipient: '+' + number, original, message: id });
        };
        if (!jid.endsWith('@lid')) {
          accept(numberOf(jid));
          continue;
        }
        // A linked-device ID can arrive without a number. Only the current mapping identifies it.
        clear(jid);
        resolving.set(jid, id);
        void current.signalRepository.lidMapping
          .getPNForLID(jid)
          .catch(() => null)
          .then((mapped) => {
            if (closed || current !== socket || resolving.get(jid) !== id) return;
            resolving.delete(jid);
            const number = numberOf(jidNormalizedUser(mapped ?? undefined));
            const alternate = numberOf(jidNormalizedUser(key.remoteJidAlt ?? undefined));
            if (!alternate || alternate === number) accept(number);
          });
      }
    });
    current.ev.on('messages.update', (updates) => {
      for (const { key, update } of updates)
        if (current === socket && key.remoteJid && 'message' in update) clear(key.remoteJid);
    });
    current.ev.on('messages.delete', (deleted) => {
      if (current !== socket) return;
      if ('keys' in deleted) {
        for (const key of deleted.keys) if (key.remoteJid) clear(key.remoteJid);
      } else clear(deleted.jid);
    });
  }
  connect();
  return {
    account: () => (connected && self() ? '+' + self() : null),
    save: () => JSON.stringify(state, BufferJSON.replacer),
    async close(unlink) {
      closed = true;
      clearTimeout(retry);
      interrupt();
      try {
        if (unlink) await socket.logout();
        return true;
      } finally {
        await socket.end(undefined);
      }
    },
    async send(chat, text, recipient) {
      const current = socket;
      if (chat.endsWith('@lid')) {
        const mapped = await current.signalRepository.lidMapping.getPNForLID(chat);
        if (
          !mapped ||
          '+' + numberOf(jidNormalizedUser(mapped)) !== recipient ||
          current !== socket ||
          !connected
        )
          return 'changed';
      }
      const id = generateMessageIDV2(state.creds.me?.id);
      return await new Promise<'sent' | 'unknown'>((resolve) => {
        const finish = (result: 'sent' | 'unknown') => {
          clearTimeout(timer);
          current.ws.off('CB:ack,class:message', ack);
          pending.delete(id);
          resolve(result);
        };
        // sendMessage resolves on the socket write, before the service acknowledges the message.
        const ack = ({ attrs }: BinaryNode) => {
          if (attrs.id === id && attrs.from === chat) finish(attrs.error ? 'unknown' : 'sent');
        };
        const timer = setTimeout(() => finish('unknown'), 30000);
        pending.set(id, finish);
        current.ws.on('CB:ack,class:message', ack);
        void current
          .sendMessage(chat, { text, linkPreview: null }, { messageId: id })
          .catch(() => finish('unknown'));
      });
    },
  };
};
