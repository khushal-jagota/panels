import { backend, effort } from "./models";
import { resolveModelPicker } from "../../src/lib/conversation/modelPicker";
import { getContext } from "svelte";

// Sample Workers have no live conversation. Use the same records as their stage labels.
export function conversationPreview(source) {
  const tasks = getContext("sample-tasks");
  return {
    get activity() {
      const target = source().target;
      if (target?.kind !== "ticket") return "Idle";
      const task = tasks.find((task) => task.id === target.id);
      if (task?.state === "delegated")
        return task.holder.kind === "manager" ? "Needs Manager review" : "Needs review";
      return task?.state === "working" ? "Working" : "Needs your review";
    },
    startedAtUnixMilliseconds: null,
    get modelLabel() {
      const target = source().target;
      const task = tasks.find((task) => task.id === target?.id);
      return resolveModelPicker({
        backendKey: backend.backend_key,
        backends: [backend],
        model: task?.model ?? backend.default_model_id,
        reasoningEffort: task?.effort ?? effort,
      }).face;
    },
  };
}
