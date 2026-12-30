export { replaceAddress } from "./phoneHistory";

export function visit(hash: string): void {
  window.location.hash = hash;
}

export function backInWindow(): void {
  window.history.back();
}
