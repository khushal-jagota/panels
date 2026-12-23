import { writeSync } from 'node:fs';

export function begin_startup_phase(name: string): () => void {
  const began = performance.now();
  const write = (state: 'start' | 'end') => {
    try {
      writeSync(
        2,
        `Regular Staff startup ${process.pid}: ${name} ${state} ${(performance.now() - began).toFixed(1)}ms\n`,
      );
    } catch {}
  };
  write('start');
  return () => write('end');
}
