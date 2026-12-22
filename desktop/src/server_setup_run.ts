// The one server setup that the app runs, and what the setup page shows of it.
// setUpServer does the work. The password passes through here to it, and is never kept.
import type { ServerSetupStart, ServerSetupView } from './bridge';
import { SERVER_SETUP_SENTENCES, type ServerSetupResult } from './server_setup_results';
import { setUpServer, type ServerSetupEvent, type ServerSetupRequest } from './server_setup';

export interface ServerSetupHost {
  /** Everything that the person does not type. */
  request(): Promise<Omit<ServerSetupRequest, 'host' | 'password' | 'acceptedKey'>>;
  /** Open a page of Tailscale in the browser. */
  openPage(address: string): void;
  /** Open the ready home in the app. Why it did not open, or null. */
  openHome(origin: string, signal: AbortSignal): Promise<string | null>;
  /** Each change of the view. Whether the setup page was there to show it. */
  changed(view: ServerSetupView): boolean;
}

const idle = (): ServerSetupView =>
  ({ phase: 'idle', address: '', step: null, page: null, joinsTailscale: false, result: null, unseen: false });

export class ServerSetupRun {
  private state: ServerSetupView = idle();
  private running: Promise<ServerSetupView> | null = null;
  private abort = new AbortController();
  private pageAddress = '';

  constructor(private readonly host: ServerSetupHost) {}

  view(): ServerSetupView {
    return { ...this.state };
  }

  get busy(): boolean {
    return this.running !== null;
  }

  /** Start a setup, or join the one that runs. Resolves with its end. */
  start(asked: ServerSetupStart): Promise<ServerSetupView> {
    this.running ??= this.run(asked).finally(() => { this.running = null; });
    return this.running;
  }

  /** Stop the setup. After its end, put the result away. */
  cancel(): void {
    if (this.state.phase === 'ended') this.state = idle();
    if (this.state.phase !== 'running') return;
    this.set({ phase: 'canceling', page: null });
    this.abort.abort();
  }

  /** Open the page that the server waits for once more. */
  openPage(): void {
    if (this.state.page) this.host.openPage(this.pageAddress);
  }

  private set(change: Partial<ServerSetupView>): boolean {
    this.state = { ...this.state, ...change };
    return this.host.changed(this.view());
  }

  private async run({ address, password, acceptedKey }: ServerSetupStart): Promise<ServerSetupView> {
    const given = await this.host.request();
    this.abort = new AbortController();
    this.state = { ...idle(), phase: 'running', address };
    this.set({});
    const result = await setUpServer(
      { ...given, host: address, password: password || undefined, acceptedKey },
      (event) => this.show(event),
      this.abort.signal,
    );
    const shown = await this.shown(result);
    // A window that was closed at the end shows the result when it opens again.
    if (!this.set({ phase: 'ended', page: null, result: shown })) this.state.unseen = shown.name !== 'done';
    return this.view();
  }

  private async shown(result: ServerSetupResult): Promise<ServerSetupResult> {
    if (result.name === 'canceled')
      return { ...result, sentence: `${result.sentence} Anything already installed stays on your server, and a new try continues from there.` };
    if (result.name !== 'done') return result;
    const problem = await this.host.openHome(result.origin!, this.abort.signal).catch(String);
    // A new try finds the ready home, changes nothing and opens it.
    return problem === null ? result
      : { name: 'not-visible-yet', sentence: SERVER_SETUP_SENTENCES['not-visible-yet'], detail: problem };
  }

  private show(event: ServerSetupEvent): void {
    if (this.state.phase !== 'running') return;
    // The server's other lines stay out of the screen. A result carries the ones that explain it.
    if (event.kind === 'step') this.set({ step: event.step, page: null });
    if (event.kind === 'open') {
      this.pageAddress = event.address;
      this.set({ page: event.purpose, joinsTailscale: true });
      this.host.openPage(event.address);
    }
  }
}
