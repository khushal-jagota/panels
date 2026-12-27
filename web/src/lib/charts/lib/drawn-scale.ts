/** How much smaller the page draws an element than its layout. The final page of Review can do so. */
export const drawnScale = (element: HTMLElement): number =>
  element.offsetWidth ? element.getBoundingClientRect().width / element.offsetWidth || 1 : 1;
