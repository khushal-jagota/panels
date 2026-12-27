import { ConversationWireError, queuedBackendUpdate, readBackends, type BackendSnapshot } from "../conversation/wire";
import type { DriverPresentation } from "../drivers/contracts";
import { errorMessage } from "../ui";
import { agentRow, type AgentRow } from "./agentRow";

const POLL_MS = 5_000;
const NEWS_MS = 3_000;

export type WatchedAgent = AgentRow & { driver: DriverPresentation; card: BackendSnapshot; key: string; label: string };

/** The agents of one machine, and those that the person started to install or sign in to. */
export class AgentWatch {
  readonly machineId: string | null;
  cards = $state.raw<BackendSnapshot[] | null>(null);
  problem = $state<string | null>(null);
  /** The person pressed Sign in on these. */
  started = $state.raw<readonly string[]>([]);
  /** These became ready after the person started them here. */
  madeReady = $state.raw<readonly string[]>([]);
  /** An agent that became ready a moment ago. */
  news = $state<string | null>(null);
  /** The setup is open. After it, only an install that runs is worth a question. */
  inSetup = false;
  private reads = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** Null: the machine of the home. */
  constructor(machineId: string | null) { this.machineId = machineId; }

  agents(drivers: readonly DriverPresentation[]): WatchedAgent[] {
    return drivers.flatMap(driver => {
      const card = this.cards?.find(item => item.backend_key === driver.driver_kind);
      return card ? [{ ...agentRow(card, driver), driver, card, key: driver.driver_kind, label: card.machine_agent_name ?? driver.label }] : [];
    });
  }

  /** `ask` makes the machine look again. Without it, the home answers with what it knows. */
  async read(ask: boolean): Promise<void> {
    const mine = ++this.reads;
    try {
      const found = await readBackends(ask, this.machineId ?? undefined);
      if (mine !== this.reads) return;
      // Only a read that asks says why an install failed.
      const failures = new Map(this.cards?.map(card => [card.backend_key, card.install_failure]));
      this.cards = found.map(card => card.installed || card.install_failure !== undefined ? card : { ...card, install_failure: failures.get(card.backend_key) });
      for (const card of found) if (this.started.includes(card.backend_key) && card.readiness.selectable) this.arrived(card.backend_key);
      this.problem = null;
    } catch (cause) {
      if (mine === this.reads) this.problem = errorMessage(cause);
    }
    this.follow();
  }
  start(key: string): void {
    if (!this.started.includes(key)) this.started = [...this.started, key];
    this.follow();
  }
  leave(key: string): void { this.started = this.started.filter(item => item !== key); }
  private arrived(key: string): void {
    this.leave(key);
    this.madeReady = [...this.madeReady, key];
    this.news = key;
    setTimeout(() => { if (this.news === key) this.news = null; }, NEWS_MS);
  }
  stop(): void { clearTimeout(this.timer); this.reads += 1; }

  // Only a read that asks says that an install runs, and it asks for every agent. So a running
  // install is asked for alone, and its end asks for all of them once.
  private follow(): void {
    clearTimeout(this.timer);
    const installs = (this.cards ?? []).filter(card => card.pending_update?.outcome === "queued");
    if (installs.length === 0 && !(this.inSetup && this.started.length > 0)) return;
    this.timer = setTimeout(async () => {
      const mine = this.reads;
      const ended = await Promise.all(installs.map(card => queuedBackendUpdate(card.backend_key, this.machineId ?? undefined, card.pending_update!.update_id!)
        // 409: the machine restarted and does not know this install any more.
        .then(answer => answer.outcome !== "queued", cause => cause instanceof ConversationWireError && cause.status === 409)));
      if (mine !== this.reads) return;
      // The sign-in sheet makes the machine look, and the home then knows it.
      if (installs.length === 0) await this.read(false);
      else if (ended.includes(true)) await this.read(true);
      else this.follow();
    }, POLL_MS);
  }
}

/** The agents of the home. It outlives the setup, so an install that fails still shows in the app. */
export const homeAgents = new AgentWatch(null);
