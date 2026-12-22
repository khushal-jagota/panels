const PREFIX = 'reply-failed-';

/** The iPhone app gives its own alert this identifier, so iOS shows only one of the two. */
export const failed_reply_tag = (message_id: string): string => PREFIX + message_id;
export const is_failed_reply_tag = (tag: string): boolean => tag.startsWith(PREFIX);
