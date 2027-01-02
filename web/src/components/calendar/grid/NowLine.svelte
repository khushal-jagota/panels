<div class="now"><i></i></div>
<style>
  /* It lies on the edge between two lines, and takes no room. */
  .now { position:relative; z-index:2; height:0; margin:0 10px 0 8px; pointer-events:none; }
  i { position:absolute; top:-1px; left:0; right:0; height:2px; background:var(--now); } i::before { content:""; position:absolute; left:0; top:-3px; width:8px; height:8px; border-radius:50%; background:var(--now); }
</style>
