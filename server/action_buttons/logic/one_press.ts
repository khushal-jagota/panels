import type { WriteDoor } from '../../core/database/contracts.ts';
import type { PressAnswer } from '../../shared/pages.ts';
import { REPEATED_PRESS_SECONDS, SAME_PRESS_SECONDS } from '../configuration.ts';
import { save_answer } from '../data/presses.ts';

interface KeptPress {
  press_id: string;
  same: string;
  at: number;
  answer: Promise<PressAnswer>;
}
/** Two quick presses do the work once, and both get its answer. A press that failed can run again. */
export class OnePress {
  private kept: KeptPress[] = [];
  run(
    database: WriteDoor,
    press_id: string,
    same: string,
    now: number,
    work: () => Promise<PressAnswer>,
  ): Promise<PressAnswer> {
    this.kept = this.kept.filter((press) => now - press.at <= REPEATED_PRESS_SECONDS);
    const repeat = this.kept.find((press) => press.same === same && press.press_id === press_id);
    if (repeat) return repeat.answer;

    const first = this.kept.find(
      (press) => press.same === same && now - press.at <= SAME_PRESS_SECONDS,
    );
    const press: KeptPress = {
      press_id,
      same,
      // Joining a press must not extend the three seconds for new presses.
      at: first?.at ?? now,
      answer: first
        ? first.answer.then((answer) => {
            database.write((tx) => save_answer(tx, press_id, answer), { changeSignal: 'silent' });
            return answer;
          })
        : work(),
    };
    this.kept.push(press);
    press.answer.catch(() => {
      this.kept = this.kept.filter((one) => one !== press);
    });
    return press.answer;
  }
}
