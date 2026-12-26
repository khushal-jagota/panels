import type { Database } from '../core/database/contracts.ts';
import type { MemoryTokens } from './contracts.ts';

const DAY_SECONDS = 86_400;

/** The tokens of the agents that work for the memory. GBrain counts its own questions. */
export class AgentTokens {
  readonly #database: Database;
  constructor(database: Database) {
    this.#database = database;
  }
  add(tokens: number, now: number): void {
    this.#database.write((tx) => {
      tx.run('INSERT INTO learning_tokens(used_at,tokens) VALUES(?,?)', [now, tokens]);
      tx.run('DELETE FROM learning_tokens WHERE used_at<?', [now - 100 * DAY_SECONDS]);
    });
  }
  totals(now: number): MemoryTokens {
    const since = (days: number) =>
      this.#database.read(
        (sql) =>
          sql.get<{ n: number }>(
            'SELECT coalesce(sum(tokens),0) AS n FROM learning_tokens WHERE used_at>?',
            [now - days * DAY_SECONDS],
          )!.n,
      );
    return { day: since(1), week: since(7), month: since(30), quarter: since(90) };
  }
}
