import { existsSync, readFileSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { PlannerError } from '../../core/contracts.ts';
import { RENEW_BEFORE_END_MS } from '../../drivers/core/own_program.ts';
import type { HomeProgramToken, OwnProgramSignIn } from '../../drivers/core/own_program.ts';
import { SignInEngine } from '../../drivers/sign_in/engine.ts';
import type { OpenAiRequests } from '../chatgpt/requests.ts';
import { SIGN_IN_NEEDED_CODE, not_renewed_here } from '../contracts.ts';
import type { OfferedModel } from '../../shared/cloud.ts';
import type {
  AgentSignInMaterial,
  HomeSignInFacts,
  HomeSignInView,
  PageSignIn,
} from '../contracts.ts';
import type { AgentDriverManifest, ProgramHost } from './contracts.ts';
import { make_private, program_environment, program_in, program_path } from './program.ts';

/** In the folder of the agent, beside the files of its program. It holds no secret. */
const STATE_FILE = 'panels-state.json';
/** Many machines can ask again each few seconds while OpenAI does not answer. */
const TRY_AGAIN_MS = 30_000;
/** No program says why it did not renew. After this time a person must sign in again. */
const GIVE_UP_MS = 15 * 60_000;
const FINISH_MS = 60_000;

interface Saved {
  readonly ended: boolean;
  readonly account_label: string | null;
  /** Absent in a sign-in that an older version saved. */
  readonly signed_in_at_ms?: number;
}
interface Attempt {
  readonly engine: SignInEngine;
  readonly page: URL;
  readonly done: Promise<HomeSignInView>;
}
const refused = (message: string): PlannerError => new PlannerError('validation', message);

/** The sign-in that the agent's own program keeps at the home. The driver gives the commands. */
export class OwnProgramAtHome implements PageSignIn {
  private readonly agent: { readonly label: string; readonly manifest: AgentDriverManifest };
  private readonly recipe: OwnProgramSignIn;
  private readonly host: ProgramHost;
  private readonly now_ms: () => number;
  private readonly openai: OpenAiRequests;
  private readonly may_renew: () => boolean;
  private readonly folder: string;
  private attempt: Attempt | null = null;
  /** One start or sign-out at a time, so that each one ends the attempt before it. */
  private changing: Promise<unknown> = Promise.resolve();
  private token: HomeProgramToken | null = null;
  private asking: Promise<HomeProgramToken> | null = null;
  private failing: { readonly since_ms: number; readonly again_at_ms: number } | null = null;
  /** One program at a time works in the folder, because each renewal uses up the last one. */
  private turn: Promise<unknown> = Promise.resolve();
  private version: { readonly path: string; readonly problem: string | null } | null = null;
  private checking: Promise<string | null> | null = null;
  constructor(
    backend_key: string,
    agent: { readonly label: string; readonly manifest: AgentDriverManifest },
    recipe: OwnProgramSignIn,
    host: ProgramHost,
    now_ms: () => number,
    openai: OpenAiRequests,
    may_renew: () => boolean,
  ) {
    this.may_renew = may_renew;
    this.agent = agent;
    this.recipe = recipe;
    this.host = host;
    this.now_ms = now_ms;
    this.openai = openai;
    this.folder = join(host.folder, backend_key);
  }
  view(): HomeSignInView {
    const saved = this.read();
    return {
      state: saved === null ? 'none' : saved.ended ? 'ended' : 'signed_in',
      account_label: saved?.account_label ?? null,
    };
  }
  signed_in_at_ms(): number {
    return this.read()?.signed_in_at_ms ?? 0;
  }
  facts(): HomeSignInFacts {
    const path = program_path(this.agent.manifest, this.host);
    if (this.version?.path !== path || this.version?.problem !== null)
      void this.check_program().catch(() => {});
    const { company } = this.recipe;
    const problem = this.missing() ?? this.version?.problem ?? null;
    return { kind: 'address', company, page: null, pays: 'plan', ends_at: null, problem };
  }
  /** Gives the address that the person opens. The old sign-in stays until the new one is complete. */
  start(): Promise<string> {
    return this.after_changes(() => this.open_attempt());
  }
  private async open_attempt(): Promise<string> {
    // First, so that an approved older sign-in saves nothing during the check below.
    await this.end_attempt();
    // An earlier check can have seen the version before an update.
    await this.checking;
    const problem = await this.check_program();
    if (problem !== null) throw refused(problem);
    const folder = `${this.folder}.next`;
    await rm(folder, { recursive: true, force: true });
    await make_private(folder);
    const { label, manifest } = this.agent;
    const environment = program_environment(manifest, this.host, folder);
    const engine = new SignInEngine({
      label,
      manifest: { home: manifest.home, sign_in: this.recipe.sign_in },
      environment,
      sign_in_environment: () => Object.entries(environment),
      home: null,
      executable: () => program_path(manifest, this.host)!,
      child_processes: this.host.child_processes,
      read_login: async () => ({ status: 'unknown', account_label: null }),
    });
    let address: string | null;
    try {
      address = (await engine.start()).verification_url;
    } catch {
      address = null;
    }
    if (address === null || !URL.canParse(address)) {
      await engine.shutdown();
      throw refused(
        `${label} did not open a sign-in. Finish or stop any other ChatGPT sign-in on the home, and try again.`,
      );
    }
    const done = this.complete(engine, folder);
    void done.catch(() => {});
    this.attempt = { engine, page: new URL(address), done };
    return address;
  }
  /** Opens the address where the browser of the person ended, because the program waits there. */
  async finish(return_address: string): Promise<HomeSignInView> {
    const { attempt } = this;
    if (attempt === null) throw refused('No sign-in is open. Start it again.');
    if (!URL.canParse(return_address))
      throw refused('Paste the whole address where the browser ended.');
    const given = new URL(return_address);
    const asked = attempt.page.searchParams;
    if (given.searchParams.get('state') !== asked.get('state'))
      throw refused('This address is from another sign-in. Use the newest link.');
    const back = new URL(asked.get('redirect_uri')!);
    if (given.origin !== back.origin || given.pathname !== back.pathname)
      throw refused('Paste the whole address where the browser ended.');
    // The browser on the home can have been first. Then the program is gone.
    await fetch(given, { redirect: 'manual', signal: AbortSignal.timeout(FINISH_MS) })
      .then((response) => response.body?.cancel())
      .catch(() => {});
    const late = sleep(FINISH_MS, undefined, { ref: false }).then(() => {
      throw refused(`${this.agent.label} did not finish the sign-in. Start it again.`);
    });
    return Promise.race([attempt.done, late]);
  }
  sign_out(): Promise<void> {
    return this.after_changes(async () => {
      await this.end_attempt();
      await rm(`${this.folder}.next`, { recursive: true, force: true });
      await this.alone(() => this.remove());
    });
  }
  async material(): Promise<AgentSignInMaterial> {
    const { secret, ends_at_ms } = await this.current();
    const ends_in_ms = ends_at_ms - this.now_ms();
    return { secret, ends_in_ms, renew_in_ms: Math.max(0, ends_in_ms - RENEW_BEFORE_END_MS) };
  }
  async models(): Promise<readonly OfferedModel[]> {
    const { secret } = await this.current();
    return (await this.openai.models(secret)).map((model) => this.recipe.offered(model));
  }
  async close(): Promise<void> {
    // Not `end_attempt`: a stop is no sign-out, so an approved sign-in can still be saved.
    void this.attempt?.engine.shutdown();
    await this.asking?.catch(() => {});
  }

  private async current(): Promise<HomeProgramToken> {
    if (this.read() === null) throw this.needed();
    const left = (this.token?.ends_at_ms ?? 0) - this.now_ms();
    if (left > RENEW_BEFORE_END_MS) return this.token!;
    if (!this.may_renew()) {
      if (left > 0) return this.token!;
      throw not_renewed_here();
    }
    if (this.failing === null || this.now_ms() >= this.failing.again_at_ms)
      try {
        return await (this.asking ??= this.alone(() => this.ask()).finally(
          () => (this.asking = null),
        ));
      } catch (error) {
        if (error instanceof PlannerError) throw error;
        const now = this.now_ms();
        const since_ms = this.failing?.since_ms ?? now;
        this.failing = { since_ms, again_at_ms: now + TRY_AGAIN_MS };
        console.warn('an agent at the home did not renew its sign-in');
      }
    if (this.token !== null && this.now_ms() < this.token.ends_at_ms) return this.token;
    const saved = this.read();
    if (saved === null || saved.ended) throw this.needed();
    if (this.now_ms() - this.failing.since_ms >= GIVE_UP_MS && (await this.openai.answers())) {
      // A new sign-in or a sign-out while OpenAI answers takes `failing` away.
      await this.alone(async () => {
        if (this.failing !== null) await this.save({ ...saved, ended: true });
      });
      if (this.view().state !== 'signed_in') throw this.needed();
    }
    throw new PlannerError('retry_later', `${this.agent.label} cannot renew its sign-in now.`);
  }
  private async ask(): Promise<HomeProgramToken> {
    const saved = this.read();
    if (saved === null) throw this.needed();
    const token = await this.recipe.token(this.program(this.folder));
    const left = token.ends_at_ms - this.now_ms();
    if (left <= 0) throw new Error('The program gave an ended token.');
    if (left <= RENEW_BEFORE_END_MS && token.secret === this.token?.secret)
      throw new Error('The program did not renew its token.');
    this.token = token;
    this.failing = null;
    if (saved.ended) await this.save({ ...saved, ended: false, signed_in_at_ms: this.now_ms() });
    return token;
  }
  /** Takes the new sign-in when the program ended well, and only then removes the old one. */
  private async complete(engine: SignInEngine, folder: string): Promise<HomeSignInView> {
    let session;
    do {
      await sleep(250);
      session = engine.read();
    } while (session?.state === 'pending');
    try {
      this.check_newest(engine);
      if (session?.state !== 'confirmed')
        throw refused('ChatGPT did not finish the sign-in. Start it again.');
      return await this.alone(async () => {
        await make_private(folder);
        const token = await this.recipe.token(this.program(folder)).catch(() => null);
        this.check_newest(engine);
        if (token === null)
          throw refused(`${this.agent.label} did not keep the sign-in. Start it again.`);
        await this.remove();
        await rename(folder, this.folder);
        this.token = token;
        await this.save({
          ended: false,
          account_label: token.account_label,
          signed_in_at_ms: this.now_ms(),
        });
        return this.view();
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
      // Not earlier: the next start waits for this one, because both work in the same folder.
      if (this.attempt?.engine === engine) this.attempt = null;
    }
  }
  /** A person can sign out or start again while the program works. */
  private check_newest(engine: SignInEngine): void {
    if (this.attempt?.engine !== engine)
      throw refused('A newer sign-in or a sign-out came later, so this sign-in does not count.');
  }
  private async end_attempt(): Promise<void> {
    const { attempt } = this;
    this.attempt = null;
    await attempt?.engine.shutdown();
    await attempt?.done.catch(() => {});
  }
  private async remove(): Promise<void> {
    if (this.read() !== null)
      await this.recipe
        .sign_out(this.program(this.folder))
        .catch(() => console.warn('an agent at the home did not confirm its sign-out'));
    this.token = null;
    this.failing = null;
    await rm(this.folder, { recursive: true, force: true });
  }
  private after_changes<T>(work: () => Promise<T>): Promise<T> {
    const done = this.changing.then(work);
    this.changing = done.catch(() => {});
    return done;
  }
  private alone<T>(work: () => Promise<T>): Promise<T> {
    const done = this.turn.then(work);
    this.turn = done.catch(() => {});
    return done;
  }
  private program(folder: string) {
    return program_in(folder, this.agent.manifest, this.host);
  }
  private missing(): string | null {
    const { label } = this.agent;
    return program_path(this.agent.manifest, this.host) === null
      ? `${label} is not installed on the home. Install it there, and then sign in.`
      : null;
  }
  /** Null: the program can sign in. */
  private check_program(): Promise<string | null> {
    return (this.checking ??= this.read_version().finally(() => (this.checking = null)));
  }
  private async read_version(): Promise<string | null> {
    const path = program_path(this.agent.manifest, this.host);
    if (path === null) return this.missing();
    const folder = `${this.folder}.version`;
    await make_private(folder);
    const output = await this.program(folder)
      .run('--version')
      .catch(() => '')
      .finally(() => rm(folder, { recursive: true, force: true }));
    const version = /\d+\.\d+\.\d+/.exec(output)?.[0];
    const { label } = this.agent;
    const { minimum_version } = this.recipe;
    this.version = {
      path,
      problem:
        version === undefined
          ? `The home could not read the version of ${label}.`
          : is_older(version, minimum_version)
            ? `The home has ${label} ${version}. Update it there to ${minimum_version} or newer, and then sign in.`
            : null,
    };
    return this.version.problem;
  }
  private needed(): PlannerError {
    return new PlannerError(
      SIGN_IN_NEEDED_CODE,
      `Sign in with ChatGPT for ${this.agent.label} again at the home.`,
    );
  }
  private read(): Saved | null {
    const path = join(this.folder, STATE_FILE);
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Saved) : null;
  }
  private async save(saved: Saved): Promise<void> {
    const path = join(this.folder, STATE_FILE);
    await writeFile(`${path}.new`, JSON.stringify(saved), { mode: 0o600 });
    await rename(`${path}.new`, path);
  }
}
function is_older(version: string, minimum: string): boolean {
  const [has, needs] = [version, minimum].map((text) => text.split('.').map(Number));
  const part = [0, 1, 2].find((index) => has![index] !== needs![index]);
  return part !== undefined && has![part]! < needs![part]!;
}
