<script lang="ts">
  let { name, size = 24 }: { name: string; size?: number } = $props();
  const letters = $derived(name.split(/[ @]/).slice(0, 2).map((word) => word[0]?.toUpperCase()).join(""));
</script>
<span style:width={`${size}px`} style:height={`${size}px`} style:font-size={`${size * .4}px`} aria-hidden="true">{letters}</span>
<style>
  span { flex:none; display:grid; place-items:center; border-radius:50%; background:rgb(var(--lift-rgb) / 12%); color:var(--tone-primary); font-weight:600; letter-spacing:.01em; line-height:1; }
</style>
