import { fetchJson } from "../api";
import { mutateJson } from "../mutate";

type Result = { request: { id: string; state: "running" | "done" | "failed" } | null };
const path = "/api/review-skips/reorganize";

export class ReorganizeQueue {
  state = $state<"idle" | "running" | "done" | "failed" | "unknown">("idle");
  #alive = true;

  constructor(private readQueue: () => Promise<{ available: boolean } | undefined>) {}

  stop() { this.#alive = false; }

  run = async () => {
    if (this.state === "running") return;
    this.state = "running";
    try {
      let { request } = await mutateJson<Result>(path, { method: "POST" });
      const id = request?.id;
      while (request?.state === "running") {
        await new Promise(resolve => setTimeout(resolve, 1500));
        if (!this.#alive) return;
        request = (await fetchJson<Result>(path, { cache: "no-store" })).request;
        if (request?.id !== id) break;
      }
      if (!this.#alive) return;
      if (!request || request.id !== id) this.state = "unknown";
      else if (request.state === "failed") this.state = "failed";
      else this.state = (await this.readQueue())?.available ? "done" : "unknown";
    } catch {
      this.state = "unknown";
    }
  };
}
