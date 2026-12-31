/** Run the installed npm package in the supervised child, never in the Regular Staff process. */
import '../../core/take_settings.ts';
import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { dangerous_mode_policy } from './dangerous_mode_policy.ts';
const [entry, resource, choice, saved, access, skills] = process.argv.slice(2);
const dangerous_mode = access === 'dangerous_mode';
function emit(value: object) {
  process.stdout.write(JSON.stringify(value) + '\n');
}
/** MastraCode does not export this, so an update can move it. */
async function plugin_manager() {
  const sdk = pathToFileURL(createRequire(entry!).resolve('@mastra/code-sdk/package.json'));
  const { PluginManager } = await import(new URL('dist/plugins/manager.js', sdk).href);
  const { detectProject } = await import(new URL('dist/utils/project.js', sdk).href);
  return new PluginManager({ projectRoot: detectProject(process.cwd()).rootPath });
}
async function main() {
  console.log = console.error;
  process.env.MASTRACODE_DISABLE_TITLE_GENERATION = '1';
  const { createMastraCode, runMC, denyPolicy, autoApprovePolicy } = await import(entry);
  const policy = dangerous_mode
    ? dangerous_mode_policy(autoApprovePolicy, denyPolicy)
    : {
        onToolApproval: denyPolicy.onToolApproval,
        onSuspension: (event: { toolName: string; suspendPayload?: { kind?: string } }) =>
          event.toolName === 'request_access' &&
          event.suspendPayload?.kind === 'sandbox_access_request'
            ? { resumeData: 'No' }
            : denyPolicy.onSuspension(event),
      };
  let load_problem: unknown;
  const pluginManager = skills
    ? await plugin_manager().catch((error: unknown) => {
        load_problem = error;
      })
    : undefined;
  const initial_state = { projectPath: process.cwd(), yolo: dangerous_mode };
  // Our value replaces the plugin folders, and MastraCode reads it after it loads the plugins.
  if (pluginManager)
    Object.defineProperty(initial_state, 'pluginSkillPaths', {
      enumerable: true,
      get: () => [...pluginManager.getPluginSkillPaths(), skills],
    });
  const boot = await createMastraCode({
    cwd: process.cwd(),
    createInitialThread: false,
    resumeLatestThread: false,
    disableEnvFile: true,
    unixSocketPubSub: false,
    ...(pluginManager && { pluginManager }),
    initialState: initial_state,
  });
  const { controller, session } = boot;
  if (!resource) {
    const models = (await controller.listAvailableModels())
      .filter((item: { hasApiKey: boolean }) => item.hasApiKey)
      .map((item: { id: string }) => item.id);
    emit([...new Set(models)]);
    return;
  }
  await controller.setResourceId(session, { resourceId: resource });
  if (saved) {
    const record = await session.thread.getById({ threadId: saved });
    if (record?.resourceId !== resource)
      throw new Error('MastraCode thread missing or in another workspace.');
    await session.thread.switch({ threadId: saved });
  } else await session.thread.create();
  const thread = session.thread.getId();
  if (!thread || (saved && thread !== saved))
    throw new Error('MastraCode could not select the exact thread.');
  if (choice) await session.model.switch(choice);
  const model = choice || session.model.get();
  if (!model) throw new Error('Choose a model. MastraCode did not supply a default.');
  // A saved session preference can override initialState and bypass the policy.
  await session.state.set({ yolo: dangerous_mode });
  function check() {
    if (
      session.state.get().yolo !== dangerous_mode ||
      session.identity.getResourceId() !== resource ||
      session.thread.getId() !== thread ||
      session.model.get() !== model
    )
      throw new Error('MastraCode changed permissions, thread, resource or model.');
  }
  async function skills_problem() {
    const ours = (await readdir(skills!, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isSymbolicLink())
      .map((entry) => entry.name);
    if (!ours.length) return;
    try {
      const workspace = await controller.resolveWorkspace({ session });
      await workspace.skills.maybeRefresh();
      const listed = new Set(
        (await workspace.skills.list()).map((skill: { name: string }) => skill.name),
      );
      const missing = ours.filter((name) => !listed.has(name));
      if (missing.length)
        return `it does not list ${missing.join(', ')}. ${load_problem ?? ''}`.trim();
    } catch (error) {
      return `it gave no skill list. ${load_problem ?? error}`;
    }
  }
  check();
  emit({ type: 'ready', thread, resource, model, skills_problem: await skills_problem() });
  async function prompt(text: string) {
    check();
    const run = runMC({
      controller,
      session,
      prompt: text,
      thread: { id: thread },
      resourceId: resource,
      model,
      policy,
    });
    for await (const event of run) {
      switch (event.type) {
        case 'agent_start':
          check();
          emit({ type: event.type });
          break;
        case 'message_update':
          if (event.event.type === 'text-delta') emit({ type: 'delta', text: event.event.delta });
          break;
        case 'tool_start':
          emit({ type: event.type, id: event.toolCallId, name: event.toolName });
          break;
        case 'tool_end':
          emit({ type: event.type, id: event.toolCallId, failed: event.denied || event.isError });
          break;
      }
    }
    const result = await run.result;
    check();
    if (
      result.status !== 'completed' ||
      result.finishReason !== 'complete' ||
      result.threadId !== thread ||
      result.error
    )
      throw new Error(result.error?.message ?? 'MastraCode did not confirm completion.');
    emit({ type: 'result', thread, text: result.text });
  }
  const input = createInterface({ input: process.stdin });
  input.on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.stop) session.abort();
    else void prompt(msg.text).catch(fail);
  });
  await new Promise((resolve) => input.once('close', resolve));
}
function fail(error: unknown) {
  emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  process.stdout.end(() => process.exit(1));
}
main().then(() => process.stdout.end(() => process.exit(0)), fail);
