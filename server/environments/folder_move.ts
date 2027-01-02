import { FOLDER_MOVE_SECONDS, FOLDER_MOVE_WAIT_SECONDS } from './updates/configuration.ts';
import type { WriteAdmission } from './write_admission.ts';

export interface FolderMoveOperations {
  /** The move began, and has no result yet. */
  unfinished(): boolean;
  /** Stops this home and moves it. Null if this home keeps its folder. */
  readonly start: (() => Promise<void>) | null;
  /** The last move went back, so this home still has its old folder. */
  readonly kept?: { readonly id: string; readonly again: boolean } | null;
}
export interface FolderMoveContext {
  readonly operations: FolderMoveOperations;
  /** This is the first start of a new version, from its Update. */
  readonly after_update: boolean;
  readonly home_machine_id: string;
  readonly write_admission: WriteAdmission;
  /** `wait` while the Update of this home or of a computer works, `never` if one went back. */
  may_start(): 'now' | 'wait' | 'never';
  emit_change(): void;
  readonly now?: () => number;
}
/**
 * A home goes to its new folder only at the end of its Update, before the interrupted turns of its
 * computer go on. So each turn stops one time, and a person sees one Update.
 */
export class FolderMove {
  private state: 'over' | 'waits' | 'moves';
  private readonly started: number;
  private readonly context: FolderMoveContext;
  constructor(context: FolderMoveContext) {
    this.context = context;
    this.started = this.now();
    this.state = context.operations.unfinished()
      ? 'moves'
      : context.after_update && context.operations.start
        ? 'waits'
        : 'over';
    if (this.state !== 'over') context.write_admission.hold_computer(context.home_machine_id);
  }
  private now(): number {
    return this.context.now?.() ?? Date.now();
  }
  /** For the card of the Update, in milliseconds. Null when the Update has nothing more to do. */
  get deadline(): number | null {
    return this.state === 'over'
      ? null
      : this.started + (FOLDER_MOVE_WAIT_SECONDS + FOLDER_MOVE_SECONDS) * 1000;
  }
  /** No computer begins its update now, because it could not reach this home. */
  get moves(): boolean {
    return this.state === 'moves';
  }
  /** False when there is nothing more to do. */
  async advance(): Promise<boolean> {
    const { operations } = this.context;
    if (this.state === 'moves') {
      // The program of the move ends in each case. If it cannot, no turn waits for it forever.
      if (!operations.unfinished() || this.now() >= this.deadline!) this.end();
    } else if (this.state === 'waits') {
      const answer = this.context.may_start();
      if (answer === 'never' || this.now() >= this.started + FOLDER_MOVE_WAIT_SECONDS * 1000)
        this.end();
      else if (answer === 'now') {
        this.state = 'moves';
        try {
          await operations.start!();
        } catch (error) {
          console.error('The home keeps its old folder for now', error);
          if (!operations.unfinished()) this.end();
        }
      }
    }
    return this.state !== 'over';
  }
  private end(): void {
    this.state = 'over';
    this.context.write_admission.release_computer();
    this.context.emit_change();
  }
}
