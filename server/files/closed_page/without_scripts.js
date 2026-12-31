/* Runs in the frame of a page whose own scripts do not run. It builds the page from its HTML and
 * leaves out each element that opens a connection or a second page by itself. The elements go in
 * as they are and are never written as text again, so nothing can come back. */
(() => {
  const { body, head, documentElement: root, currentScript } = document;
  const page = new DOMParser().parseFromString(body.getAttribute("data-page"), "text/html");
  body.removeAttribute("data-page");
  currentScript.remove();
  const all = (selector) => [...page.querySelectorAll(selector)];
  if (all("script").some(({ type }) => !type || /javascript|module/i.test(type))) parent.postMessage({ panels: "has-scripts", regularStaff: "has-scripts" }, "*");
  for (const one of all("noscript")) one.replaceWith(...one.childNodes);
  for (const one of all("script, iframe, frame, object, embed, base, meta[http-equiv]")) one.remove();
  for (const one of all("link")) {
    if (/\bstylesheet\b/i.test(one.rel) && /^data:text\/css/i.test(one.getAttribute("href") ?? "")) one.rel = "stylesheet";
    else one.remove();
  }
  // A playlist is a list of addresses, and a player loads them by itself.
  for (const one of all("video, audio, source")) {
    if (/^(?:https?|regularstaff|panels):\/\/[^/]+\/files\/page-films\/[a-f0-9-]{36}\/[a-f0-9-]{36}(?:#.*)?$/.test(one.getAttribute("src") ?? "")) continue;
    if (!/^data:(?:audio|video)\/(?!mpegurl|x-mpegurl)/i.test(one.getAttribute("src") ?? "")) one.removeAttribute("src");
  }
  for (const [from, to] of [[page.documentElement, root], [page.body, body]])
    for (const { name, value } of from.attributes) if (!/^data-(?:regular-staff|panels)/.test(name)) to.setAttribute(name, value);
  head.append(...page.head.childNodes);
  body.append(...page.body.childNodes);
})();
