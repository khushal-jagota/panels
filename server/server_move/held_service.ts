import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, fsyncSync, openSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { PlannerError } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import type { WriteAdmission } from '../environments/write_admission.ts';
import { now_ms } from '../executor/clock.ts';
import { record_checker_heartbeat } from '../stalls/checker.ts';
import { read_server_location } from '../server_link/data.ts';
import type {
  ServerMoveCommitReply,
  ServerMoveHeldIdentity,
  ServerMoveHeldMarker,
  ServerMoveProbeAnswer,
  ServerMoveProbeJob,
  ServerMoveView,
} from './contracts.ts';
import { SERVER_MOVE_HELD_FILE } from './contracts.ts';
import { SERVER_MOVE_KEPT_PROBE_JOBS } from './configuration.ts';
import { read_held_marker } from './hold.ts';
import {
  held_commit_state,
  left_out_note,
  local_settings_note,
  old_command_note,
  parse_left_out,
} from './logic/run.ts';

export interface HeldServerMoveOptions {
  readonly database: Database;
  readonly data_directory: string;
  readonly write_admission: WriteAdmission;
  /** The loopback port of this server. */
  readonly port: number;
}

function finished_view(marker: ServerMoveHeldMarker, port: number, note: string): ServerMoveView {
  const now = now_ms();
  return {
    move_id: marker.move_id,
    target_machine_id: marker.target_machine_id,
    server_url: marker.server_url,
    port,
    phase: 'moved',
    failure: null,
    note,
    started_at_ms: now,
    updated_at_ms: now,
  };
}
function conflict(text: string): PlannerError {
  return new PlannerError('revision_conflict', text);
}

export class HeldServerMove {
  private readonly options: HeldServerMoveOptions;
  private marker: ServerMoveHeldMarker | null;
  private readonly jobs = new Map<string, string>();
  private finished: ServerMoveView | null = null;

  constructor(options: HeldServerMoveOptions) {
    this.options = options;
    this.marker = read_held_marker(options.data_directory);
  }

  /**
   * A commit that wrote the next move number but stopped before it removed the marker is
   * finished at startup, before the server decides whether it starts held.
   */
  recover(): void {
    const marker = this.marker;
    if (marker === null) return;
    const location = this.options.database.read(read_server_location);
    let state: 'commit' | 'done';
    try {
      state = held_commit_state(marker, location);
    } catch {
      return;
    }
    if (state === 'done') this.release(marker);
  }

  identity(): ServerMoveHeldIdentity {
    if (this.marker === null) throw new PlannerError('not_found', 'No move holds this server.');
    return { move_id: this.marker.move_id };
  }

  /**
   * The end of the move that brought this server here, when the person still has something to do.
   * It stays until the next restart.
   */
  result(): ServerMoveView | null {
    return this.finished;
  }

  require_target(machine_id: string): ServerMoveHeldMarker {
    const marker = this.marker;
    if (marker === null) throw new PlannerError('not_found', 'No move holds this server.');
    if (machine_id !== marker.target_machine_id)
      throw new PlannerError('agent_forbidden', 'Only the target machine of the move may ask.');
    return marker;
  }

  probe(machine_id: string): ServerMoveProbeJob {
    this.require_target(machine_id);
    const job: ServerMoveProbeJob = {
      job_id: randomUUID(),
      nonce: randomBytes(32).toString('hex'),
    };
    this.jobs.set(job.job_id, job.nonce);
    for (const job_id of this.jobs.keys()) {
      if (this.jobs.size <= SERVER_MOVE_KEPT_PROBE_JOBS) break;
      this.jobs.delete(job_id);
    }
    return job;
  }

  answer(machine_id: string, job_id: string, body: unknown): ServerMoveProbeAnswer {
    this.require_target(machine_id);
    const nonce = (body as { nonce?: unknown } | null)?.nonce;
    const expected = this.jobs.get(job_id);
    if (expected === undefined) throw new PlannerError('not_found', 'This test job is unknown.');
    if (
      typeof nonce !== 'string' ||
      nonce.length !== expected.length ||
      !timingSafeEqual(Buffer.from(nonce), Buffer.from(expected))
    )
      throw conflict('The test job answer does not match.');
    this.jobs.delete(job_id);
    return { answered: true };
  }

  /**
   * One database write takes the server: the next move number, its address and the home mark. The
   * old server cannot go back any more, so nothing else belongs in this write. The labels of the
   * Tickets follow in `tickets/core/home_labels.ts`.
   */
  commit(machine_id: string, body: unknown): ServerMoveCommitReply {
    const marker = this.require_target(machine_id);
    if ((body as { move_id?: unknown } | null)?.move_id !== marker.move_id)
      throw conflict('This commit names another move.');
    const next = this.options.database.write((tx) => {
      let state: 'commit' | 'done';
      try {
        state = held_commit_state(marker, read_server_location(tx));
      } catch (error) {
        throw conflict(error instanceof Error ? error.message : String(error));
      }
      if (state === 'commit') {
        if (!tx.get('SELECT 1 FROM machines WHERE machine_id=?', [marker.target_machine_id]))
          throw conflict('The target machine is not in the copied record.');
        tx.run('UPDATE server_link SET move_number=?, server_url=? WHERE singleton=1', [
          marker.move_number + 1,
          marker.server_url,
        ]);
        tx.run('UPDATE machines SET is_home=CASE WHEN machine_id=? THEN 1 ELSE 0 END', [
          marker.target_machine_id,
        ]);
      }
      return read_server_location(tx)!;
    });
    this.release(marker);
    const {
      old_command: command,
      left_out: sent,
      local_settings: local,
    } = body as {
      local_settings?: unknown;
      old_command?: unknown;
      left_out?: unknown;
    };
    const left_out = parse_left_out(sent);
    const notes = [
      ...(typeof command === 'string' ? [old_command_note(command)] : []),
      ...(left_out === undefined ? [] : [left_out_note(left_out)]),
      ...(Array.isArray(local) && local.length ? [local_settings_note(local.map(String))] : []),
    ];
    if (notes.length) this.finished = finished_view(marker, this.options.port, notes.join(' '));
    return { server_id: next.server_id, move_number: next.move_number };
  }

  /** Remove the marker, then reopen writes. */
  private release(marker: ServerMoveHeldMarker): void {
    const { data_directory, write_admission } = this.options;
    // Without the marker the watchdog reads the heartbeat, and the copied one is the old server's.
    this.options.database.write((tx) => record_checker_heartbeat(tx, now_ms()));
    try {
      unlinkSync(join(data_directory, SERVER_MOVE_HELD_FILE));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const directory = openSync(data_directory, 'r');
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
    this.marker = null;
    this.jobs.clear();
    write_admission.reopen('move', marker.move_id);
  }
}
