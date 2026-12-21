const prefix = '/api/conversation/conversations/';

/** Where to fetch a file one of this conversation's messages carries. */
export function conversationFileHref(conversationId: string, storedFileId: string): string {
  return `${prefix}${encodeURIComponent(conversationId)}/files/${encodeURIComponent(storedFileId)}`;
}

/** Read the original segments before URL normalization. Callers check the server separately. */
export function conversationFileAddress(path: string) {
  if (!path.startsWith(prefix)) return null;
  const parts = path.slice(prefix.length).split('/');
  if (parts.length !== 3 || parts[1] !== 'files') return null;
  try {
    const conversation = decodeURIComponent(parts[0]!);
    const file = decodeURIComponent(parts[2]!);
    if (!/^[\w-]+$/.test(conversation) || !/^[\w-]+$/.test(file)) return null;
    return { conversation, file };
  } catch {
    return null;
  }
}
