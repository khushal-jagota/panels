import { screenShowsOwnWrite } from "../mutate";

/** What the owner takes out of Review in this window, by a key such as `ticket:t_1`. The queue
 *  reports such an end in the same way as an end on another device. */
const taken = new Set<string>();
export const takenHere = (key: string): boolean => taken.has(key);

/** Do a write that takes something out of Review. The queue can show it before the write ends. */
export async function takeFromReview<T>(key: string, write: () => Promise<T>): Promise<T> {
  taken.add(key);
  try {
    const result = await write();
    await screenShowsOwnWrite();
    return result;
  } finally { taken.delete(key); }
}
