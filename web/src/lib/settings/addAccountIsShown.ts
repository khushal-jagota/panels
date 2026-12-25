/** "Add account" stays hidden until the last proof with real accounts. Then delete this file and its
 *  one use. Tests and pictures open it with `localStorage["show-add-account"] = "yes"`. */
export function addAccountIsShown(): boolean {
  try { return localStorage.getItem("show-add-account") === "yes"; } catch { return false; }
}
