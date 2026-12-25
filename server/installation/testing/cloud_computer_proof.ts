/**
 * A home and a computer that cannot reach it, on a throwaway hosted runner. The computer is a
 * container of an empty Ubuntu 26.04 with systemd, on a network without a way out. The home listens
 * only on the loopback of the runner and opens the link. Real: the package, its installer, the
 * link program, systemd and the home's executor and conversations. Scripted: the agent.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import WebSocket, { createWebSocketStream } from "ws";
import {
  MessageFile,
  MessageText,
  text_message_content,
} from "../../conversation/message_content.ts";
import type { LinuxExecutorPublication } from "../../environments/linux_executor/contracts.ts";
import {
  FileUpdateAttemptStore,
  atomic_write_json,
} from "../../environments/updates/attempts.ts";
import { attempt_to_dict } from "../../environments/updates/codec.ts";
import type { PublishedUpdate } from "../../environments/updates/contracts.ts";
import { MachineUpdateService } from "../../environments/updates/machine/service.ts";
import type { start_native_server as StartNativeServer } from "../../executor/machine/testing/native_server.ts";
import { ORIGINAL_MAC_MACHINE_ID } from "../../execution_identity.ts";
import { ChildProcesses } from "../../lifecycle/owned_processes.ts";
import {
  accept_machine_link,
  type AcceptedMachineLink,
} from "../../machine_link/home.ts";
import { register_machine } from "../../machines/executor_credentials.ts";

assert.equal(
  process.env.GITHUB_ACTIONS,
  "true",
  "This proof needs a throwaway hosted runner",
);
const root = process.env.CLOUD_COMPUTER_ROOT!;
const source = process.env.GITHUB_WORKSPACE!;
const evidence = join(root, "evidence");
const LINK_PORT = 7070;
const BOX = "cloud-computer";
const HOME = "/home/box";
const SOCKET = `${HOME}/link/home.sock`;
const FILE_BYTES = 100 * 1024 * 1024;
await mkdir(evidence, { recursive: true });

const execute = promisify(execFile);
const docker = async (...args: string[]) =>
  (
    await execute("docker", args, { maxBuffer: 64 * 1024 * 1024 })
  ).stdout.trim();
/** Runs a shell script in the container. Private input goes through stdin, never through argv. */
async function in_box(
  script: string,
  user: "root" | "box" = "box",
  input = "",
): Promise<string> {
  const session = [
    `HOME=${HOME}`,
    "XDG_RUNTIME_DIR=/run/user/1000",
    "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus",
    "PATH=/usr/local/bin:/usr/bin:/bin",
  ].flatMap((value) => ["--env", value]);
  const child = spawn(
    "docker",
    [
      "exec",
      "--interactive",
      "--user",
      user,
      ...(user === "box" ? session : []),
      BOX,
    ].concat(["bash", "-euo", "pipefail", "-c", script]),
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let output = "",
    errors = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (errors += chunk));
  child.stdin.end(input);
  const limit = setTimeout(() => child.kill(), 180_000);
  const code = await new Promise((resolve) => child.once("close", resolve));
  clearTimeout(limit);
  assert.equal(code, 0, `In the box: ${script}\n${output}\n${errors}`);
  return output.trim();
}
async function until<T>(
  what: string,
  read: () => T | Promise<T>,
  seconds = 60,
): Promise<NonNullable<T>> {
  const limit = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > limit)
      throw new Error(`After ${seconds} s this is not true: ${what}`);
    await pause(200);
  }
}
const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const receipt = async (name: string) =>
  JSON.parse(
    await readFile(join(root, name, "linux-executor-publication.json"), "utf8"),
  ) as LinuxExecutorPublication;

const results: Record<string, unknown> = {};
let failure: unknown;
async function step(
  name: string,
  action: () => Promise<Record<string, unknown> | void>,
) {
  const started = performance.now();
  try {
    const found = await action();
    results[name] = {
      passed: true,
      seconds: (performance.now() - started) / 1000,
      ...found,
    };
    console.log("PASSED", name, JSON.stringify(results[name]));
  } catch (error) {
    results[name] = { passed: false, error: String(error) };
    throw error;
  }
}
/** A failure here does not hide what the later steps find. */
async function separate_step(name: string, action: Parameters<typeof step>[1]) {
  try {
    if (await Promise.race([current!.link.closed, pause(0, null)]))
      await open_link();
    await step(name, action);
  } catch (error) {
    failure ??= error;
    console.error("FAILED", name, error);
  }
}

const first = await receipt("first"),
  second = await receipt("second");
assert.notEqual(first.build_id, second.build_id);
const data = join(root, "home");
await mkdir(data, { mode: 0o700 });
for (const name of Object.keys(process.env))
  if (name.startsWith("PLAN_")) delete process.env[name];
Object.assign(process.env, {
  PLAN_DB_PATH: join(data, "planner.db"),
  PLAN_CONFIG_PATH: join(data, "config.yaml"),
  PLAN_PORT: "0",
  PLAN_TEST_MODE: "1",
  PLAN_APP_SHA: first.application_revision,
  PLAN_DISPATCH_ENABLED: "false",
  PLAN_LOGS_DIR: join(data, "logs"),
  PLAN_BACKUP_DIR: join(data, "backups"),
  PLAN_DISPATCHER_LOCK_PATH: join(data, "dispatcher.lock"),
  PLAN_SERVER_CONTROL_SOCKET: join(data, "control.sock"),
});
await writeFile(join(data, "config.yaml"), "{}\n");
const { start_native_server, NATIVE_CODEX_MODEL } =
  await import("../../executor/machine/testing/native_server.ts");

let http_server!: Server;
let home!: Awaited<ReturnType<typeof StartNativeServer>>;
async function start_home(credential?: string) {
  home = await start_native_server(credential, {
    test_areas: [
      {
        prefix: "/proof",
        routes: async (app) => {
          http_server = app.server;
        },
      },
    ],
  });
}
await start_home();
const own = home.context.database.write((tx) =>
  register_machine(tx, "Cloud computer", "linux"),
);
const other = home.context.database.write((tx) =>
  register_machine(tx, "Another one", "linux"),
);

/** The part of the home that opens the link. `open` closes the current link only when asked. */
let address = "";
let current: { socket: WebSocket; link: AcceptedMachineLink } | undefined;
async function open_link() {
  const socket = new WebSocket(`ws://${address}:${LINK_PORT}`, {
    perMessageDeflate: false,
  });
  const stream = createWebSocketStream(socket);
  stream.on("error", () => {});
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  current = {
    socket,
    link: accept_machine_link(http_server, stream, own.machine_id),
  };
  return current;
}
const presence = () => home.registry.get(own.machine_id)?.presence;
const machine_returns = (since: number) =>
  until("the machine is back", () => {
    const seen = presence();
    return (
      seen?.is_present() && (seen.record()?.last_contact_at_ms ?? 0) > since
    );
  });
const machine_process = () =>
  in_box(
    "systemctl --user show panels-executor-typescript.service --property=MainPID --value",
  );

const events = (conversation_id: string) =>
  home.context.record.store.read_events_after(conversation_id, 0);
const said = (list: ReturnType<typeof events>) =>
  list.flatMap(({ payload }) =>
    payload.kind === "agent_message"
      ? payload.content.flatMap((piece) =>
          piece instanceof MessageText ? [piece.text] : [],
        )
      : [],
  );
const ended = (conversation_id: string) =>
  events(conversation_id).filter(
    (event) => event.payload.kind === "turn_ended",
  );
async function finished_turn(conversation_id: string, text: string, count = 1) {
  await until(
    `turn ${count} of ${conversation_id} ended`,
    () => ended(conversation_id).length >= count,
  );
  const list = events(conversation_id);
  assert.ok(
    said(list).includes(text),
    `The answer is not "${text}": ${JSON.stringify(said(list))}`,
  );
  for (const { payload } of ended(conversation_id))
    assert.equal(payload.kind === "turn_ended" && payload.ending, "completed");
}
const ticket_turn = (scenario: string) =>
  home.create_turn(
    "codex",
    text_message_content(`[CASE:${scenario}]`),
    own.machine_id,
  );

try {
  await step("box", async () => {
    const image = spawn("docker", ["build", "--tag", "ubuntu-server", "-"], {
      stdio: ["pipe", "inherit", "inherit"],
    });
    image.stdin.end(`FROM ubuntu:26.04
RUN apt-get update && apt-get install --yes --no-install-recommends \\
  systemd systemd-sysv dbus dbus-user-session libpam-systemd ca-certificates curl git procps \\
  python3 libstdc++6 && rm -rf /var/lib/apt/lists/*
RUN userdel --remove ubuntu 2>/dev/null; useradd --create-home --uid 1000 --shell /bin/bash box
CMD ["/sbin/init"]
`);
    assert.equal(
      await new Promise((resolve) => image.once("close", resolve)),
      0,
    );
    await docker("network", "create", "--internal", "cloud");
    await docker(
      ...[
        "run",
        "--detach",
        "--name",
        BOX,
        "--privileged",
        "--cgroupns=private",
      ],
      ...["--tmpfs", "/run", "--network", "cloud", "ubuntu-server"],
    );
    address = await docker(
      "inspect",
      "--format",
      "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
      BOX,
    );
    await docker("cp", process.execPath, `${BOX}:/usr/local/bin/node`);
    for (const [from, to] of [
      [join(root, "first/panels-linux-executor.tar.gz"), "package.tar.gz"],
      [join(root, "first/linux-executor-publication.json"), "receipt.json"],
      [join(source, "scripts/panels_install.py"), "panels_install.py"],
      [
        join(source, "server/drivers/codex/testing/scripted_app_server.ts"),
        "agent.ts",
      ],
    ] as const)
      await docker("cp", from, `${BOX}:/srv/${to}`);
    await in_box(
      // A degraded system is ready too, but the command then ends with an error.
      `until [[ $(systemctl is-system-running) =~ ^(running|degraded)$ ]]; do sleep 1; done
       chmod 755 /usr/local/bin/node; chmod -R a+rX /srv
       loginctl enable-linger box
       until test -S /run/user/1000/bus; do sleep 1; done`,
      "root",
    );
    const agent = `#!/usr/local/bin/node
Object.assign(process.env, ${JSON.stringify({
      UNIT17_TRACE: `${HOME}/agent.jsonl`,
      UNIT17_CORE_PROOF: "1",
      UNIT17_CATALOG_MODEL: NATIVE_CODEX_MODEL,
    })});
await import('file:///srv/agent.ts');
`;
    await in_box(
      `mkdir -p ~/.local/bin ~/.codex ~/link-program
       cat > ~/.local/bin/codex && chmod 755 ~/.local/bin/codex
       tar -xzf /srv/package.tar.gz -C ~/link-program`,
      "box",
      agent,
    );
    return {
      system: await in_box(
        ". /etc/os-release; echo $PRETTY_NAME; ldd --version | head -1",
      ),
    };
  });

  await step("no other way to the home", async () => {
    const gateway = await docker(
      "inspect",
      "--format",
      "{{range .IPAM.Config}}{{.Gateway}}{{end}}",
      "cloud",
    ).catch(() => "");
    const port = new URL(home.address).port;
    const hosts = [
      "1.1.1.1",
      address.replace(/\d+$/, "1"),
      ...(gateway ? [gateway] : []),
    ];
    for (const host of hosts)
      await in_box(`! curl --silent --max-time 3 http://${host}:${port}/`);
    return { tried: hosts };
  });

  await step("join over the link", async () => {
    await in_box(
      `mkdir -p ~/.config/systemd/user
       cat > ~/.config/systemd/user/machine-link.service
       systemctl --user daemon-reload
       systemctl --user enable --now machine-link.service`,
      "box",
      `[Unit]
Description=Link to the home
[Service]
ExecStart=/usr/local/bin/node ${HOME}/link-program/server/executor/mac/entrypoint.ts executor link --listen ${address}:${LINK_PORT} --socket ${SOCKET}
Restart=always
[Install]
WantedBy=default.target
`,
    );
    await until("the link opens", () => open_link().catch(() => null), 30);
    const output = await in_box(
      `python3 /srv/panels_install.py join --home ${SOCKET} --machine-id ${own.machine_id} \\
        --archive /srv/package.tar.gz --receipt /srv/receipt.json \\
        --revision ${first.application_revision} 2>&1`,
      "box",
      own.credential + "\n",
    );
    assert.match(output, /Machine joined/);
    await until("the machine is present", () => presence()?.is_present());
  });

  await step("a Ticket runs", async () => {
    const turn = await ticket_turn("plain");
    await finished_turn(turn.conversation_id, "plain ☃ output");
  });

  await step("the credential of another machine is refused", async () => {
    const ask = async (
      id: string,
      credential: string,
      path = "/api/executor/update",
    ) => {
      const answer = await in_box(
        `curl --silent --unix-socket ${SOCKET} --header @- --write-out '\\n%{http_code}' http://home${path}`,
        "box",
        `x-panels-executor-id: ${id}\nx-panels-executor-credential: ${credential}\nx-panels-executor-platform: linux\n`,
      );
      const [status] = answer.split("\n").slice(-1);
      return { status, body: answer.slice(0, -4) };
    };
    // Without this first answer, a refusal of everything would also pass.
    const accepted = await ask(own.machine_id, own.credential);
    assert.equal(accepted.status, "200", accepted.body);
    const whole = await ask(other.machine_id, other.credential);
    assert.equal(whole.status, "403");
    assert.match(whole.body, /belongs to another machine/);
    const mixed = await ask(own.machine_id, other.credential);
    assert.equal(mixed.status, "403");
    const ordinary = await ask(own.machine_id, own.credential, "/api/tickets");
    assert.equal(ordinary.status, "403", ordinary.body);
    return {
      other_machine: whole.body,
      wrong_credential: mixed.body,
      ordinary: ordinary.body,
    };
  });

  await separate_step("a cut in the middle of a turn", async () => {
    const before = await machine_process();
    const turn = await ticket_turn("late");
    const cut_at = Date.now();
    current!.socket.terminate();
    const end = await current!.link.closed;
    assert.equal(end.on_purpose, false);
    // The agent ends its turn after 8 seconds, while the link is down.
    await pause(12_000);
    assert.equal(ended(turn.conversation_id).length, 0);
    await open_link();
    await finished_turn(turn.conversation_id, "late output");
    assert.equal(
      await machine_process(),
      before,
      "The machine code started again",
    );
    await machine_returns(cut_at + 12_000);
    return { end };
  });

  await separate_step(
    "100 MB go both ways, and a new link takes over during the first",
    async () => {
      const turn = await ticket_turn("plain");
      await finished_turn(turn.conversation_id, "plain ☃ output");
      const bytes = randomBytes(FILE_BYTES);
      const kept = await home.registry
        .get(own.machine_id)!
        .message_files.keep(turn.conversation_id, bytes, {
          media_type: "application/octet-stream",
        });
      const old = current!;
      const down_started = performance.now();
      const fate = home.core.send(
        turn.conversation_id,
        [
          new MessageText({ text: "[CASE:plain]" }),
          new MessageFile({
            stored_file_id: kept.stored_file_id,
            media_type: kept.media_type,
            file_name: "large.bin",
            byte_count: FILE_BYTES,
          }),
        ],
        { sender_label: "owner" },
      );
      await pause(100);
      await open_link();
      await fate;
      await finished_turn(turn.conversation_id, "plain ☃ output", 2);
      const down_seconds = (performance.now() - down_started) / 1000;
      const path = await in_box(
        `grep -o 'large.bin[^"]*"[^"]*is available at [^"]*' ~/agent.jsonl | tail -1 | sed 's/.* at //; s/\\.\\(\\\\n.*\\)\\?$//'`,
      );
      assert.equal(
        (await in_box(`sha256sum '${path}'`)).split(" ")[0],
        digest(bytes),
      );
      const end = await Promise.race([old.link.closed, pause(90_000, null)]);
      assert.ok(end, "The old link did not end after its last request");

      const folder = await in_box(
        `find ~/.local/share/panels/executor-typescript/data -type d -path '*/${turn.ticket_id}' | head -1`,
      );
      const up_started = performance.now();
      const sent = await in_box(
        `mkdir -p '${folder}/artifacts'; head -c ${FILE_BYTES} /dev/urandom > '${folder}/large.part'
       mv '${folder}/large.part' '${folder}/artifacts/large.bin'; sha256sum '${folder}/artifacts/large.bin'`,
      );
      // The machine code compares the folder after each item of the agent.
      await home.core.send(
        turn.conversation_id,
        [new MessageText({ text: "[CASE:plain]" })],
        { sender_label: "owner" },
      );
      const target = join(
        data,
        "files/tickets",
        turn.ticket_id,
        "artifacts/large.bin",
      );
      await until(
        "the file is at the home",
        () => stat(target).catch(() => null),
        120,
      );
      assert.equal(digest(await readFile(target)), sent.split(" ")[0]);
      return {
        to_the_box_seconds: down_seconds,
        to_the_home_seconds: (performance.now() - up_started) / 1000,
        old_link: end,
      };
    },
  );

  await separate_step(
    "the home stops and starts with an open link",
    async () => {
      const before = await machine_process();
      const stopped_at = performance.now();
      await home.stop();
      const seconds = (performance.now() - stopped_at) / 1000;
      const end = await Promise.race([
        current!.link.closed,
        pause(5_000, null),
      ]);
      assert.deepEqual(end, { on_purpose: true, reason: "The home stopped." });
      await start_home(home.credential);
      const started = Date.now();
      await open_link();
      await until("the endpoint is there", () => presence());
      await machine_returns(started);
      const turn = await ticket_turn("plain");
      await finished_turn(turn.conversation_id, "plain ☃ output");
      assert.equal(
        await machine_process(),
        before,
        "The machine code started again",
      );
      return { stop_seconds: seconds };
    },
  );

  await separate_step("a frozen box", async () => {
    const frozen_at = Date.now();
    await docker("pause", BOX);
    const end = await Promise.race([current!.link.closed, pause(40_000, null)]);
    const seconds = (Date.now() - frozen_at) / 1000;
    await docker("unpause", BOX);
    assert.ok(end, "The home did not see the silence");
    assert.equal(end.on_purpose, false);
    await open_link();
    await machine_returns(Date.now());
    const turn = await ticket_turn("plain");
    await finished_turn(turn.conversation_id, "plain ☃ output");
    return { end, noticed_after_seconds: seconds };
  });

  await separate_step("the machine updates itself", async () => {
    const updates = join(data, "updates");
    const archives = join(updates, "linux/archives");
    await mkdir(archives, { recursive: true });
    await copyFile(
      join(root, "second/panels-linux-executor.tar.gz"),
      join(archives, second.archive_sha256 + ".tar.gz"),
    );
    const release: PublishedUpdate = {
      artifact_source: "github-release",
      publication_run_id: 1,
      artifact_id: 1,
      proof_artifact_id: 2,
      manifest: {
        app_sha: second.application_revision,
        source_digest: "e".repeat(64),
        artifact_digest: "f".repeat(64),
        runtime_contract: null,
      },
      archive_sha256: second.archive_sha256,
      schema_floor: "head",
      expires_at: null,
      mac: null,
      linux_executor: {
        artifact_id: 3,
        archive_sha256: second.archive_sha256,
        archive_size: second.archive_size,
      },
      parts: {
        server: {
          app_sha: second.application_revision,
          artifact_digest: "f".repeat(64),
        },
        screens: { sha256: "e".repeat(64) },
        machines: {
          "linux-x86_64": {
            archive_sha256: second.archive_sha256,
            build_id: second.build_id,
          },
        },
      },
    };
    const now = new Date().toISOString();
    const attempt = join(updates, "attempt.json");
    atomic_write_json(
      attempt,
      attempt_to_dict({
        attempt_id: randomUUID(),
        from_sha: first.application_revision,
        to_sha: second.application_revision,
        state: "done",
        created_at: now,
        updated_at: now,
        release,
        detail: null,
        deadline_at: null,
        backup: null,
        snapshot_required: false,
        steps: {},
        mac_attempt_id: randomUUID().replaceAll("-", ""),
        extra: {},
      }),
    );
    const children = new ChildProcesses();
    const service = new MachineUpdateService({
      root: updates,
      machine_id: ORIGINAL_MAC_MACHINE_ID,
      platform_for: () => "linux",
      machines: () => [
        {
          is_home: false,
          machine_id: own.machine_id,
          name: "Cloud computer",
          platform: "linux",
          present: presence()?.is_present() ?? false,
          identity: presence()?.current_identity() ?? null,
        },
      ],
      attempts: new FileUpdateAttemptStore(attempt, () => {}),
      provider: null,
      current_app_sha: second.application_revision,
      child_processes: children,
      signal: new AbortController().signal,
      ready_release: () => null,
      emit_change: () => {},
    });
    home.registry.bind_updates(service);
    let seen = "";
    try {
      await until(
        "the machine runs the second package",
        () => {
          const state = JSON.stringify(service.machine_states()[0]);
          if (state !== seen) console.log("update", (seen = state));
          return (
            presence()?.is_present() &&
            presence()?.current_identity()?.build_id === second.build_id &&
            service.machine_states()[0]?.state === "current"
          );
        },
        240,
      );
    } finally {
      children.seal();
    }
    const turn = await ticket_turn("plain");
    await finished_turn(turn.conversation_id, "plain ☃ output");
    return { from: first.build_id, to: second.build_id };
  });
} catch (error) {
  failure = error;
  console.error(error);
} finally {
  await writeFile(
    join(evidence, "results.json"),
    JSON.stringify(results, null, 2),
  );
  for (const [name, script] of [
    ["link", "journalctl --user --unit machine-link.service --no-pager"],
    [
      "machine",
      "journalctl --user --unit panels-executor-typescript.service --no-pager",
    ],
  ] as const)
    await in_box(script).then(
      (text) => writeFile(join(evidence, name + ".log"), text),
      (error) => console.error(String(error)),
    );
}
console.log(JSON.stringify(results, null, 2));
if (failure !== undefined) process.exit(1);
current?.link.close();
await home.stop();
process.exit(0);
