/** A page and its frame can come from two versions, so each message has its word under both names. */
export const frameSays = (about: string, rest: object = {}) => ({ panels: about, regularStaff: about, ...rest });
/** An older page around a frame checks only the old name and passes the message on. So two different
 * words count as none. */
export const frameWord = (data: unknown): unknown => {
  const { regularStaff, panels } = (data ?? {}) as Record<string, unknown>;
  if (regularStaff === undefined) return panels;
  return panels === undefined || panels === regularStaff ? regularStaff : undefined;
};
