/** A file on its way, as a place that shows files holds it: Try again is a new attempt. */
export class FileLoad {
  address = $state("page.html");
  attempt = $state(0);
  props = (() => {
    const load = () => `${this.address}\n${this.attempt}`;
    return { name: "page.html", waiting: true, onAgain: () => { this.attempt += 1; }, get load() { return load(); } };
  })();
}
