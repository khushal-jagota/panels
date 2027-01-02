export const model = "gpt-5.4";
export const effort = "medium";
export const backend = {
  backend_key: "codex",
  display_name: "Codex",
  installed: true,
  version: "1.0.0",
  diagnoses: [],
  update_advisory: null,
  default_model_id: model,
  default_reasoning_effort: effort,
  available_models: [model, "gpt-5.4-mini"].map((id) => ({
    model_id: id,
    display_name: id === model ? "GPT-5.4" : "GPT-5.4 mini",
    enabled: true,
    option_descriptors: [],
  })),
  reasoning_effort_options: ["low", "medium", "high"].map((value) => ({ value, name: value })),
  readiness: { selectable: true, login: { state: "signed_in" }, models: { reason: null } },
};
