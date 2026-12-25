import type { CredentialAuthKind, CredentialSecret } from '../contracts.ts';

/** A fields key names its own values. */
export const VALUE_NAMES: Partial<Record<CredentialAuthKind, readonly string[]>> = {
  bearer: ['token'],
  header: ['value'],
  basic: ['username', 'password'],
};
export function secret_values(secret: CredentialSecret): Record<string, string> {
  switch (secret.kind) {
    case 'bearer':
      return { token: secret.token };
    case 'header':
      return { value: secret.value };
    case 'basic':
      return { username: secret.username, password: secret.password };
    case 'fields':
      return secret.fields;
  }
}
export function secret_of(
  kind: CredentialAuthKind,
  header_name: string | null,
  values: Record<string, string>,
): CredentialSecret {
  switch (kind) {
    case 'bearer':
      return { kind, token: values.token! };
    case 'header':
      return { kind, header_name: header_name!, value: values.value! };
    case 'basic':
      return { kind, username: values.username ?? '', password: values.password ?? '' };
    case 'fields':
      return { kind, fields: values };
  }
}
