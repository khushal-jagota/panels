/* Runs in the frame first. The page around it says so when something of the page did not work. */
(() => {
  const leftOut = () => { parent.postMessage({ panels: "left-out", regularStaff: "left-out" }, "*"); };
  addEventListener("securitypolicyviolation", leftOut);
  // A script of the page stopped. A notice of the browser has no error.
  addEventListener("error", ({ error }) => { if (error) leftOut(); });
  addEventListener("unhandledrejection", leftOut);
  // The line speaks for a picture that did not load, so its place shows no broken sign.
  const seen = ({ target, type }) => {
    if (!(target instanceof HTMLImageElement)) return;
    if (type === "error") target.style.setProperty("display", "none", "important");
    else target.style.removeProperty("display");
  };
  addEventListener("error", seen, true);
  addEventListener("load", seen, true);
  addEventListener("load", () => parent.postMessage({ panels: "here", regularStaff: "here" }, "*"));

  // A closed page makes no calls.
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"])
    Object.defineProperty(globalThis, name, { configurable: true, get: leftOut, set: (value) => { Object.defineProperty(globalThis, name, { value, writable: true }); } });

  // A page without an origin has no storage, so it gets one that lives as long as the page.
  const storage = () => {
    const kept = new Map();
    const own = {
      getItem: (name) => kept.get(String(name)) ?? null,
      setItem: (name, value) => { kept.set(String(name), String(value)); },
      removeItem: (name) => { kept.delete(String(name)); },
      clear: () => kept.clear(),
      key: (at) => [...kept.keys()][at] ?? null,
    };
    return new Proxy(own, {
      get: (_, name) => (name === "length" ? kept.size : Reflect.get(own, name) ?? kept.get(name)),
      set: (_, name, value) => { own.setItem(name, value); return true; },
      has: (_, name) => name in own || kept.has(name),
      deleteProperty: (_, name) => { own.removeItem(name); return true; },
      ownKeys: () => [...kept.keys()],
      getOwnPropertyDescriptor: (_, name) => (kept.has(name) ? { value: kept.get(name), writable: true, enumerable: true, configurable: true } : undefined),
    });
  };
  for (const name of ["localStorage", "sessionStorage"]) Object.defineProperty(globalThis, name, { configurable: true, value: storage() });
  const cookies = new Map();
  Object.defineProperty(document, "cookie", {
    configurable: true,
    get: () => [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
    set: (text) => {
      const [pair, ...rules] = String(text).split(";").map((one) => one.trim());
      const at = pair.indexOf("=");
      const name = pair.slice(0, Math.max(at, 0));
      const ends = Object.fromEntries(rules.map((rule) => rule.split("=")).map(([key, value]) => [key.toLowerCase(), value]));
      if (Number(ends["max-age"] ?? 1) <= 0 || Date.parse(ends.expires) <= Date.now()) cookies.delete(name);
      else cookies.set(name, pair.slice(at + 1));
    },
  });
})();
