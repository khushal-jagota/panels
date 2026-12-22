/** The number in words, for the hover preview and for screen readers. */
export function staffWorking(count: number): string {
  return count ? `${count} staff working` : "No staff working";
}
