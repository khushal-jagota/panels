import claude from "../../../server/drivers/claude/icon.svg?inline";
import codex from "../../../server/drivers/codex/icon.svg?inline";
import antigravity from "../../../server/drivers/antigravity/icon.png?inline";

export const drivers = [
  { driver_kind: "claude", label: "Claude", icon: { url: claude, monochrome: true } },
  { driver_kind: "codex", label: "Codex", icon: { url: codex, monochrome: true } },
  { driver_kind: "antigravity", label: "Antigravity", icon: { url: antigravity, monochrome: false } },
];

const opus = "claude-opus-5-6",
  sonnet = "claude-sonnet-5-6",
  astra = "gpt-6.3-astra",
  neon = "gemini-4-neon";
const catalogue = {
  claude: [
    [opus, "Claude Opus 5.6"],
    [sonnet, "Claude Sonnet 5.6"],
  ],
  codex: [[astra, "GPT-6.3 Astra"]],
  antigravity: [[neon, "Gemini 4 Neon"]],
};
const levels = ["low", "medium", "high"];
export const backends = drivers.map(({ driver_kind, label }) => ({
  backend_key: driver_kind,
  display_name: label,
  installed: true,
  version: "1.0.0",
  diagnoses: [],
  update_advisory: null,
  default_model_id: catalogue[driver_kind][0][0],
  default_reasoning_effort: "medium",
  available_models: catalogue[driver_kind].map(([model_id, display_name]) => ({
    model_id,
    display_name,
    enabled: true,
    option_descriptors: [
      { type: "select", role: "reasoning", options: levels.map((id) => ({ id, label: id })) },
    ],
  })),
  reasoning_effort_options: levels,
  readiness: { selectable: true, login: { state: "signed_in" }, models: { reason: null } },
}));

export function agentModel(model, effort = "medium") {
  const backend = backends.find((b) => b.available_models.some((m) => m.model_id === model));
  return { backendKey: backend.backend_key, model, reasoningEffort: effort };
}
export const boss = agentModel(opus, "high");
export const managers = [agentModel(astra, "high"), agentModel(sonnet), agentModel(neon), agentModel(opus)];
export const workers = [
  agentModel(neon),
  agentModel(sonnet),
  agentModel(astra),
  agentModel(opus, "high"),
  agentModel(neon),
  agentModel(sonnet),
  agentModel(astra, "high"),
  agentModel(sonnet, "high"),
];

export function launchDefaults({ backendKey, model, reasoningEffort }) {
  return {
    employee_backend: backendKey,
    employee_launch_model: model,
    employee_launch_reasoning_effort: reasoningEffort,
  };
}
