<script lang="ts">
  /* The lock of the User on a text. While it is closed, the memory does not change the text. */
  let { locked, what, onchange }: { locked: boolean; /** Follows "Lock" in the name of the button. */ what: string; onchange: (locked: boolean) => void } = $props();
</script>

<button type="button" class="lock" class:lock--closed={locked} aria-pressed={locked} aria-label={`Lock ${what}`} title={locked ? "Locked. Your staff does not change it." : "Your staff can change it."}
  onclick={(event) => { event.stopPropagation(); onchange(!locked); }}>
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M6 11h12v9H6z" /><path d={locked ? "M8.5 11V8a3.5 3.5 0 0 1 7 0v3" : "M8.5 11V8a3.5 3.5 0 0 1 6.7-1.4"} />
  </svg>
</button>

<style>
  .lock { display:grid; place-items:center; flex:none; width:22px; height:22px; padding:0; border:0; border-radius:var(--radius-sm); background:transparent; color:var(--tone-faint-words); cursor:pointer; transition:color var(--motion-fast) var(--motion-ease), background var(--motion-fast) var(--motion-ease); }
  .lock svg { width:14px; height:14px; }
  .lock--closed { color:var(--tone-primary); }
  @media (hover:hover) { .lock:hover { background:var(--state-step); color:var(--tone-strong); } }
</style>
