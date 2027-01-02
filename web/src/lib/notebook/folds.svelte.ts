/** What the person opened and closed in the tree. It outlives the list, which leaves when it goes down. */
export const folds = $state<Record<string, boolean>>({});
