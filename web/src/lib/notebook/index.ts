/** The one door of the notebook on the screen. Nobody outside this folder imports another file of it. */
export { default as PageList } from "./PageList.svelte";
export { default as NotebookStart } from "./Start.svelte";
export { describeInNotebook } from "./queries";
export { lastPlace, NOTEBOOK, rememberPlaceInNotebook } from "./place";
export const notebookScreens = {
  page: { name: "page", view: () => import("./TitleAlone.svelte") },
  label: { name: "list", view: () => import("./TitleAlone.svelte") },
  list: { name: "list", view: () => import("./TitleAlone.svelte") },
};
