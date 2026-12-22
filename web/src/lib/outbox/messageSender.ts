import { get } from "svelte/store";
import { connectionStatus } from "../liveSocket";
import { sentMessageLedgerFor } from "../conversation/sentMessages/ledger.svelte";
import { createSender } from "./sender";
import { listenToMessages } from "./messages";
import { items, messagesReady, nameOf, range } from "./storage";

let started = false;
export function canPost(): boolean { return !started || get(connectionStatus) === "connected"; }

function destination(key: string) {
  const [,kind,id] = key.split(":");
  if (kind === "chief" || ((kind === "manager" || kind === "ticket") && id))
    return sentMessageLedgerFor({ kind, id: id ?? "chief" });
}

export function startMessageSending(): () => void {
  started = true;
  const waiting = new Set<string>();
  const sender = createSender({
    waiting: () => [...waiting], together: 1,
    async send([key]) {
      const ledger = destination(key!);
      if (ledger && await ledger.load()) {
        void ledger.check();
        await ledger.pump();
      }
    },
  });
  const stop = sender.start();
  const close = listenToMessages((key, ids) => {
    waiting.add(key);
    void destination(key)?.refresh(ids);
  });
  void messagesReady().then(async () => {
    const prefix = nameOf("line");
    const keys = await items("readonly", store => {
      const request = store.getAllKeys(range(prefix));
      return () => request.result;
    });
    for (const key of keys) waiting.add(decodeURIComponent(String(key).slice(prefix.length).split(":")[0]!));
    sender.sendWaiting();
  }).catch(error => console.warn("Could not read the message outbox", error));
  const watch = connectionStatus.subscribe(status => {
    if (status === "connected") for (const ledger of active) void ledger.pump();
  });
  return () => { started = false; stop(); close(); watch(); };
}

const active = new Set<{ pump(): Promise<void> }>();
export function followMessages(ledger: { pump(): Promise<void> }): void {
  if (started) active.add(ledger);
}
