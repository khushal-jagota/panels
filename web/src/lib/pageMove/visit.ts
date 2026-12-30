export { replaceAddress } from "./phoneHistory";

export function visit(hash: string): void {
  window.location.hash = hash;
}

export function backInWindow(): void {
  window.history.back();
}

export function replaceWindowURL(url: URL): void {
  history.replaceState(history.state, "", url);
}
