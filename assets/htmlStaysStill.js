/* Runs in a sealed frame, before the HTML of its writer. A script in a frame can scroll the page
 * around it. Until a person presses in the frame, HTML scrolls only itself. */
(() => {
  const { apply } = Reflect;
  const activation = navigator.userActivation;
  const isPressed = () => activation?.isActive ?? false;
  const replace = (type, name, make) => {
    const original = type && Object.hasOwn(type.prototype, name) && type.prototype[name];
    if (original) type.prototype[name] = make(original);
  };
  const scrollInside = (element, onlyIfUnseen) => {
    for (let box = element.parentElement; box; box = box.parentElement) {
      const isPage = box === document.scrollingElement;
      if (box.scrollHeight <= box.clientHeight || !(isPage || /auto|scroll/.test(getComputedStyle(box).overflowY))) continue;
      const { top, bottom } = element.getBoundingClientRect();
      const start = isPage ? 0 : box.getBoundingClientRect().top;
      if (!onlyIfUnseen || top < start || bottom > start + box.clientHeight) box.scrollTop += top - start;
    }
  };
  for (const type of [HTMLElement, SVGElement, window.MathMLElement]) {
    replace(type, "focus", (focus) => function (options) {
      if (isPressed()) return apply(focus, this, [options]);
      apply(focus, this, [{ ...options, preventScroll: true }]);
      if (!options?.preventScroll) scrollInside(this, true);
    });
  }
  for (const name of ["scrollIntoView", "scrollIntoViewIfNeeded"]) {
    replace(Element, name, (scroll) => function (...options) {
      if (isPressed()) return apply(scroll, this, options);
      scrollInside(this, name !== "scrollIntoView");
    });
  }
  // A failed check moves the focus to the field, which scrolls.
  for (const type of [HTMLFormElement, HTMLInputElement, HTMLSelectElement, HTMLTextAreaElement, HTMLButtonElement]) {
    replace(type, "reportValidity", (report) => function () { return isPressed() ? apply(report, this, []) : this.checkValidity(); });
  }
  replace(HTMLFormElement, "requestSubmit", (submit) => function (...options) {
    if (isPressed() || this.noValidate || this.checkValidity()) apply(submit, this, options);
  });
  replace(HTMLDialogElement, "show", (show) => function () { if (isPressed()) apply(show, this, []); else this.setAttribute("open", ""); });
  const { find } = window;
  if (find) window.find = (...options) => isPressed() && apply(find, window, options);
})();
