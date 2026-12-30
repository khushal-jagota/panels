/** The "Worked for" line in Focus and Team. workedLine.cases.json lists what each client must draw. */

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds >= 3600)
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder === 0 ? `${minutes}m` : `${minutes}m ${remainder}s`;
}

export function workedSentence(seconds: number | null, turns = 1): string {
  const worked = turns === 1 ? 'Worked' : `Worked ${turns} times`;
  return seconds === null || seconds <= 0 ? worked : `${worked} for ${formatDuration(seconds)}`;
}

export type FinishedTurn = { key: string; seconds: number | null };
export type WorkedLine = { turns: number; seconds: number };

/**
 * One line for each run of finished turns, by the key of the run's last turn. `drawn` is the
 * thread in order: a finished turn, or null for anything else that is drawn. Leave out what
 * draws nothing. The last turn keeps its key when older turns load above it.
 */
export function workedLines(drawn: Iterable<FinishedTurn | null>): Map<string, WorkedLine> {
  const lines = new Map<string, WorkedLine>();
  let last: FinishedTurn | null = null;
  for (const turn of drawn) {
    if (turn !== null) {
      const line: WorkedLine = (last && lines.get(last.key)) ?? { turns: 0, seconds: 0 };
      if (last) lines.delete(last.key);
      lines.set(turn.key, {
        turns: line.turns + 1,
        seconds: line.seconds + Math.max(0, turn.seconds ?? 0),
      });
    }
    last = turn;
  }
  return lines;
}
