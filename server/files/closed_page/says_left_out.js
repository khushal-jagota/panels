/* The browser refused something that the page asked for, so the page around this one says so. */
addEventListener("securitypolicyviolation", () => parent.postMessage({ panels: "left-out" }, "*"));
// A closed page makes no calls.
for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"])
  Object.defineProperty(globalThis, name, { configurable: true, get: () => { parent.postMessage({ panels: "left-out" }, "*"); }, set: (value) => { Object.defineProperty(globalThis, name, { value, writable: true }); } });
addEventListener("load", () => parent.postMessage({ panels: "here" }, "*"));
// The browser would leave the page to send a form. The page can still read it itself.
addEventListener("submit", (event) => event.preventDefault());
