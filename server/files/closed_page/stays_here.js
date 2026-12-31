/* Runs in the frame before the page. The page stays where it is, so this script handles each press on
 * a link or a form in place of the browser. It keeps its own copies of what it calls. */
(() => {
  const { apply } = Reflect;
  const { defineProperty } = Object;
  const { composedPath, preventDefault } = Event.prototype;
  const { matches, getAttribute } = Element.prototype;
  const { add, has } = WeakSet.prototype;
  const getter = (type, name) => {
    const { get } = Object.getOwnPropertyDescriptor(type.prototype, name);
    return (one) => apply(get, one, []);
  };
  const typeOf = getter(Node, "nodeType");
  const altOf = getter(MouseEvent, "altKey");
  const eventType = getter(Event, "type");
  const targetOf = getter(Event, "target");
  const submitterOf = getter(SubmitEvent, "submitter");
  const later = setTimeout.bind(window);
  const say = parent.postMessage.bind(parent);
  const leftOut = () => say({ panels: "left-out", regularStaff: "left-out" }, "*");
  const isElement = (one, selector) => one !== window && typeOf(one) === 1 && apply(matches, one, [selector]);

  /** The events that the page cancelled. The browser counts each event here as cancelled already. */
  const cancelled = new WeakSet();
  const asks = new WeakSet();
  const cancel = (event) => { apply(add, cancelled, [event]); };
  const isCancelled = (event) => apply(has, cancelled, [event]);
  function take(event, path) {
    apply(preventDefault, event, []);
    defineProperty(event, "defaultPrevented", { configurable: true, get: () => isCancelled(event) });
    defineProperty(event, "preventDefault", { configurable: true, value: () => cancel(event) });
    defineProperty(event, "returnValue", { configurable: true, get: () => !isCancelled(event), set: (value) => { if (!value) cancel(event); } });
    // `onclick="return false"` cancels too.
    const name = `on${eventType(event)}`;
    for (let i = 0; i < path.length; i += 1) {
      const handler = path[i][name];
      if (typeof handler !== "function" || apply(has, asks, [handler])) continue;
      const asked = function (one) {
        const answer = apply(handler, this, [one]);
        if (answer === false) cancel(one);
        return answer;
      };
      apply(add, asks, [asked]);
      path[i][name] = asked;
    }
  }

  const inApp = parent !== top;
  function jump(href) {
    if (location.hash !== (href === "#" ? "" : href)) location.hash = href;
    else (href === "#" ? document.documentElement : document.getElementById(decodeURIComponent(href.slice(1))))?.scrollIntoView();
  }
  function press(event) {
    const path = apply(composedPath, event, []);
    const isOther = eventType(event) === "auxclick";
    let link = null;
    for (let i = 0; i < path.length && !link; i += 1) if (isElement(path[i], "a, area")) link = path[i];
    // A press with Alt or another button does nothing.
    if (link || isOther || (event.isTrusted && altOf(event))) take(event, path);
    if (!link || isOther) return;
    later(() => {
      const href = apply(getAttribute, link, ["href"]);
      if (href === null || isCancelled(event)) return;
      // The app opens each other link (`insideFrame.js`).
      if (href[0] === "#" && !(inApp && href[1] === "/")) jump(href);
      else if (!inApp) leftOut();
    });
  }
  function submit(event) {
    if (!event.isTrusted) return;
    const submitter = submitterOf(event);
    const isDialog = submitter && apply(matches, submitter, ["[formmethod]"])
      ? apply(matches, submitter, ["[formmethod=dialog i]"])
      : apply(matches, targetOf(event), ["[method=dialog i]"]);
    if (isDialog) return;
    take(event, apply(composedPath, event, []));
    later(() => { if (!isCancelled(event)) leftOut(); });
  }

  for (const type of ["click", "auxclick"]) addEventListener(type, press, true);
  addEventListener("submit", submit, true);
})();
