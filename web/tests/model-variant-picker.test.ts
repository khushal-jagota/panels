import { readiness } from "./support/backendReadiness";
import { describe, expect, it } from "vitest";
import { resolveModelPicker } from "../src/lib/conversation/modelPicker";
import type { BackendModel, BackendSnapshot } from "../src/lib/conversation/wire";
import type { ProviderOptionDescriptor } from "../src/lib/usage/contracts/model";
import { DRIVERS } from "./support/drivers";

function reasoning(efforts: string[]): ProviderOptionDescriptor[] {
  return efforts.length ? [{
    type: "select", id: "reasoning_effort", label: "Reasoning", role: "reasoning",
    options: efforts.map((effort) => ({ id: effort, label: effort }))
  }] : [];
}

function picker(models: BackendModel[], model = "north-star") {
  return resolveModelPicker({
    backendKey: "codex", model, reasoningEffort: "medium", backends: [], drivers: DRIVERS,
    models: models.map((entry) => ({
      ...entry,
      option_descriptors: entry.option_descriptors ?? reasoning(["medium"])
    })),
    backendEffortOptions: ["medium"]
  });
}

function card(overrides: Partial<BackendSnapshot>): BackendSnapshot {
  return {
    backend_key: "codex", installed: true, readiness: readiness(), executable_path: null, version: null, identity: null,
    available_models: [], reasoning_effort_options: [], cached_usage: null, update_advisory: null,
    diagnoses: [], ...overrides
  };
}

describe("current model variants in the shared picker", () => {

  it("keeps an alias as the selection while it shows the server's name for the resolution", () => {
    const view = picker([{
      model_id: "full", display_name: "Full", enabled: true,
      selected_variant: "full", resolved_model_id: "provider-current", resolved_display_name: "Full Plus"
    }], "full");
    expect(view.modelValue).toBe("full");
    expect(view.face).toBe("Full Plus medium");
    expect(view.models).toEqual([{ value: "full", name: "Full Plus" }]);
  });

  it("preserves catalogue labels when the backend supplies no variant metadata", () => {
    const view = picker([{
      model_id: "provider:custom", display_name: "Custom model", enabled: true
    }], "provider:custom");
    expect(view.face).toBe("Custom model medium");
    expect(view.models[0].name).toBe("Custom model");
  });

  it("names the resolution from the server, else the provider label", () => {
    for (const { resolved, readable, expected, efforts } of [
      { resolved: null, readable: null, expected: "Full medium" },
      { resolved: "full", readable: null, expected: "Full medium" },
      { resolved: "unrecognized-model-vNext", readable: null, expected: "Full medium" },
      { resolved: "provider-compact", readable: "Compact Plus", expected: "Compact Plus medium", efforts: [] }
    ]) {
      const view = picker([{
        model_id: "full", display_name: "Full", enabled: true,
        selected_variant: "full", resolved_model_id: resolved, resolved_display_name: readable,
        ...(efforts ? { option_descriptors: reasoning(efforts) } : {})
      }], "full");
      expect(view.face, expected).toBe(expected);
      expect(view.modelValue).toBe("full");
      expect(view.models).toEqual([{ value: "full", name: expected.replace(/ medium$/, "") }]);
    }
  });
});

describe("drivers, marks and reasoning in the picker", () => {
  it("lists driver marks in order and names a local agent only on its machine", () => {
    const drivers = [...DRIVERS, { ...DRIVERS[0]!, driver_kind: "local", label: "Local", machine_named: true }];
    const input = { drivers, model: null, reasoningEffort: null, backendKey: "codex" };
    const installed = card({ backend_key: "local", available_models: [
      { model_id: "machine-choice", display_name: "My agent", enabled: true }
    ] });
    const codex = card({ available_models: installed.available_models });
    const backends = [
      installed, codex, card({ backend_key: "absent", readiness: readiness("unknown", "Not installed."), installed: false, available_models: installed.available_models }),
      card({ backend_key: "disabled", readiness: readiness("unknown", "No enabled models."), available_models: [{ ...installed.available_models[0]!, enabled: false }] }),
      card({ backend_key: "empty", readiness: readiness("unknown", "No models.") }),
      card({ backend_key: "signed-out", readiness: readiness("signed_out", "Signed-out is not signed in."), available_models: installed.available_models,
        identity: { status: "unauthenticated", account_label: null, detail: null } })
    ];
    const view = resolveModelPicker({ ...input, backends });
    expect(view.backends.filter(b => !b.reason).map(({ key, name, mark }) => [key, name, mark.kind])).toEqual([
      ["codex", "Codex", "icon"], ["local", "My agent", "icon"]
    ]);
    expect(view.backendName).toBe("Codex");
    expect(view.backendMark).toEqual(view.backends[0].mark);
    const locked = resolveModelPicker({ ...input, backends, backendKey: "local", backendLocked: true });
    expect(locked.backends.filter(b => !b.reason).map(b => b.key)).toEqual(["codex", "local"]);
    expect(locked.backendLocked).toBe(true);
    const executor = card({backend_key:"antigravity", available_models:installed.available_models});
    const pickerFor = (answer: BackendSnapshot["readiness"]) => resolveModelPicker({
      ...input, backendLocked: true, backends: [codex, { ...executor, readiness: answer }]
    }).backends.filter(b => !b.reason).map(b => b.key);
    expect(pickerFor(readiness("signed_in"))).toEqual(["codex", "antigravity"]);
    expect(pickerFor(readiness("signed_out", "Sign in."))).toEqual(["codex"]);
    const signedOut = resolveModelPicker({ ...input, backends, backendKey: "signed-out" });
    expect(signedOut.models).toEqual([{value:"machine-choice",name:"My agent"}]);
    expect(signedOut.backends.find(b => b.key === "signed-out")?.reason).toBe(signedOut.emptyReason);
    expect(signedOut.emptyReason).toBe("Signed-out is not signed in.");
  });

  it("names a saved Hermes choice without offering an absent agent", () => {
    const view = resolveModelPicker({
      backendKey: "hermes", model: "anthropic:sample-medium", reasoningEffort: null, backends: [], drivers: DRIVERS
    });
    expect(view.backends).toEqual([]);
    expect(view.backendName).toBe("Hermes");
    expect(view.backendMark).toEqual({ kind: "initials", text: "H" });
    expect(view.emptyReason).toBe("Hermes model list is unavailable.");
  });

  it("offers no reasoning for a card without efforts, even with a stored effort", () => {
    const plain = card({
      backend_key: "codex", reasoning_effort_options: [],
      available_models: [{ model_id: "plain-model", display_name: "Plain model", enabled: true,
        reasoning_effort_options: null, option_descriptors: [] }],
      default_model_id: "plain-model"
    });
    const view = resolveModelPicker({
      backendKey: "codex", model: "plain-model", reasoningEffort: "high", backends: [plain], drivers: DRIVERS
    });
    expect(view.offersReasoning).toBe(false);
    expect(view.efforts).toEqual([]);
    expect(view.effortFace).toBe("");
    expect(view.face).toBe("Plain model");
  });

  it("keeps a stored effort word while no catalogue has been read", () => {
    const view = resolveModelPicker({
      backendKey: "codex", model: "north-star", reasoningEffort: "high", backends: [], drivers: DRIVERS
    });
    expect(view.offersReasoning).toBe(true);
    expect(view.face).toBe("North Star high");
  });

  it("takes the effort rows from the model's reasoning descriptor", () => {
    const view = picker([{
      model_id: "north-star", display_name: "Sample Primary", enabled: true,
      option_descriptors: reasoning(["low", "high"])
    }]);
    expect(view.offersReasoning).toBe(true);
    expect(view.efforts).toEqual([{ value: "low", name: "low" }, { value: "high", name: "high" }]);
  });
});

it("keeps all enabled models in provider order, even with cached version metadata", () => {
  const view = picker([
    {model_id:"first", display_name:"First", enabled:true, selected_variant:"sample", version:[1]},
    {model_id:"next", display_name:"Next", enabled:true, selected_variant:"sample", version:[2]},
    {model_id:"disabled", display_name:"Disabled", enabled:false},
    {model_id:"custom-route", display_name:null, enabled:true}
  ], "first");
  expect(view.models.map(row => row.name)).toEqual(["First", "Next", "Custom Route"]);
  expect(view.modelValue).toBe("first");
});

describe("the picker's model list", () => {
  const model = (model_id: string): BackendModel => ({ model_id, display_name: null } as BackendModel);

  it("lists only the catalogue's models, with no extra row for the current model", () => {
    const view = resolveModelPicker({
      backendKey: "claude", drivers: [], model: "provider-current", reasoningEffort: "high",
      backends: [], backendLocked: true, models: [model("other-model")]
    });
    expect(view.models.map((choice) => choice.value)).toEqual(["other-model"]);
  });
});
