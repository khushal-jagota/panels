import { REPEATED_PRESS_SECONDS, SAME_PRESS_SECONDS } from '../configuration.ts';

interface KeptPress {
  press_id: string;
  same: string;
  at: number;
  answer: Promise<unknown>;
}
/** Two quick presses do the work once, and both get its answer. A press that failed can run again. */
export class OnePress {
  private kept: KeptPress[] = [];
  run<Answer>(
    press_id: string,
    same: string,
    now: number,
    work: () => Promise<Answer>,
  ): Promise<Answer> {
    this.kept = this.kept.filter((press) => now - press.at <= REPEATED_PRESS_SECONDS);
    const before = this.kept.find(
      (press) =>
        press.same === same &&
        (press.press_id === press_id || now - press.at <= SAME_PRESS_SECONDS),
    );
    if (before) return before.answer as Promise<Answer>;
    const press: KeptPress = { press_id, same, at: now, answer: work() };
    this.kept.push(press);
    press.answer.catch(() => {
      this.kept = this.kept.filter((one) => one !== press);
    });
    return press.answer as Promise<Answer>;
  }
}
