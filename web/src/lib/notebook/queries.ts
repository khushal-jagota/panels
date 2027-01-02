import { keepPreviousData, queryOptions } from "@tanstack/svelte-query";
import type { NewList, NewPage, TreeQuestion } from "../../../../server/shared/notebook";
import type { Thing, ThingState } from "../things";
import { allOf, NOTEBOOK_QUERIES, notInTheAnswer } from "./changes.svelte";
import { home } from "./home";

export const overviewQuery = () => queryOptions({ queryKey: [NOTEBOOK_QUERIES, "overview"], queryFn: () => home.read("overview", null) });
/** An answer for other open pages shows the order of before, so none is kept. */
export const treeQuery = (question: TreeQuestion) =>
  queryOptions({ queryKey: [NOTEBOOK_QUERIES, "tree", question], queryFn: () => home.read("tree", question), placeholderData: keepPreviousData, gcTime: 0 });

export const NO_NAME = { page: "Untitled", list: "Untitled list" } as const;

/** The name and the state of a page, a label or a list, also of one that the home does not have yet. */
export const describeInNotebook = ({ kind, id }: Thing) => queryOptions({
  queryKey: [NOTEBOOK_QUERIES, "thing", kind, id],
  queryFn: async (): Promise<ThingState> => {
    if (kind === "page" || kind === "list") {
      const made = notInTheAnswer(kind).find(({ change }) => change.about[0]?.id === id && change.about[0].field === null && change.wants !== null);
      if (made) return { is: "there", name: (made.change.wants as NewPage | NewList).name || NO_NAME[kind], line: "" };
    }
    if (kind === "page") {
      const page = (await home.read("pages", { page_ids: [id] })).pages[0];
      // "Put back" comes with the Bin.
      return !page || page.in_bin ? { is: "gone" } : { is: "there", name: page.name || NO_NAME.page, line: "" };
    }
    const { labels, lists } = await home.read("overview", null);
    if (kind === "label") {
      const label = labels.find((one) => one.id === id);
      return label ? { is: "there", name: allOf(label), line: "" } : { is: "gone" };
    }
    const list = lists.find((one) => one.id === id);
    return list ? { is: "there", name: list.name || NO_NAME.list, line: "" } : { is: "gone" };
  },
});
