/* Runs in the sealed final page of Review, after insideFrame.js and before the HTML of The Boss. It
 * gives the page its live facts, and says where the message box stands and how high the page is. */
(() => {
  const LABELS = { "review-new": "Review new", "review-skipped": "Review skipped" };
  const BUTTONS = Object.keys(LABELS);
  /** A page can draw its buttons after its first facts. */
  const CHECK_MS = 600;
  const send = (message) => parent.postMessage(message, "*");

  // A page that The Boss made before has the old name of a mark.
  const named = (name) => document.querySelectorAll(`[data-regular-staff="${name}"],[data-panels="${name}"]`);
  /** Two different words count as none, because an older page around this one checks only the old name. */
  const wordOf = (data) => {
    const { regularStaff, panels } = data ?? {};
    if (regularStaff === undefined) return panels;
    return panels === undefined || panels === regularStaff ? regularStaff : undefined;
  };
  const nameOf = (place) => place.dataset.regularStaff ?? place.dataset.panels;
  const text = (name, value) => { for (const one of document.querySelectorAll(`[data-regular-staff-text="${name}"],[data-panels-text="${name}"]`)) one.textContent = value; };
  let checking;
  function check() {
    clearTimeout(checking);
    checking = setTimeout(() => grown || send({ panels: "missing", regularStaff: "missing", names: BUTTONS.filter((name) => ![...named(name)].some((one) => stands(name, one))) }), CHECK_MS);
  }
  /** What Regular Staff says about the size of each chart. The page can draw its places again at any time. */
  const sizes = new Map();
  const places = () => [...document.querySelectorAll(["chart", "figure"].flatMap((name) => [`[data-regular-staff="${name}"]`, `[data-panels="${name}"]`]).join(","))];
  function keep(place) {
    const figure = nameOf(place) === "figure";
    // A figure stands on the line of the words around it, and an empty place has no line.
    if (figure && !place.firstChild) place.append("\u200b");
    const size = sizes.get(place.dataset.chart);
    if (!size) return;
    const [name, value] = figure ? ["width", `${size.width}px`] : ["min-height", `${size.height}px`];
    if (place.style.getPropertyValue(name) !== value) place.style.setProperty(name, value, "important");
  }
  let faces = new Map();
  addEventListener("message", ({ source, data }) => {
    if (source !== parent) return;
    const about = wordOf(data);
    if (about === "theme") ask();
    if (about === "message") grow(data);
    if (about === "chart") {
      sizes.set(data.id, data);
      ask();
      // A check while the page still gets its fit would miss a button.
      check();
    }
    if (about !== "facts") return;
    // Only changed pictures cross the frame. The page always gets the full staff list.
    const staff = data.facts.staff.map(one => ({ ...one, face: one.face ?? faces.get(one.id) ?? "" }));
    const facts = { ...data.facts, staff };
    faces = new Map(facts.staff.map(({ id, face }) => [id, face]));
    for (const name of ["new", "skipped", "total", "working"]) text(name, facts[name]);
    for (const one of named("review-new")) one.disabled = !facts.new;
    for (const one of named("review-skipped")) one.disabled = !facts.skipped;
    dispatchEvent(new CustomEvent("review", { detail: facts }));
    ask();
    check();
  });
  /** A person can see the button, press it and read what it does. */
  function stands(name, button) {
    const { left, top, right, bottom } = button.getBoundingClientRect();
    if (left < -1 || top < -1 || right > innerWidth + 1 || bottom > innerHeight + 1) return false;
    if (!button.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const over = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return button.contains(over) && button.innerText.replace(/\s+/g, " ").toLowerCase().includes(LABELS[name].toLowerCase());
  }

  /** The height that the page needs. A body as high as its window cannot say it, and a row in it can
   *  be lower than its content. */
  function needed() {
    const root = document.documentElement;
    root.dataset.measured = "";
    const height = Math.max(document.body.scrollHeight, document.body.getBoundingClientRect().height, root.scrollHeight === innerHeight ? 0 : root.scrollHeight);
    delete root.dataset.measured;
    return height;
  }

  let originalMargin;
  let grown = false;
  function grow({ height, above, grown: expanded }) {
    grown = expanded;
    const [box] = named("message");
    if (!box) return;
    // The recipient sits above the composer.
    if (above || originalMargin !== undefined) {
      originalMargin ??= box.style.marginTop;
      box.style.marginTop = originalMargin;
      if (above) box.style.marginTop = `${parseFloat(getComputedStyle(box).marginTop) + above}px`;
    }
    box.style.setProperty("--message-height", `${height}px`);
    ask();
  }
  let asked = false;
  let last = "";
  function ask() {
    if (asked || !document.body) return;
    asked = true;
    requestAnimationFrame(() => {
      asked = false;
      const [box] = named("message");
      let message = null;
      if (box) {
        const { left, top, width, height } = box.getBoundingClientRect();
        message = { left, top, width, height };
      }
      const all = places();
      // One place moves the next, so all of them get their size before the first is read.
      all.forEach(keep);
      const charts = all.flatMap((place) => {
        const { left, top, width, height } = place.getBoundingClientRect();
        const style = getComputedStyle(place);
        // chartPlaces.ts reads these in the same order.
        const look = [style.color, style.fontFamily, style.fontSize, style.fontStyle, style.fontWeight, style.letterSpacing];
        return width && height || place.checkVisibility() ? [{ id: place.dataset.chart, figure: nameOf(place) === "figure", left, top, width, height, look }] : [];
      });
      const layout = { panels: "layout", regularStaff: "layout", window: innerHeight, height: needed(), message, charts, fonts: document.fonts.size };
      const now = JSON.stringify(layout);
      if (now === last) return;
      send({ ...layout, first: !last });
      last = now;
    });
  }
  addEventListener("DOMContentLoaded", () => {
    new ResizeObserver(ask).observe(document.body);
    new MutationObserver(ask).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    ask();
  });
  for (const type of ["load", "resize", "transitionend", "animationend"]) addEventListener(type, ask, true);
})();
