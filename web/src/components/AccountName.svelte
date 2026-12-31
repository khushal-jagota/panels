<script lang="ts">
  /** An account's name and sign-in email on one line. The email is cut before the name. */
  let { name, email }: { name: string; email?: string } = $props();
</script>

<span class="account-name" title={email ? `${name} · ${email}` : name}><span class="name">{name}</span>{#if email}{" "}<span class="email">{email}</span>{/if}</span>

<style>
  .account-name { display:flex; flex:0 1 auto; align-items:baseline; gap:var(--space-2); min-width:0; overflow:hidden; white-space:nowrap; }
  .name, .email { overflow:hidden; text-overflow:ellipsis; }
  .name { flex:none; max-width:100%; }
  .email { flex:0 1 auto; min-width:0; font-size:var(--type-small); }
</style>
