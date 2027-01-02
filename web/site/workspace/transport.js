import {
  SCHEMA_VERSION,
  SUPPORTED_SEMANTICS,
  VIEW_WIRE_VERSION,
  VIEW_PROJECTION_VERSION,
} from "../../src/lib/navigation/contracts";
const continuity = {
  scope: "workspace",
  schema_version: SCHEMA_VERSION,
  semantics: SUPPORTED_SEMANTICS,
  epoch: "sample",
};
const authority = {
  delivery_session_id: "sample",
  availability: { state: "current", generation: "1", reason: null },
  permit: { scope: "workspace", runtime_epoch: "sample", installation_id: "sample", generation: "1" },
};
export function sampleTransport(team, tickets, labels) {
  let revision = 0;
  function answer(request) {
    const now = Date.now() - 120000;

    const windows = request.windows.map((r) => {
      const key = r.child_filter === "active" ? r.group : r.child_filter;
      const rows =
        r.section === "rail_parents"
          ? team.slice(1)
          : r.section === "active_tickets"
            ? tickets
            : tickets.filter((t) => r.section === "children" && t.manager === r.owner?.id && t.group === key);
      return {
        window_id: JSON.stringify([r.section, r.owner, key]),
        request: r,
        total: rows.length,
        first_position: 0,
        members: rows
          .slice(0, r.section === "active_tickets" ? rows.length : r.limit)
          .map((t) => ({ kind: r.section === "rail_parents" ? "manager" : "ticket", id: t.id })),
        previous: null,
        next: null,
        forward_overlap: null,
        backward_overlap: null,
      };
    });
    const records = [
      { kind: "chief", id: "chief", value: { label: "The Boss", conversation_id: null } },
      ...team.slice(1).map(({ project }) => ({ kind: "project", id: project.id, value: project })),
      ...team.slice(1).map((m, i) => ({
        kind: "manager",
        id: m.id,
        value: {
          title: m.title,
          project_id: m.project.id,
          conversation_id: null,
          created_at: now - i,
          updated_at: now - i,
          settled: false,
          archived_at: null,
          recap: m.recap,
          recap_preview: m.recap,
          recap_updated_at: now,
        },
      })),
      ...tickets.map((t, i) => ({
        kind: "ticket",
        id: t.id,
        value: {
          title: t.title,
          group: t.group,
          stage: t.stage,
          terminal: false,
          stage_label: labels[t.stage],
          stage_ownership: "worker",
          worker_type: "coding",
          recap: t.summary,
          recap_preview: t.summary,
          recap_updated_at: now,
          ceiling: t.group === "agent" ? t.next : t.stage,
          ceiling_label: labels[t.group === "agent" ? t.next : t.stage],
          machine_id: "home",
          locale: "vps",
          awaiting_approval: t.group === "awaiting_approval",
          ticket_status: t.proposal ? "awaiting_approval" : "agent_owned",
          assigned: false,
          is_backlogged: false,
          blocked: false,
          awaiting_agent_approval: t.state === "delegated",
          agent_state: t.group === "agent" ? "working" : "idle",
          ceiling_holder: t.holder,
          conversation_id: null,
          manager_kind: "manager",
          manager_id: t.manager,
          project_id: team.find((m) => m.id === t.manager).project.id,
          created_at: now - i,
          updated_at: now - i,
        },
      })),
    ];
    return {
      event: "snapshot",
      wire_version: VIEW_WIRE_VERSION,
      projection_version: VIEW_PROJECTION_VERSION,
      view_id: "view-" + request.scope_generation,
      scope_generation: request.scope_generation,
      ordering_generation: "o",
      coverage: { ...continuity, revision: String(++revision) },
      content_version: String(revision),
      mode: "current",
      authority,
      content: {
        records,
        windows,
        counts: {
          running_conversations: 6,
          out_claims: 0,
          review: tickets.filter((t) => t.state === "new" || t.state === "skipped").length,
          unread: 0,
          settled: 0,
        },
        working_tickets: tickets
          .filter((t) => t.group === "agent")
          .map((t) => ({
            id: t.id,
            parent_id: t.manager,
            group: "agent",
            parent_kind: "manager",
            machine_id: "home",
            locale: "vps",
          })),
      },
    };
  }
  return {
    snapshot: async (request) => answer(request),
    connect(request, callbacks) {
      let open = true;
      const send = () => {
        if (open) callbacks.frame(answer(request));
      };
      setTimeout(send, 15);
      window.addEventListener("sample-update", send);
      return () => {
        open = false;
        window.removeEventListener("sample-update", send);
      };
    },
  };
}
