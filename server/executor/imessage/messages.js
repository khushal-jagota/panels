// The signed app runs this function in JavaScriptCore. Only its four operations touch macOS.
(function messages(request, sql, contacts, openFile, send) {
  const { action, chat, offset = 0, query = '' } = request;
  const page = 50;
  const names = new Map((action==='send' || action==='open_media' ? [] : contacts()).map(([address, name]) => [normalize(address), name]));
  function normalize(value) {
    return value.includes('@') ? value.toLowerCase() : value.replace(/[^0-9]/g, '');
  }
  const who = (address) => names.get(normalize(address)) || address;
  const includes = (value) => value && value.toLowerCase().includes(query.toLowerCase());
  function answer(name, to, route) {
    if (!route || !to)
      return {error:'The service or recipient is unknown. Check the chat in Messages.'};
    if (action === 'target') return {target:{chat,name,to,route}};
    if (route !== request.route || to !== request.to)
      return {error:'The service or recipients changed. Read the chat again.'};
    if (!(Date.now() < request.expires))
      return {error:'The request expired on the Mac. Nothing was sent.'};
    return send(chat,route);
  }
  const writing = action === 'target' || action === 'send';
  if (writing && !chat.includes(';')) {
    if (chat.length > 254 || !/^(?:\+[1-9][0-9]{6,14}|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,63})$/.test(chat))
      return {error:'Use an exact iMessage email, a number with + and country code, or a chat ID from list_chats.'};
    return answer(who(chat),chat,'iMessage');
  }
  const members = new Map();
  if (action === 'list_chats' || chat) {
    for (const { id, address } of sql(
      `SELECT j.chat_id AS id, h.id AS address
      FROM chat_handle_join j JOIN handle h ON h.ROWID=j.handle_id
      ${chat?'WHERE j.chat_id=(SELECT ROWID FROM chat WHERE guid=?)':''}
      ORDER BY j.chat_id,h.id`,
      chat?[chat]:[],
    )) {
      if (!members.has(id)) members.set(id, []);
      members.get(id).push(address);
    }
  }
  function conversation(row) {
    const group = row.guid.includes(';+;');
    const people = members.get(row.id) || [];
    if (!group && !people.length && row.address) people.push(row.address);
    const recipient = people.join(', ');
    const name = row.name || people.map(who).join(', ');
    const route = [row.service, row.latest].find((v) => ['iMessage', 'SMS', 'RCS'].includes(v));
    return { chat: row.guid, recipient, name, group, route, unread: row.unread };
  }
  const chats = `SELECT c.ROWID AS id,c.guid,c.display_name AS name,c.chat_identifier AS address,
    c.service_name AS service,
    (SELECT m.service FROM chat_message_join j JOIN message m ON m.ROWID=j.message_id
     WHERE j.chat_id=c.ROWID ORDER BY j.message_date DESC LIMIT 1) AS latest,
    (SELECT count(*) FROM chat_message_join j JOIN message m ON m.ROWID=j.message_id
     WHERE j.chat_id=c.ROWID AND m.is_from_me=0 AND m.is_read=0) AS unread FROM chat c`;
  if (action === 'list_chats') {
    const found = sql(
      chats +
        ` ORDER BY (SELECT max(message_date) FROM chat_message_join
      WHERE chat_id=c.ROWID) DESC,c.ROWID DESC`,
      [],
    )
      .map(conversation)
      .filter(
        (c) =>
          !query ||
          [c.name, c.recipient, c.chat, ...c.recipient.split(', ').map(who)].some(includes),
      );
    return {
      result: {
        chats: found.slice(offset, offset + page),
        total: found.length,
        next: found.length > offset + page ? offset + page : null,
      },
    };
  }
  const rows = chat ? sql(chats + ' WHERE c.guid=?', [chat]) : [];
  if ((action !== 'search_messages' || chat) && rows.length !== 1)
    return {
      error: 'Choose an existing chat from list_chats.',
    };
  const row = rows[0],
    peer = row && conversation(row);
  if (writing) {
    if (!peer.group && peer.recipient.includes(', '))
      return {error:'The direct chat has more than one recipient. Check it in Messages.'};
    return answer(peer.name,peer.recipient,peer.route);
  }
  const files = `SELECT a.filename AS path,a.transfer_name AS name FROM message_attachment_join j
    JOIN attachment a ON a.ROWID=j.attachment_id WHERE j.message_id=? ORDER BY a.ROWID`;
  if (action === 'open_media') {
    const [item] = sql(
      `SELECT m.ROWID AS id FROM message m JOIN chat_message_join j ON m.ROWID=j.message_id
      WHERE j.chat_id=? AND m.guid=?`,
      [row.id, request.message],
    );
    const file = item && sql(files, [item.id])[(request.part || 1) - 1];
    if (!file?.path || !openFile(file.path))
      return { error: 'This file is unavailable. Download it in Messages on the Mac.' };
    return { file: (file.name || file.path).split('/').pop() };
  }
  if (action !== 'read_chat' && action !== 'search_messages')
    return { error: 'Choose a listed message tool.' };
  const search = action === 'search_messages';
  const messages = [];
  let skip = search ? offset : 0;
  let start = search ? 0 : offset;
  const batch = search ? 500 : page + 1;
  while (messages.length <= page) {
    const items = sql(
      `SELECT m.ROWID AS id,c.guid AS chat,m.guid AS message,m.text AS original,
      CASE WHEN m.text IS NULL THEN m.attributedBody END AS body, m.is_from_me AS mine,
      h.id AS address, m.cache_has_attachments AS media, m.date/1000000000+978307200 AS at
      FROM message m JOIN chat_message_join j ON j.message_id=m.ROWID JOIN chat c ON c.ROWID=j.chat_id
      LEFT JOIN handle h ON h.ROWID=m.handle_id ${row ? 'WHERE j.chat_id=?' : ''}
      ORDER BY ${row ? 'j.message_date' : 'm.date'} DESC,m.ROWID DESC LIMIT ? OFFSET ?`,
      [...(row ? [row.id] : []), batch, start],
    );
    for (const item of items) {
      const sender = item.mine ? 'You' : who(item.address || '');
      const original = item.original || item.body || '';
      const attachments = item.media
        ? sql(files, [item.id]).map((f, i) => ({
            part: i + 1,
            name: f.name || f.path?.split('/').pop() || 'File',
          }))
        : [];
      if (search && ![original, sender, ...attachments.map((f) => f.name)].some(includes)) continue;
      if (skip) {
        skip--;
        continue;
      }
      messages.push({
        chat: item.chat,
        message: item.message,
        at: item.at,
        original,
        fromMe: !!item.mine,
        sender,
        ...(attachments.length ? { attachment: attachments[0].name, attachments } : {}),
      });
      if (messages.length > page) break;
    }
    start += items.length;
    if (items.length < batch) break;
  }
  return {
    result: {
      ...(!search && peer),
      messages: messages.slice(0, page),
      next: messages.length > page ? offset + page : null,
    },
  };
});
