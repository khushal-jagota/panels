/** A page and its frame can come from two versions, so each message has its word under both names. */
export const frameSays = (about: string, rest: object = {}) => ({ panels: about, regularStaff: about, ...rest });
export const frameWord = (data: unknown): unknown => {
  const { regularStaff, panels } = (data ?? {}) as Record<string, unknown>;
  return regularStaff ?? panels;
};
