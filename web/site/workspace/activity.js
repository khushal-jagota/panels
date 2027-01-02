import { getContext } from "svelte";

// Sample Workers have no live conversation. Use the same records as their stage labels.
export function conversationPreview(source) {
  const tasks = getContext("sample-tasks");
  return {
    get activity() {
      const target = source().target;
      if (target?.kind !== "ticket") return "Idle";
      return tasks.find((task) => task.id === target.id)?.state === "working" ? "Working" : "Needs your review";
    },
    startedAtUnixMilliseconds: null,
    modelLabel: "",
  };
}
