<div class="path">
  <div>
    {#each [62, 34, 58, 46, 60, 32] as width, index (index)}
      <div class="item" class:gap={index === 1}><span class="line" style:width={`${width}%`}></span></div>
    {/each}
  </div>
  <div>
    <div class="head"><span class="line line--name"></span></div>
    <span class="line line--label"></span>
    <div class="well"></div>
    <span class="line line--label line--second"></span>
    <div class="card"></div>
  </div>
</div>

<style>
  .path { display:grid; grid-template-columns:200px minmax(0, 1fr); gap:var(--space-5); margin-left:-8px; }
  .line { display:block; height:10px; border-radius:var(--radius-sm); background:var(--skeleton-line); }
  .item { display:flex; align-items:center; height:34px; padding:0 10px 0 33px; }
  .gap { margin-top:var(--space-2); }
  .head { display:flex; align-items:center; min-height:34px; margin-bottom:var(--space-3); }
  .line--name { width:150px; height:14px; }
  .line--label { width:60px; height:8px; margin:6px 0 14px; }
  .line--second { width:96px; margin-top:30px; }
  .well { height:260px; border-radius:var(--page-card-radius); background:var(--stage-ground); }
  .card { height:44px; border-radius:var(--page-card-radius); background:var(--skeleton-block); }
  @media (max-width: 720px) {
    .path { display:block; margin:0; }
    .path > :first-child { display:flex; margin-bottom:var(--space-4); overflow:hidden; }
    .item { flex:none; width:120px; padding:0 14px 0 8px; }
    .gap { margin-top:0; }
  }
</style>
