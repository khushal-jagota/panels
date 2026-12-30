export function private_entry(name: string): boolean {
  if (name.startsWith('.') || name.toLowerCase() === 'synced') return true;
  const private_name =
    /(?:^|[-_.])(?:mcp(?:servers?|settings|credentials)?|settings|config|auth|credentials?|logins?|oauth|tokens?)(?:[-_.]|$)/i;
  return (
    private_name.test(name) &&
    (!name.includes('.') || /\.(?:jsonc?|toml|ya?ml|db|sqlite|txt|ini|conf|env)$/i.test(name))
  );
}
