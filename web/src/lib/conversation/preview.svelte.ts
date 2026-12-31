import { IDLE } from "../../../../server/tickets/logic/status_presentation";
import { createQuery } from "@tanstack/svelte-query";
import { untrack } from "svelte";
import { jsonQuery, queries } from "../queryCatalogue";
import { machineName, machineActivityKnown, EXTERNAL_LOCALE, type TicketLocale } from "../ticketMachines";
import { readKnownMachines } from "../machines/knownMachines.svelte";
import { navigationApplication } from "../navigation/application.svelte";
import { ConversationViewReader } from "./view/reader.svelte";
import type { ConversationView } from "./wire";
import { resolveModelPicker } from "./modelPicker";
import { askWaitingFor, WAITING_FOR_CHECKS, WAITING_FOR_PROGRAM, waitingWords, waitsForChecks } from "./dockPresentation";
import { preselectedValue } from "./composer";

export type ConversationPreviewSource = {
  visible: boolean;
  target: { kind: "chief" | "manager" | "ticket"; id: string } | null;
  conversationId: string | null;
  locale?: TicketLocale;
  machineId?: string;
};

export function conversationPreview(source: () => ConversationPreviewSource) {
  const navigation = navigationApplication();
  let connected = $state.raw<ConversationViewReader | null>(null);
  const record = createQuery(() => {
    const current = source();
    return {
      ...jsonQuery<ConversationView>(["conversation-preview", current.conversationId],
        `/api/conversation/conversations/${encodeURIComponent(current.conversationId ?? "")}`),
      enabled: current.visible && current.conversationId !== null,
      retry: false
    };
  });
  const start = createQuery(() => {
    const current = source();
    const target = current.target;
    const query = target?.kind === "ticket" ? queries.ticketConversationStartValues(target.id)
      : target?.kind === "manager" ? queries.managerConversationStartValues(target.id)
      : queries.chiefConversationStartValues();
    return { ...query, enabled: current.visible && target !== null && (target.kind === "ticket" || current.conversationId === null
      || Boolean(record.data && (record.data.model === null || record.data.reasoning_effort === null))), retry: false };
  });
  const health = createQuery(() => ({ ...queries.executorHealth(source().machineId ?? ""), enabled: source().visible && source().locale === EXTERNAL_LOCALE && !!source().machineId }));
  const machines = readKnownMachines(() => source().visible && source().locale === EXTERNAL_LOCALE);
  const backends = createQuery(() => {
    const current = source();
    // A Mac Regular Staff cannot reach cannot list its models; asking only earns a 409 each time.
    const unreachableMachine = current.locale === EXTERNAL_LOCALE && (health.isError || !machineActivityKnown(health.data));
    if (current.target?.kind === "ticket") {
      return {
        ...queries.ticketBackends(current.target.id, current.machineId, current.locale, start.data),
        enabled: current.visible && start.data?.workspace_folder !== undefined && !unreachableMachine
      };
    }
    return {
      ...queries.backends(),
      enabled: current.visible && current.target !== null && !unreachableMachine
    };
  });
  const drivers = createQuery(() => queries.drivers());

  const activeConversationId = $derived.by(() => {
    const current = source();
    return current.visible ? current.conversationId : null;
  });
  $effect(() => {
    const id = activeConversationId;
    if (id === null) {
      connected = null;
      return;
    }
    const next = new ConversationViewReader(id, "full", false);
    connected = next;
    void next.connect().catch(() => undefined);
    return () => { next.close(); };
  });
  // The row changes before the connection effect replaces the previous reader.
  const reader = $derived(connected?.id === activeConversationId ? connected : null);
  const turnKey = $derived(reader?.status?.turn_key);
  $effect(() => {
    const turn = turnKey;
    if (turn !== undefined && turn !== null) untrack(() => { void record.refetch(); });
  });

  const status = $derived(reader?.status ?? null);
  const unknownMachine = $derived(source().locale === EXTERNAL_LOCALE && (health.isError || !machineActivityKnown(health.data)));
  const currentActivity = $derived.by(() => {
    if (status) return status.activity;
    if (reader?.trouble) return null;
    const view = navigation?.selectors.effective;
    if (!activeConversationId || !view?.runtimeCurrent) return undefined;
    const fact = view.conversations.get(activeConversationId)?.activity;
    return fact?.state === "fresh" ? fact.value : undefined;
  });
  const modelLabel = $derived.by(() => {
    const values = source().conversationId === null ? start.data : record.data;
    if (!values) return "";
    return resolveModelPicker({ backendKey: values.backend_key, drivers: drivers.data?.drivers,
      model: preselectedValue(values.model, start.data?.model),
      reasoningEffort: preselectedValue(values.reasoning_effort, start.data?.reasoning_effort),
      backends: backends.data ?? [] }).face;
  });
  const activity = $derived.by(() => {
    if (unknownMachine) return `Activity unknown on ${machineName(source().locale, source().machineId, machines.list)}`;
    if (source().conversationId === null) return IDLE;
    if (currentActivity === undefined) return null;
    if (currentActivity === null) return "Activity unknown";
    if (currentActivity === "waiting_for_you") return waitingWords(askWaitingFor(status));
    if (waitsForChecks(status)) return WAITING_FOR_CHECKS;
    if (currentActivity === "working" || currentActivity === "background") return "Working";
    if (currentActivity === "starting") return status?.waiting_for_program ? WAITING_FOR_PROGRAM : "Setting up";
    return IDLE;
  });
  return {
    get modelLabel() { return modelLabel; },
    get currentActivity() { return currentActivity; },
    get activity() { return activity; },
    get waitingForProgram() { return status?.waiting_for_program === true; },
    get startedAtUnixMilliseconds() { return activity === "Working" ? reader?.workStartedAt ?? null : null; }
  };
}
