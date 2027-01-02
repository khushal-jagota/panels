import type {
  AuthenticationCreds,
  BinaryNode,
  SignalKeyStore,
  SignalDataTypeMap,
  WASocket,
  WAMessage,
  Contact as WAContact,
  Chat,
  AnyMessageContent,
} from 'baileys';
import { basename } from 'node:path';
import { MAXIMUM_FILE_BYTES } from '../configuration.ts';
import type { Contact, Entry } from './history.ts';
import type { Device, DeviceEvents } from './index.ts';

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
export function phoneFromChat(chat: string) {
  const digits = numberOf(chat);
  return digits ? '+' + digits : undefined;
}
const privateChat = (jid: string) => /^\d+@(s\.whatsapp\.net|lid)$/.test(jid);

export async function connect_whatsapp(
  saved: string | null,
  events: DeviceEvents & { fault(): void },
): Promise<Device> {
  const {
    proto,
    Browsers,
    normalizeMessageContent,
    downloadAndProcessHistorySyncNotification,
    getHistoryMsg,
    BufferJSON,
    initAuthCreds,
    makeWASocket,
    DisconnectReason,
    jidNormalizedUser,
    generateMessageIDV2,
  } = await import('baileys');
  const state: {
    creds: AuthenticationCreds;
    keys: Record<string, unknown>;
    aliases?: Record<string, string>;
  } = saved ? JSON.parse(saved, BufferJSON.reviver) : { creds: initAuthCreds(), keys: {} };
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
  const decode = (entry: Entry) =>
    proto.WebMessageInfo.decode(Buffer.from(entry.raw!, 'base64')) as WAMessage;
  const aliases = new Map<string, string>(Object.entries(state.aliases ?? {}));
  const changes: [string, string][] = [];
  const group = (id: string) => /^\d+(?:-\d+)?@g\.us$/.test(id);
  const known = (id: string) => privateChat(id) || group(id);
  const identify = (lid?: string | null, pn?: string | null) => {
    if (lid?.endsWith('@lid') && pn && numberOf(pn) && !aliases.has(lid)) {
      aliases.set(lid, pn);
      changes.push([lid, pn]);
    }
  };
  const chatOf = (id: string) => aliases.get(id) ?? id;
  function contact(id: string, name?: string | null): Contact {
    const chat = chatOf(id);
    const number = numberOf(chat);
    const own = !!number && number === self();
    return {
      chat,
      name: own ? 'Message yourself' : name || undefined,
      recipient: number ? '+' + number : chat,
      group: group(chat),
      self: own,
    };
  }
  function entry(value: WAMessage): Entry | undefined {
    const { key } = value;
    const jid = key.remoteJid;
    const content = normalizeMessageContent(value.message);
    if (!jid || !known(jid) || !key.id || !content || content.protocolMessage) return;
    const doc = content.documentMessage;
    const audio = content.audioMessage;
    const attachment = doc
      ? basename(doc.fileName || 'file')
      : audio
        ? audio.ptt
          ? 'voice.ogg'
          : 'audio.m4a'
        : content.imageMessage
          ? 'photo.jpg'
          : content.videoMessage
            ? 'video.mp4'
            : undefined;
    const original =
      content.conversation ??
      content.extendedTextMessage?.text ??
      doc?.caption ??
      content.imageMessage?.caption ??
      content.videoMessage?.caption ??
      '';
    // The protobuf envelope omits the alternate participant ID.
    const alternate = numberOf(jidNormalizedUser(key.participantAlt));
    return {
      ...(alternate && { participantPhone: '+' + alternate }),
      chat: chatOf(jid),
      message: key.id,
      fromMe: !!key.fromMe,
      sender: key.fromMe ? undefined : value.pushName || key.participant || undefined,
      at: Number(value.messageTimestamp ?? Math.floor(Date.now() / 1000)),
      original,
      attachment,
      raw: Buffer.from(proto.WebMessageInfo.encode(value).finish()).toString('base64'),
    };
  }
  function connect() {
    const current = (socket = makeWASocket({
      auth: { creds: state.creds, keys },
      logger: silent,
      syncFullHistory: true,
      browser: Browsers.macOS('Desktop'),
      shouldSyncHistoryMessage: () => true,
      markOnlineOnConnect: false,
      emitOwnEvents: false,
      enableRecentMessageCache: false,
      maxMsgRetryCount: 0,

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
          events.fault();
          void current.end(undefined);
        } else events.qr(qr);
      }
      if (connection === 'open') {
        connected = true;
        events.phoneAvailable?.();
        events.changed();
        const me = jidNormalizedUser(state.creds.me?.id);
        identify(jidNormalizedUser(state.creds.me?.lid), me);
        if (me) events.save({ contacts: [{ ...contact(me), contactOnly: false }] });
        void current
          .groupFetchAllParticipating()
          .then((groups) => {
            if (current === socket && !closed)
              events.save({
                contacts: Object.values(groups).map((g) => ({
                  ...contact(g.id, g.subject),
                  contactOnly: false,
                })),
              });
          })
          .catch(() => {});
      }
      if (connection !== 'close') return;
      interrupt();
      events.changed();
      const code = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output
        ?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        closed = true;
        events.lost();
        return;
      }
      if (
        !state.creds.me ||
        code === DisconnectReason.badSession ||
        code === DisconnectReason.connectionReplaced ||
        code === DisconnectReason.multideviceMismatch
      ) {
        closed = true;
        events.fault();
        return;
      }
      retry = setTimeout(
        () => {
          if (!closed) connect();
        },
        code === DisconnectReason.restartRequired ? 0 : 3000,
      );
    });

    const sync = (
      contacts: Partial<WAContact>[],
      chats: Partial<Chat>[],
      messages: WAMessage[],
      delta = false,
    ) => {
      if (closed || current !== socket) return;
      for (const row of contacts) {
        identify(row.lid ?? row.id, row.phoneNumber ?? row.id);
      }
      for (const { key } of messages) {
        identify(key.remoteJid, key.remoteJidAlt);
        identify(key.remoteJidAlt, key.remoteJid);
      }
      const peers: Contact[] = [];
      for (const row of contacts)
        if (row.id && known(row.id))
          peers.push({
            ...contact(row.id, row.name || row.notify || row.verifiedName),
            contactOnly: true,
          });
      for (const row of chats)
        if (row.id && known(row.id))
          peers.push({
            ...contact(row.id, row.displayName || row.name),
            unread: row.unreadCount ?? undefined,
            contactOnly: false,
          });
      const items: Entry[] = [];
      const included = new Set(peers.filter((p) => !p.contactOnly).map((p) => p.chat));
      for (const msg of messages) {
        const item = entry(msg);
        if (!item) continue;
        items.push(item);
        if (!included.has(item.chat)) {
          peers.push({
            ...contact(item.chat),
            display: !group(item.chat) && !item.fromMe ? (msg.pushName ?? undefined) : undefined,
            contactOnly: false,
          });
          included.add(item.chat);
        }
      }
      events.save({ contacts: peers, messages: items, aliases: changes.splice(0), delta });
    };
    // A notification can be acknowledged before its download succeeds. Give a missing
    // numbered part one more chance. Only the linked phone can supply this notification.
    const received = new Set<string>();
    const part = (type?: number | null, order?: number | null, request?: string | null) =>
      [type, order, request].join(':');
    current.ev.on(
      'messaging-history.set',
      ({
        contacts,
        chats,
        messages,
        lidPnMappings,
        syncType,
        chunkOrder,
        peerDataRequestSessionId,
      }) => {
        received.add(part(syncType, chunkOrder, peerDataRequestSessionId));
        for (const m of lidPnMappings ?? []) identify(m.lid, m.pn);
        sync(contacts, chats, messages);
      },
    );
    current.ev.on('contacts.upsert', (contacts) => sync(contacts, [], []));
    current.ev.on('contacts.update', (contacts) => sync(contacts, [], []));
    current.ev.on('chats.upsert', (chats) => sync([], chats, []));
    current.ev.on('chats.update', (chats) => sync([], chats, [], true));
    current.ev.on('chats.delete', (ids) => {
      if (current === socket) for (const id of ids) events.clear(chatOf(id));
    });
    current.ev.on('groups.update', (groups) => {
      if (current === socket && !closed)
        events.save({
          contacts: groups.flatMap((g) =>
            g.id && g.subject ? [{ ...contact(g.id, g.subject), contactOnly: false }] : [],
          ),
        });
    });
    current.ev.on('messages.upsert', ({ messages, requestId }) => {
      if (closed || current !== socket) return;
      if (requestId || messages.some((item) => item.key.fromMe)) events.phoneAvailable?.();
      for (const value of messages) {
        if (!value.key.fromMe || !value.message) continue;
        const notice = getHistoryMsg(value.message);
        if (
          !notice ||
          notice.chunkOrder == null ||
          notice.syncType == null ||
          ![0, 2, 3, 6].includes(notice.syncType)
        )
          continue;
        const id = part(notice.syncType, notice.chunkOrder, notice.peerDataRequestSessionId);
        setTimeout(() => {
          if (received.has(id) || closed || current !== socket) return;
          received.add(id);
          void downloadAndProcessHistorySyncNotification(notice, {}, silent, current.getMediaHost())
            .then((data) => {
              if (closed || current !== socket) return;
              for (const mapping of data.lidPnMappings) identify(mapping.lid, mapping.pn);
              sync(data.contacts, data.chats, data.messages);
            })
            .catch(() => {});
        }, 120000).unref();
      }
      sync([], [], messages);
      for (const jid of new Set(messages.map((m) => m.key.remoteJid))) {
        if (!jid?.endsWith('@lid') || aliases.has(jid)) continue;
        void current.signalRepository.lidMapping
          .getPNForLID(jid)
          .then((mapped) => {
            if (!mapped || closed || current !== socket) return;
            identify(jid, jidNormalizedUser(mapped));
            if (aliases.has(jid)) sync([], [{ id: jid }], []);
          })
          .catch(() => {});
      }
    });
    current.ev.on('messages.update', (updates) => {
      for (const { key, update } of updates) {
        if (current !== socket || !key.remoteJid || !key.id || !('message' in update)) continue;
        if (update.message) sync([], [], [{ ...update, key } as WAMessage]);
        else events.clear(chatOf(key.remoteJid), key.id);
      }
    });
    current.ev.on('messages.delete', (deleted) => {
      if (current !== socket) return;
      if ('keys' in deleted) {
        for (const key of deleted.keys)
          if (key.remoteJid && key.id) events.clear(chatOf(key.remoteJid), key.id);
      } else events.clear(chatOf(deleted.jid));
    });
  }
  connect();
  return {
    async lookupPhone(lid) {
      const known = phoneFromChat(chatOf(lid));
      if (known) return known;
      // Baileys reads its local reverse table. It makes no network request.
      const mapped = await socket.signalRepository.lidMapping.getPNForLID(lid);
      return mapped ? phoneFromChat(jidNormalizedUser(mapped)) : undefined;
    },
    account: () => (connected && self() ? '+' + self() : null),
    save: () =>
      JSON.stringify({ ...state, aliases: Object.fromEntries(aliases) }, BufferJSON.replacer),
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
    async older(item, alternate = false) {
      if (!connected || !item.raw) return 'unavailable';
      const msg = decode(item);
      const remoteJid = msg.key.remoteJid;
      if (!remoteJid || chatOf(remoteJid) !== item.chat) return 'unavailable';
      const other =
        remoteJid === item.chat ? [...aliases].find(([, id]) => id === item.chat)?.[0] : item.chat;
      // Baileys documents milliseconds. Whatsmeow uses seconds for the same field.
      await socket.fetchMessageHistory(
        50,
        { ...msg.key, remoteJid: alternate && other ? other : remoteJid },
        alternate ? item.at : item.at * 1000,
      );
      return 'requested';
    },
    async download(item) {
      const stream = await socket.downloadMediaMessage(
        decode(item),
        'stream',
        {},
        {
          reuploadRequest: socket.updateMediaMessage,
          logger: silent,
        },
      );
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const part of stream) {
        size += part.length;
        if (size > MAXIMUM_FILE_BYTES) throw Error('Attachment too large');
        chunks.push(part);
      }
      return Buffer.concat(chunks);
    },
    async send(chat, text, recipient, { quote, file, messageId }) {
      const syncSent = (value: WAMessage) => {
        const item = entry(value);
        if (item) events.save({ messages: [item] });
      };
      const current = socket;

      if (!connected || !known(chat) || contact(chat).recipient !== recipient) return 'changed';
      const quoted = quote ? decode(quote) : undefined;
      const body: AnyMessageContent = !file
        ? { text, linkPreview: null }
        : file.photo
          ? { image: file.bytes, caption: text }
          : {
              document: file.bytes,
              fileName: file.name,
              mimetype: 'application/octet-stream',
              caption: text,
            };
      const id = messageId ?? generateMessageIDV2(state.creds.me?.id);
      let local: WAMessage | undefined;
      let accepted = false;
      return await new Promise<'sent' | 'unknown'>((resolve) => {
        const finish = (result: 'sent' | 'unknown') => {
          if (result === 'sent') {
            accepted = true;
            if (local) syncSent(local);
          }
          clearTimeout(timer);
          current.ws.off('CB:ack,class:message', ack);
          pending.delete(id);
          resolve(result);
        };
        // sendMessage resolves on the socket write, before the service acknowledges the message.
        const ack = ({ attrs }: BinaryNode) => {
          if (attrs.id === id && attrs.from && chatOf(attrs.from) === chat)
            finish(attrs.error ? 'unknown' : 'sent');
        };
        const timer = setTimeout(() => finish('unknown'), 30000);
        pending.set(id, finish);
        current.ws.on('CB:ack,class:message', ack);
        void current
          .sendMessage(chat, body, { messageId: id, quoted })
          .then((message) => {
            if (message && current === socket && !closed) {
              local = message;
              if (accepted) syncSent(message);
            }
          })
          .catch(() => finish('unknown'));
      });
    },
  };
}

// Older encrypted entries still carry the original envelope.
export async function envelopeReader() {
  const { proto, normalizeMessageContent, jidNormalizedUser, getContentType } =
    await import('baileys');
  return (item: Entry) => {
    if (!item.raw) return {};
    try {
      const row = proto.WebMessageInfo.decode(Buffer.from(item.raw, 'base64'));
      const content = normalizeMessageContent(row.message);
      const kind = getContentType(content);
      if (
        row.messageStubType ||
        !kind ||
        kind === 'protocolMessage' ||
        kind === 'reactionMessage' ||
        kind === 'encReactionMessage' ||
        kind === 'statusNotificationMessage'
      )
        return null;
      const media =
        content?.documentMessage ??
        content?.imageMessage ??
        content?.audioMessage ??
        content?.videoMessage;
      const participant = jidNormalizedUser(row.key?.participant || row.participant || undefined);
      return {
        participant,
        sender: row.pushName ?? undefined,
        answers: (media ?? content?.extendedTextMessage)?.contextInfo?.stanzaId ?? undefined,
        type: media?.mimetype ?? undefined,
        size: media?.fileLength == null ? undefined : Number(media.fileLength),
      };
    } catch {
      return {};
    }
  };
}
