export function staffWorking(count: number): string {
  return count ? `${count} ${count === 1 ? "Worker" : "Workers"} running` : "No Workers running";
}
