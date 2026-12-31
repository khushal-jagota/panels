export function private_entry(name: string, directory: boolean): boolean {
  return name.startsWith('.') || (directory && name.toLowerCase() === 'synced');
}

export function private_path(path: string): boolean {
  return path.split('/').some((name, i, parts) => private_entry(name, i < parts.length - 1));
}
