import { connectRoom } from "./local";
import { setAppearance } from "../../src/lib/appearance.svelte";
import { sampleSettings } from "./settings";
import { drivers, boss, managers } from "./models";
import { mount } from "svelte";
import Desk from "./Desk.svelte";
import { queryClient } from "../../src/lib/queryClient";
import { queries } from "../../src/lib/queryCatalogue";
import { followKeyPresses } from "../../src/lib/keyPress";
const projects = ["Launch", "Offsite", "Support", "Hiring"].map((name) => ({
  id: name.toLowerCase(),
  name,
  repositories: [],
}));
const team = [
  "The Boss",
  "Run the spring launch",
  "Plan the team offsite",
  "Keep support moving",
  "Hire a designer",
].map((title, i) => ({
  title,
  project: projects[i - 1] ?? null,
  machine_id: "home",
  run: i ? managers[i - 1] : boss,
  id: i ? "m" + i : "chief",
  avatar: {
    character: ["centurion", "wizard", "toadstool", "diver", "officer"][i],
    eyes: ["deadpan", "round", "deadpan", "round", "skeptic"][i],
  },
  colour: i ? "colour-" + [0, 1, 2, 4, 6][i] : "colour-steel",
}));
// These records are the entire sample database. Keep them through idle tabs.
queryClient.setDefaultOptions({
  queries: { enabled: false, retry: false, staleTime: Infinity, gcTime: Infinity, refetchOnMount: false },
});
queryClient.setQueryData(queries.avatars().queryKey, { body: { chief: team[0], managers: team.slice(1) } });
queryClient.setQueryData(["drivers"], { drivers });
team.forEach((m, i) => {
  m.recap = [
    "Two decisions are ready for review.",
    "The team is preparing the video, post and billing emails.",
    "Three venues fit the dates. Train prices are next.",
    "Refund requests and the help page are with staff.",
    "The first portfolio review is underway.",
  ][i];
  const start = i ? queries.managerConversationStartValues(m.id) : queries.chiefConversationStartValues();
  queryClient.setQueryData(start.queryKey, {
    body: {
      workspace_folder: null,
      backend_key: m.run.backendKey,
      model: m.run.model,
      reasoning_effort: m.run.reasoningEffort,
    },
  });
  queryClient.setQueryData(queries.managerWorkspaceContent(m.id).queryKey, {
    body: {
      ...m,
      project: m.project?.name ?? null,
      project_id: m.project?.id ?? null,
      conversation_id: null,
    },
  });
});
queryClient.setQueryData(queries.chiefSettings().queryKey, {
  body: { recap: team[0].recap, recap_updated_at: Date.now() - 60000 },
});
queryClient.setQueryData(queries.reviewFinalPage().queryKey, { body: { page: null } });
setAppearance("light");
sampleSettings(queryClient, projects);
followKeyPresses(document);
mount(Desk, { target: document.getElementById("app"), props: { team, client: queryClient } });

// Keep the room's drawing until the real page has layout, styles and a painted frame.
// A pagehide message sent from a discarded frame can have a null source.
// Keep a port for the lifetime of this document so its exit still reaches the room.
let display;
const hide = () => display?.postMessage("workspace-hidden");
const screen = () =>
  document.querySelector(
    "[data-review-final-status], [data-review-card], .ticket-head, .manager-column, .settings-screen, .board-workspace-empty-inspector",
  );
addEventListener("pagehide", hide);
function checkScreen() {
  requestAnimationFrame(() => {
    if (!screen()?.offsetHeight) hide();
  });
}
addEventListener("error", checkScreen);
addEventListener("unhandledrejection", checkScreen);
addEventListener("pageshow", async () => {
  await document.fonts.ready;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const app = document.getElementById("app");
  if (screen()?.offsetHeight && getComputedStyle(app).getPropertyValue("--rail-default-width")) {
    const channel = new MessageChannel();
    display = channel.port1;
    connectRoom(display);
    parent.postMessage("workspace-drawn", "*", [channel.port2]);
  }
});
