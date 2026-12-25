import { AsyncLocalStorage } from 'node:async_hooks';

/** Seconds of each step of a package build. A step does not count the steps inside it. */
export type StepTimes = Record<string, number>;
interface Step {
  readonly times: StepTimes;
  inner_ms: number;
}
const steps = new AsyncLocalStorage<Step>();

/** `times` fills while `work` runs, so a build that stops leaves the steps that it finished. */
export const with_step_times = <T>(times: StepTimes, work: () => Promise<T>): Promise<T> =>
  steps.run({ times, inner_ms: 0 }, work);
export async function timed_step<T>(name: string, work: () => Promise<T>): Promise<T> {
  const outer = steps.getStore();
  if (!outer) return await work();
  const step: Step = { times: outer.times, inner_ms: 0 },
    started = performance.now();
  try {
    return await steps.run(step, work);
  } finally {
    const total_ms = performance.now() - started;
    outer.inner_ms += total_ms;
    step.times[name] = (step.times[name] ?? 0) + (total_ms - step.inner_ms) / 1000;
  }
}
