import { RETRY_POLL_MS, retryAllowed, retryDeadline } from './retry';
import { reporter } from '../failures/report';
import { setTimeout as wait } from 'node:timers/promises';
import type { UpdateAttemptView } from '../../../server/environments/updates/view_contracts';
import { UpdateConnectionError, type Adoption, type ConfirmedUpdate, type DesktopServerStatus, type DesktopUpdateRun, type DesktopUpdateResult,
  type DesktopUpdateServer, type DesktopUpdateView, type ShellUpdates, type UpdateStore } from './contracts';
import { attemptProgress, installedAtLeast, serverUpdateNotice } from './logic';
import { CONFIRMATION_MAX_AGE_MS, MAC_OFFER_MS, RUN_POLL_MS, UPDATE_WAIT_MS } from './configuration';

type Target = NonNullable<ConfirmedUpdate['server']>;
type Retry = ConfirmedUpdate['retryStep'];

const selected = (machines: Readonly<Target['machines']>): Target['machines'] =>
  machines.map(({ machine_id, target_build_id }) => ({ machine_id, target_build_id }));

export function desktopUpdateRun({
  address, store, server, checkMac, installMac, changed, wasRefused, needs, computer = 'Mac', updateApp = 'Mac app',
  delay = (signal: AbortSignal, ms = RUN_POLL_MS) => wait(ms, undefined, { signal }),
}: {
  address: () => string | null;
  store: UpdateStore;
  server: () => DesktopUpdateServer | null;
  checkMac: (signal?: AbortSignal) => Promise<boolean>;
  installMac: ShellUpdates['installForUpdate'];
  changed: () => void;
  wasRefused?: (version: string) => boolean;
  needs?: string;
  computer?: string;
  updateApp?: string;
  delay?: (signal: AbortSignal, ms?: number) => Promise<void>;
}): DesktopUpdateRun {
  const macCheckError = `The ${updateApp} could not check for updates.`;
  let view: DesktopUpdateView = { phase: 'unavailable', status: null };
  let status: DesktopServerStatus | null = null;
  let run: ConfirmedUpdate | null = null;
  let result: { address: string | null; value: DesktopUpdateResult } | null = null;
  let offerRequest = 0;
  let serverAnswers = false;
  let adopting = false;
  let installedVersion: string | null = null;
  let operation = new AbortController();

  // A failed write only risks a second adoption, which starts no second server install.
  function markHandled(at: string | null, attemptId: string): void {
    if (!at) return;
    try { store.markHandled(at, attemptId); }
    catch (error) { console.warn('Could not record the handled update', error); }
  }

  function show(next: DesktopUpdateView): void {
    view = next;
  }

  function progress(record: ConfirmedUpdate): void {
    if (record.failure) {
      show({ ...record.failure, status });
    } else {
      show({ phase: 'running', step: record.step, status, startedAt: record.savedAt, serverAnswers });
    }
  }

  function confirmed(step: ConfirmedUpdate['step'], server: ConfirmedUpdate['server'], retryStep: Retry = null): ConfirmedUpdate {
    return { version: 1, savedAt: Date.now(), address: address(), retryStep, step, macTarget: null, failure: null, server };
  }

  function clear(record: ConfirmedUpdate, completed = false): void {
    const attemptId = record.server?.receipt;
    if (attemptId) markHandled(record.address, attemptId);
    result = attemptId ? {
      address: record.address,
      value: { attemptId, completedAt: completed ? Date.now() : null },
    } : null;
    // An undeletable file must not prevent startup or trap the user on the cover.
    try { store.clear(record.address); }
    catch (error) { console.warn('Could not clear the saved update', error); }
  }

  function finish(record: ConfirmedUpdate, completed = false): void {
    clear(record, completed);
    run = null;
    show({ phase: 'done', status });
    changed();
  }

  function save(record: ConfirmedUpdate): void {
    try { store.save(record); }
    catch (error) { reporter()('save'); throw error; }
  }

  function fail(record: ConfirmedUpdate, detail: string, retryStep: Retry): void {
    record.retryStep = retryStep;
    record.failure = {
      phase: 'failed', detail, retry: retryStep !== null, mac: record.step === 'mac',
      restored: status?.attempt?.state === 'failed' && status.card?.experience?.failure?.previous_version_available === true,
    };
    if (record.step === 'server' && status && retryStep === null)
      record.failure.retryUntil = retryDeadline(status, undefined, Date.now());
    progress(record);
    saveFailure(record);
  }

  function saveFailure(record: ConfirmedUpdate): void {
    try { store.save(record); }
    catch (error) { console.warn('Could not save update failure', error); }
  }

  function restore(version: string): void {
    installedVersion = version;
    const record = store.load(address());
    if (!record) return;
    const age = Date.now() - record.savedAt;
    const expired = age < 0 || age >= CONFIRMATION_MAX_AGE_MS ||
      Date.parse(record.server?.expiresAt ?? record.server?.deadline ?? '') <= Date.now();
    const installed = !!record.macTarget && installedAtLeast(installedVersion, record.macTarget);
    if (expired || (installed && !record.awaitMachines)) {
      clear(record, installed && !expired);
      return;
    }
    // A saved failure is no proof that the home still accepts a retry.
    if (record.failure && record.retryStep === 'server') {
      record.failure.retry = false;
      record.retryStep = null;
    }
    run = record;
    serverAnswers = false;
    if (installed && record.awaitMachines && !record.failure) {
      record.step = 'machines';
      progress(record);
    } else if (record.macTarget && !record.failure) {
      reporter()('restart');
      if (wasRefused?.(record.macTarget)) {
        fail(record, `Version ${record.macTarget} did not start. You are back on version ${installedVersion}, and your work is still here.`, null);
        return;
      }
      fail(record, `The ${updateApp} restarted at ${installedVersion} instead of ${record.macTarget}.`, 'mac');
    } else progress(record);
  }

  /** The server's own limit, or five minutes for a step without one and for a retry after it. */
  function contactLimit(step: ConfirmedUpdate['step'], target: Target): number {
    const limit = step === 'server' && target.receipt ? Date.parse(target.deadline ?? '') : NaN;
    return limit > Date.now() ? limit : Date.now() + UPDATE_WAIT_MS;
  }

  async function reachableStatus(api: DesktopUpdateServer, step: ConfirmedUpdate['step'], target: Target, signal: AbortSignal, once: boolean): Promise<DesktopServerStatus> {
    const deadline = Date.parse(target.deadline ?? '');
    const timeout = contactLimit(step, target);
    for (;;) {
      signal.throwIfAborted();
      try {
        const current = await api.status(signal);
        signal.throwIfAborted();
        serverAnswers = true;
        return current;
      } catch (error) {
        if (!(error instanceof UpdateConnectionError) || once || Date.now() >= timeout) throw error;
        serverAnswers = false;
        if (view.phase === 'running' || view.phase === 'late')
          show({ ...view, phase: Date.now() >= deadline ? 'late' : view.phase, serverAnswers });
        await delay(signal);
      }
    }
  }

  function accept(record: ConfirmedUpdate, target: Target, receipt: UpdateAttemptView | null): UpdateAttemptView {
    if (!receipt || receipt.from_sha !== target.from || receipt.to_sha !== target.to ||
      (target.receipt ? receipt.attempt_id !== target.receipt : receipt.attempt_id === target.priorAttempt))
      throw new Error('The server reported a different update attempt.');
    // The server records the actual selection at the press. The offer can be older.
    const confirmation = receipt.confirmation;
    if (confirmation?.mac) {
      target.machines = selected(confirmation.machines);
      target.minimumBridge = confirmation.minimum_bridge_version ?? target.minimumBridge;
    }
    if (target.receipt !== receipt.attempt_id || target.deadline !== receipt.deadline_at) {
      if (record.retryStep === 'server') record.retryStep = null;
      target.receipt = receipt.attempt_id;
      target.deadline = receipt.deadline_at;
      save(record);
      markHandled(record.address, receipt.attempt_id);
    }
    return receipt;
  }

  // Only a press or an explicit retry sends a request. A missing reply and a
  // relaunch both recover the receipt from status, including its source build.
  async function requestAttempt(record: ConfirmedUpdate, target: Target, request: () => Promise<UpdateAttemptView>, signal: AbortSignal) {
    try {
      const receipt = await request();
      signal.throwIfAborted();
      accept(record, target, receipt);
    } catch (error) {
      if (!(error instanceof UpdateConnectionError)) throw error;
    }
  }

  async function watchFailure(record: ConfirmedUpdate, target: Target, api: DesktopUpdateServer,
    signal: AbortSignal, current: DesktopServerStatus | null): Promise<false> {
    const id = target.receipt ?? target.priorAttempt;
    while (!signal.aborted && run === record && record.failure) {
      const reply = current;
      const attempt = reply?.attempt;
      const same = reply?.app_sha === target.from && attempt?.state === 'failed' &&
        attempt.attempt_id === id && attempt.from_sha === target.from && attempt.to_sha === target.to &&
        (!reply.available || reply.available.app_sha === target.to);
      record.failure.retry = same && retryAllowed(reply);
      record.retryStep = record.failure.retry ? 'server' : null;
      if (same) {
        status = current;
        record.failure.restored = reply.card?.experience?.failure?.previous_version_available === true;
      }
      if (reply) {
        const previous = record.failure.retryUntil;
        record.failure.retryUntil = same ? retryDeadline(reply, previous, Date.now()) : 0;
        if (previous !== record.failure.retryUntil) saveFailure(record);
      }
      progress(record);
      const waiting = (record.failure.retryUntil ?? 0) > Date.now();
      await delay(signal, waiting ? RETRY_POLL_MS : RUN_POLL_MS);
      signal.throwIfAborted();
      current = await api.status(signal).catch(() => null);
    }
    return false;
  }

  async function followServer(record: ConfirmedUpdate, target: Target, api: DesktopUpdateServer,
    retry: Retry, pressed: boolean, signal: AbortSignal): Promise<boolean> {
    let stepTimeout = Date.now() + UPDATE_WAIT_MS;
    let triedOverlap = false;
    // Try again without a receipt: the home may never have received the request.
    let askAgain = pressed && !target.receipt;
    for (;;) {
      const current = await reachableStatus(api, record.step, target, signal, askAgain);
      signal.throwIfAborted();
      status = current;
      if (current.app_sha !== target.from && current.app_sha !== target.to) {
        finish(record);
        return false;
      }
      if (record.failure) {
        if (record.step === 'server' && record.retryStep === null)
          return watchFailure(record, target, api, signal, current);
        return false;
      }
      const missingReceipt = !target.receipt;
      const prior = current.attempt;
      // A confirmed retry can stop before its POST. Only the exact failed
      // attempt can consume that retry. A replacement receipt needs no POST.
      if (missingReceipt && record.retryStep === 'server' && prior?.state === 'failed' &&
        prior.attempt_id === target.priorAttempt && prior.from_sha === target.from && prior.to_sha === target.to) {
        const allowed = retryAllowed(current);
        if (retry !== 'server' || !allowed) {
          fail(record, prior.detail || 'The server update failed.', allowed ? 'server' : null);
          return watchFailure(record, target, api, signal, current);
        }
        retry = null;
        askAgain = false;
        await requestAttempt(record, target, () => api.retry(prior, signal), signal);
        continue;
      }
      if (missingReceipt && record.retryStep !== 'server' && current.app_sha === target.from && (prior?.attempt_id ?? null) === target.priorAttempt) {
        if (!askAgain) throw new Error('The update request did not reach Regular Staff.');
        if (current.available?.app_sha !== target.to) throw new Error('This update is no longer available. Check for updates again.');
        askAgain = false;
        await requestAttempt(record, target, () => api.install(current, signal), signal);
        continue;
      }
      askAgain = false;
      const receipt = accept(record, target, prior);
      if (missingReceipt && Date.parse(receipt.deadline_at ?? '') <= Date.now()) {
        finish(record);
        return false;
      }
      if (record.step === 'mac' && !record.awaitMachines && current.app_sha === target.to && receipt.state === 'done') return true;
      const progressed = attemptProgress(current, receipt, target.machines);
      if (progressed.at === 'failed') {
        fail(record, receipt.detail || 'The server update failed.', null);
        return watchFailure(record, target, api, signal, current);
      }
      const complete = progressed.at !== 'server';
      const step = complete ? 'machines' : 'server';
      if (record.step !== step) {
        stepTimeout = Date.now() + UPDATE_WAIT_MS;
        record.step = step;
        save(record);
      }
      progress(record);
      if (progressed.at === 'finished') return true;
      if (progressed.at === 'machines') {
        const confirmation = receipt.confirmation;
        const { rows } = progressed;
        const failed = rows.filter(row => row?.state === 'failed' || row?.state === 'unavailable');
        if (failed.length) {
          const canRetry = failed.every(row => row?.can_retry);
          if (retry === 'machines' && canRetry) {
            await Promise.all(failed.map(row => api.retryMachine(row!, signal)));
            retry = null;
            continue;
          }
          fail(record, failed.map(row => `${row!.name}: ${row!.detail || 'The machine update failed.'}`).join('\n'),
            canRetry ? 'machines' : null);
          return false;
        }
        // Only a local press with a matching, unexpired confirmation can restart early.
        if (!triedOverlap && !target.expiresAt && !record.macTarget && confirmation?.mac &&
          Date.parse(confirmation.expires_at) > Date.now() && rows.every(Boolean)) {
          triedOverlap = true;
          const restarting = await installMac(target.minimumBridge, version => {
            signal.throwIfAborted();
            if (address() !== record.address || Date.parse(confirmation.expires_at) <= Date.now())
              throw new Error(`The ${computer} update confirmation changed or expired.`);
            record.step = 'mac';
            record.macTarget = version;
            record.awaitMachines = true;
            target.expiresAt = confirmation.expires_at;
            save(record);
            progress(record);
          }, true);
          if (restarting) return false;
          signal.throwIfAborted();
        }
      }
      // A reachable server can keep reporting an offline machine indefinitely.
      const until = complete ? stepTimeout : Date.parse(target.deadline ?? '') || stepTimeout;
      if (Date.now() >= until) throw new Error(complete
        ? 'The selected machines have not finished the update.' : 'The server has not finished the update.');
      await delay(signal);
    }
  }

  async function begin(record: ConfirmedUpdate, action: 'confirm' | 'resume' | 'retry'): Promise<void> {
    const signal = operation.signal;
    const target = record.server;
    const retry = record.retryStep;
    try {
      if (action !== 'resume') {
        record.failure = null;
        if (retry === 'server' && target?.receipt) {
          target.priorAttempt = target.receipt;
          target.receipt = target.deadline = null;
        }
        if (retry !== 'server') record.retryStep = null;
        record.savedAt = Date.now();
        save(record);
      }
      progress(record);
      if (target && (record.awaitMachines || record.step !== 'mac' || action === 'resume')) {
        const api = server()!;
        if (action === 'confirm') {
          const offer = status!;
          await requestAttempt(record, target, () => api.install(offer, signal), signal);
        }
        if (!await followServer(record, target, api, retry, action === 'retry', signal)) return;
        signal.throwIfAborted();
      }
      if (record.failure) return;
      if (record.awaitMachines && record.macTarget && installedVersion && installedAtLeast(installedVersion, record.macTarget)) {
        finish(record, true);
        return;
      }
      if (record.step !== 'mac') {
        record.step = 'mac';
        save(record);
        progress(record);
      }
      const restarting = await installMac(target?.minimumBridge, version => {
        signal.throwIfAborted();
        record.macTarget = version;
        save(record);
      });
      if (signal.aborted || restarting) return;
      if (record.macTarget) throw new Error(`The ${computer} update to ${record.macTarget} is still unavailable.`);
      finish(record, true);
    } catch (error) {
      if (signal.aborted || record.failure) return;
      fail(record, error instanceof Error ? error.message : 'Regular Staff could not complete the update.',
        record.step === 'mac' ? 'mac' : record.retryStep === 'server' ? 'server' : 'status');
    }
  }

  async function adopt(current: DesktopServerStatus, protect: () => Promise<boolean>): Promise<Adoption> {
    const at = address();
    const attempt = current.attempt;
    const confirmation = attempt?.confirmation;
    if (!at || adopting || !attempt || confirmation?.mac !== true) return 'ignored';
    if (!(Date.parse(confirmation.expires_at) > Date.now())) return 'ignored';
    if (store.handled(at) === attempt.attempt_id) return 'ignored';
    if (attemptProgress(current, attempt, confirmation.machines).at !== 'finished') return 'ignored';
    if (run && (!run.failure || run.server?.receipt === attempt.attempt_id)) return 'ignored';
    adopting = true;
    try {
      // A press on another device must not bring up a password question here.
      // A failed check still adopts, so the run names the failure and offers its retry.
      if (needs || await checkMac().catch(() => true) === false) {
        markHandled(at, attempt.attempt_id);
        return 'ignored';
      }
      if (!await protect()) return 'unprotected';
      if (address() !== at || (run && !run.failure)) return 'ignored';
      if (run) clear(run);
      operation.abort();
      operation = new AbortController();
      status = current;
      serverAnswers = true;
      run = confirmed('server', {
        from: attempt.from_sha, to: attempt.to_sha, priorAttempt: null,
        receipt: attempt.attempt_id, deadline: attempt.deadline_at, expiresAt: confirmation.expires_at,
        machines: selected(confirmation.machines),
        ...(confirmation.minimum_bridge_version === null ? {} : { minimumBridge: confirmation.minimum_bridge_version }),
      });
      markHandled(at, attempt.attempt_id);
      try { save(run); }
      catch (error) { console.warn('Could not save the adopted update', error); }
      changed();
      void begin(run, 'resume');
      return 'adopted';
    } finally { adopting = false; }
  }

  async function macOffer(deadline: number, signal: AbortSignal): Promise<boolean> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(macCheckError);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // The updater's metadata request can outlive the GitHub lookup and ignores cancellation.
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(macCheckError));
        }, remaining);
      });
      return await Promise.race([checkMac(AbortSignal.any([signal, controller.signal])), limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  function stop(): void {
    operation.abort();
    operation = new AbortController();
    run = status = null;
    show({ phase: 'unavailable', status: null });
    changed();
  }

  return {
    restore,
    result: () => result?.address === address() ? result.value : null,
    resume: () => { if (run) void begin(run, 'resume'); },
    view: () => view,
    adopt,
    loadOffer: async (openedAt = Date.now()) => {
      if (run) return;
      const request = ++offerRequest;
      const signal = operation.signal;
      const api = server();
      const [serverCheck, macCheck] = await Promise.allSettled([api?.status(signal) ?? null, macOffer(openedAt + MAC_OFFER_MS, signal)]);
      if (signal.aborted || run || request !== offerRequest) return;
      status = serverCheck.status === 'fulfilled' ? serverCheck.value : null;
      const mac = macCheck.status === 'rejected' ? 'check_failed' : macCheck.value ? 'available' : 'current';
      const offered = !!status?.available && status.allowed_actions.includes('update');
      const serverRetry = !offered && status?.attempt?.state === 'failed' &&
        status.allowed_actions.includes('retry') && status.writes_admitted;
      const withServer = offered || serverRetry;
      const warning = [
        api && !withServer ? serverUpdateNotice(serverCheck) : null,
        mac === 'check_failed' ? macCheckError : mac === 'available' ? needs : null,
      ].filter(Boolean).join(' ');
      if (withServer || mac === 'available') show({ phase: 'offer', status, withServer, mac, warning: warning || null, serverRetry });
      else if (warning) show({ phase: 'check_issue', status, detail: warning, retry: mac === 'check_failed' });
      else show({ phase: 'unavailable', status: null });
    },
    confirm: () => {
      if (view.phase !== 'offer' || run) return;
      serverAnswers = true;
      const offer = view.withServer ? view.status : null;
      const failed = view.serverRetry ? offer?.attempt ?? null : null;
      if (failed) {
        run = confirmed('server', {
          from: failed.from_sha, to: failed.to_sha, priorAttempt: failed.attempt_id, receipt: null, deadline: null,
          machines: selected((offer!.machines ?? []).filter(machine => machine.attempt_id === failed.attempt_id &&
            machine.changed && machine.state !== 'unavailable')),
          minimumBridge: offer!.available?.app_sha === failed.to_sha
            ? offer!.available.compatibility?.desktop_shell.minimum_bridge_version : undefined,
        }, 'server');
      } else {
        run = confirmed(offer ? 'server' : 'mac', offer && {
          from: offer.app_sha, to: offer.available!.app_sha,
          priorAttempt: offer.attempt?.attempt_id ?? null, receipt: null, deadline: null,
          machines: selected((offer.available_machines ?? []).filter(machine => machine.changed && machine.state !== 'unavailable')),
          minimumBridge: offer.available?.compatibility?.desktop_shell.minimum_bridge_version,
        });
      }
      changed();
      void begin(run, failed ? 'retry' : 'confirm');
    },
    async retry() {
      if (view.phase === 'check_issue' && view.retry) return this.loadOffer();
      if (view.phase === 'failed' && view.retry && run) {
        operation.abort();
        operation = new AbortController();
        void begin(run, 'retry');
      }
    },
    dismiss: () => {
      if (view.phase === 'running' || view.phase === 'late') return false;
      if (run) clear(run);
      stop();
      return true;
    },
    current: () => run !== null,
    stop,
  };
}
