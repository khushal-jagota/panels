export const blockScroll = $state<{request: {holder: string; blockId: string} | null}>({request: null});

export function requestBlockScroll(holder: string, blockId: string): void {
  blockScroll.request = {holder, blockId};
}

export { scrollToBlock } from "../pageMove/arrival";
