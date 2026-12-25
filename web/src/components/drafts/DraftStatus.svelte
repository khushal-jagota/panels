<script lang="ts">
  import type { Snippet } from "svelte";
  import type { DraftProposalView } from "../../../../server/shared/draftProposal";
  import { dayAndTime } from "../../lib/drafts/dayAndTime";

  /* The truth about one message: it waits, it goes out, it went out, it did not, or nobody knows. */
  let { view, settled = false, offline = false, pressed = false, action }: { view: DraftProposalView; settled?: boolean; offline?: boolean; pressed?: boolean; action?: Snippet } = $props();
  type Line = { tone: "good" | "bad" | "warn" | "busy"; title: string; text?: string };
  const service = $derived(view.account.service_name);
  const line = $derived.by((): Line | null => {
    if (pressed || view.state === "sending") return { tone: "busy", title: "Sending…" };
    if (view.state === "sent") return { tone: "good", title: view.sent_at ? `Sent ${dayAndTime(new Date(view.sent_at * 1000))}` : "You said that this went out." };
    if (offline) return { tone: "warn", title: "No connection.", text: "Send does not wait for the connection. When you are back, this card shows if it went out." };
    switch (view.state) {
      case "unknown": return { tone: "warn", title: "Nobody knows if this went out.", text: settled ? undefined : `${view.reason ?? "No clear answer came back."} Look in your Sent mail, then say here what you found. Regular Staff does not send it again by itself.` };
      case "failed": return { tone: "bad", title: "It failed. Nothing was sent.", text: settled ? undefined : [view.reason, blocked].filter(Boolean).join(" ") };
      case "ended": return { tone: "warn", title: "This draft ended. It was not sent.", text: settled ? undefined : `The ${service} account changed after the Worker wrote it. Send it back to get a new draft.` };
      case "dropped": return { tone: "warn", title: "It was not sent." };
      default: return view.block && !settled ? { tone: "warn", title: "You cannot send this now.", text: `${blocked} The draft stays here.` } : null;
    }
  });
  const blocked = $derived(!view.block ? "" : view.block.kind === "signed_out" ? `${service} is signed out.` : view.block.kind === "off" ? `Sending is Off for ${service}.` : view.block.reason);
</script>

{#if line}
  <div class="status" data-tone={line.tone} data-draft-state={view.state} role="status">
    <svg class:spin={line.tone === "busy"} viewBox="0 0 16 16" aria-hidden="true">
      {#if line.tone === "good"}<path d="M3 8.5l3.2 3.2L13 5" />
      {:else if line.tone === "busy"}<path d="M8 2a6 6 0 1 1-6 6" />
      {:else if view.state === "unknown"}<circle cx="8" cy="8" r="6" /><path d="M6.3 6.4a1.8 1.8 0 1 1 2.4 1.9c-.5.2-.7.5-.7 1M8 11.4v.1" />
      {:else}<circle cx="8" cy="8" r="6" /><path d="M8 5v3.5M8 11v.1" />{/if}
    </svg>
    <div><b>{line.title}</b>{#if line.text}<p>{line.text}</p>{/if}{@render action?.()}</div>
  </div>
{/if}

<style>
  .status { display:flex; align-items:flex-start; gap:10px; }
  b { display:block; font-weight:550; color:var(--tone-strong); }
  p { margin:0; color:var(--tone-secondary); }
  svg { width:16px; height:16px; margin-top:3px; flex:none; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
  [data-tone="good"] svg { color:var(--accent-done); }
  [data-tone="bad"] svg { color:var(--accent-error); }
  [data-tone="warn"] svg { color:var(--accent-attention); }
  .spin { animation:spin .9s linear infinite; }
  @keyframes spin { to { transform:rotate(360deg); } }
  @media (prefers-reduced-motion:reduce) { .spin { animation-duration:3s; } }
</style>
