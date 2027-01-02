/* The iPhone app carries this file too, so test a change there as well. */
/* Runs in the sealed frame of a card, before the HTML of its writer. It cannot reach Regular Staff: it
 * only sends messages, and the page trusts none of them. A design can hold a part with a frame of
 * its own, so in a design this also speaks for the frames inside. */
(() => {
  /** Another version of an app or of the home can know only the old name of a mark. */
  const marked = (name, value = "") => [`[data-regular-staff${name}${value}]`, `[data-panels${name}${value}]`].join(",");
  const markOn = (one, name) => apply(getAttribute, one, [`data-regular-staff${name}`]) ?? apply(getAttribute, one, [`data-panels${name}`]);
  /** Two different words count as none, because an older page around this one checks only the old name. */
  const wordOf = (data) => {
    const { regularStaff, panels } = data ?? {};
    if (regularStaff === undefined) return panels;
    return panels === undefined || panels === regularStaff ? regularStaff : undefined;
  };
  const { apply } = Reflect;
  const { closest, getAttribute, getBoundingClientRect } = Element.prototype;
  const root = document.documentElement;
  // An HTML file that a message or a proposal carries, opened as a page (`sealed_page.ts`), and the
  // address of its home.
  const home = markOn(root, "-file");
  // Without the app around it, nothing can open such a link.
  if (home !== null && parent === top) return;
  const base = document.baseURI;
  // The file of an agent that asks first. The browser follows no link in it, so the app opens each one.
  const isClosed = markOn(root, "-closed") !== null;

  // Only a design holds frames that Regular Staff made. HTML in a part can add frames of its own, and this
  // must not speak for them.
  const isDesign = markOn(root, "-design") !== null;
  const inner = () => (isDesign ? document.querySelectorAll(`iframe:is(${marked("-frame")})`) : []);
  const send = (message) => parent.postMessage(message, "*");
  const style = document.getElementById("regular-staff-theme") ?? document.getElementById("panels-theme");
  let font = null;

  // Only this script can say that a person pressed here, and on which link. It runs first, so it
  // gives the page the one end of a channel before the writer's code starts, and keeps the other
  // end to itself.
  const presses = new MessageChannel();
  const sayPressed = presses.port1.postMessage.bind(presses.port1);
  parent.postMessage({ panels: "start", regularStaff: "start" }, "*", [presses.port2]);
  const started = new WeakSet();
  // This script keeps its own copies, because the HTML after it can replace the originals.
  const getter = (type, name) => {
    const { get } = Object.getOwnPropertyDescriptor(type.prototype, name);
    return (one) => apply(get, one, []);
  };
  const timeOf = getter(Event, "timeStamp");
  const keyOf = getter(KeyboardEvent, "key");
  const metaOf = getter(KeyboardEvent, "metaKey");
  const ctrlOf = getter(KeyboardEvent, "ctrlKey");
  const altOf = getter(KeyboardEvent, "altKey");
  const shiftOf = getter(KeyboardEvent, "shiftKey");
  const repeatOf = getter(KeyboardEvent, "repeat");
  const composingOf = getter(KeyboardEvent, "isComposing");
  // Not every browser has each of these.
  const wheelOf = (name) => (name in WheelEvent.prototype ? getter(WheelEvent, name) : () => undefined);
  const deltaXOf = wheelOf("deltaX");
  const deltaYOf = wheelOf("deltaY");
  const momentumOf = wheelOf("momentum");
  const wheelDeltaXOf = wheelOf("wheelDeltaX");
  const ctrlAtWheel = getter(MouseEvent, "ctrlKey");
  const shiftAtWheel = getter(MouseEvent, "shiftKey");
  const now = performance.now.bind(performance);
  // True only after a press in this document or in a frame in it, and not after one on the page.
  const activation = navigator.userActivation;
  const isPressed = activation
    ? Object.getOwnPropertyDescriptor(UserActivation.prototype, "isActive").get.bind(activation)
    : () => false;

  // Only the app draws and operates microphones. A number identifies the same element
  // across scrolls, reordering and edits, even when several fields share a name.
  const editable = (field) => field.isConnected && !field.closest("[inert]") && !field.matches(":disabled, [readonly]") &&
    (field.type === "textarea" || (field.tagName === "INPUT" && ["text", "search"].includes(field.type)) ||
      (field.isContentEditable && !field.parentElement?.isContentEditable));
  const fields = new Map();
  let nextField = 0;
  let enabled = false;
  let askedForVoice = false;
  let pending = 0;
  let previous = "";
  const scheduleFields = () => { pending ||= requestAnimationFrame(measureFields); };
  const resized = new ResizeObserver(scheduleFields);
  function measureFields() {
    pending = 0;
    const boxes = [];
    if (askedForVoice && !enabled) return;
    for (const [field, info] of fields) {
      if (editable(field)) continue;
      resized.unobserve(field);
      field.style.paddingRight = info.padding;
      fields.delete(field);
    }
    for (const field of document.querySelectorAll("input,textarea,[contenteditable]")) {
      if (!editable(field)) continue;
      if (!enabled) {
        sayPressed({ voiceFields: true });
        askedForVoice = true;
        return;
      }
      if (!fields.has(field)) {
        fields.set(field, { id: ++nextField, padding: field.style.paddingRight });
        resized.observe(field);
        if (parseFloat(getComputedStyle(field).paddingRight) < 44) field.style.paddingRight = "44px";
      }
      const { right, top, width, height } = field.getBoundingClientRect();
      if (!width || !height || getComputedStyle(field).visibility !== "visible") continue;
      const x = right - Math.min(22, width / 2), y = top + Math.min(22, height / 2);
      if (x >= 0 && x < innerWidth && y >= 0 && y < innerHeight && !field.contains(document.elementFromPoint(x, y))) continue;
      boxes.push({ id: fields.get(field).id, x, y, height: Math.min(44, height) });
    }
    const layout = JSON.stringify(boxes);
    if (layout !== previous && enabled) sayPressed({ voiceBoxes: boxes });
    previous = layout;
  }
  addEventListener("DOMContentLoaded", () => {
    new MutationObserver(scheduleFields).observe(root, { subtree: true, childList: true, attributes: true,
      attributeFilter: ["type", "contenteditable", "disabled", "readonly", "inert", "hidden", "class", "style"] });
    scheduleFields();
  });
  // A page must never receive the event itself. Its target is the private port.
  const messageData = getter(MessageEvent, "data");
  presses.port1.addEventListener("message", (event) => {
    const data = messageData(event);
    if (data.voiceEnabled && !enabled) {
      enabled = true;
      resized.observe(root);
      addEventListener("scroll", scheduleFields, true);
      addEventListener("resize", scheduleFields);
      addEventListener("load", scheduleFields, true);
      measureFields();
    }
    if (typeof data.words !== "string" || !data.words) return;
    for (const [field, info] of fields) {
      if (info.id !== data.field || !editable(field)) continue;
      const text = field.isContentEditable ? field.innerText : field.value;
      const words = (text && !/\s$/.test(text) ? " " : "") + data.words;
      if (field.isContentEditable) field.append(words);
      else field.value += words;
      sayPressed({ edited: true });
      field.dispatchEvent(new CustomEvent("input", { bubbles: true, detail: "regularStaffDictation" }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
      break;
    }
  });
  presses.port1.start();

  // A press on a button that names an action: <button data-regular-staff="name">. This only says what was
  // pressed. The page finds the name in its saved actions and decides.
  const targetOf = Event.prototype.composedPath;
  const preventDefault = Event.prototype.preventDefault;
  const detailOf = getter(UIEvent, "detail");
  const wordsOf = getter(HTMLElement, "innerText");
  const typeOf = getter(Node, "nodeType");
  const closestTo = (target, selector) => (target && target !== window && typeOf(target) === 1 ? apply(closest, target, [selector]) : null);
  const buttonOf = (event) => closestTo(apply(targetOf, event, [])[0], marked(""));
  const linkOf = (event) => closestTo(apply(targetOf, event, [])[0], "a[href], area[href]");
  const wordsOn = (button) => { try { return wordsOf(button); } catch { return ""; } };
  const keyOn = (event) => ({ key: keyOf(event), metaKey: metaOf(event), ctrlKey: ctrlOf(event), shiftKey: shiftOf(event), repeat: repeatOf(event) });
  /** ⌘[ and ⌘← go back, and ⌘] and ⌘→ go forward. In a field, the arrows move the caret. */
  const isStep = (event) => {
    if (parent === window || !metaOf(event) || ctrlOf(event) || altOf(event) || shiftOf(event)) return false;
    const key = keyOf(event);
    return key === "[" || key === "]" || ((key === "ArrowLeft" || key === "ArrowRight") &&
      !closestTo(apply(targetOf, event, [])[0], "input, textarea, select, [contenteditable]"));
  };
  /** A key that the card has no use for goes to the page: a click in a card must not turn the keys off. */
  const forThePage = (event) => {
    const key = keyOf(event);
    // In the iPhone app nothing stands around this page, so a key keeps its own use.
    if (parent === window || altOf(event) || composingOf(event)) return false;
    if (isStep(event)) return true;
    const target = apply(targetOf, event, [])[0];
    const field = closestTo(target, "input, textarea, select, audio, video, [contenteditable]");
    if (metaOf(event) || ctrlOf(event)) return key === "Enter" || "k,/o".includes(key.toLowerCase()) || ("iub".includes(key.toLowerCase()) && !field);
    if (field) return false;
    if (key.startsWith("Arrow")) return !shiftOf(event);
    // A button that Tab reached keeps Enter and Space. One that a click left behind does not.
    if (key === "Enter" || key === " ") return !closestTo(target, ":is(button, a[href], summary, [tabindex]):focus-visible");
    return key.length === 1 || key === "PageUp" || key === "PageDown" || key === "Home" || key === "End";
  };
  let downOn = null;
  let downOnLink = null;
  addEventListener("pointerdown", (event) => { if (event.isTrusted) { downOn = buttonOf(event); downOnLink = linkOf(event); } }, true);
  // Enter, Space, a label and a screen reader press without a pointer on this button or link. The
  // HTML can move the focus here by itself, so the page must know.
  const isDirect = (event, pressed, down) => event.isTrusted && detailOf(event) > 0 && pressed === down;

  // The app opens a pressed link. Resolve a file's relative links here, beside the file.
  const absolute = (href) => { try { return new URL(href, base).href; } catch { return href; } };
  addEventListener("click", (event) => {
    const link = event.defaultPrevented ? null : linkOf(event);
    const href = link && apply(getAttribute, link, ["href"]);
    const isInside = link && /^#(?!\/)/.test(href);
    // A closed page follows a link in itself (`stays_here.js`).
    if (!link || (isInside && isClosed)) return;
    event.preventDefault();
    if (isInside) document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView();
    else if (event.isTrusted) sayPressed({ age: now() - timeOf(event), href: home !== null && !href.startsWith("#") ? absolute(href) : href, direct: isDirect(event, link, downOnLink) });
  });

  // Two fingers that move sideways here go back or forward in the app. Whatever can still scroll here keeps them.
  const sideways = (target) => {
    const room = { back: false, forward: false };
    for (let one = closestTo(target, "*"); one; one = one.parentElement) {
      const most = one.scrollWidth - one.clientWidth;
      if (most <= 1) continue;
      const overflow = getComputedStyle(one).overflowX;
      if (overflow !== "auto" && overflow !== "scroll" && (one !== document.scrollingElement || overflow === "hidden")) continue;
      room.back ||= one.scrollLeft > 0;
      room.forward ||= one.scrollLeft < most - 1;
    }
    return room;
  };
  addEventListener("wheel", (event) => {
    if (parent === window || !event.isTrusted || event.defaultPrevented || ctrlAtWheel(event) || shiftAtWheel(event)) return;
    const wheelDeltaX = wheelDeltaXOf(event) ?? 0;
    sayPressed({ scroll: { deltaX: deltaXOf(event), deltaY: deltaYOf(event), age: now() - timeOf(event), momentum: momentumOf(event) === true,
      wheelSteps: wheelDeltaX !== 0 && wheelDeltaX % 120 === 0, room: sideways(apply(targetOf, event, [])[0]) } });
  }, { passive: true });
  if (home !== null) {
    addEventListener("keydown", (event) => {
      if (!event.isTrusted || event.defaultPrevented || !(keyOf(event) === "Escape" ? !closestTo(apply(targetOf, event, [])[0], "input, textarea, select, [contenteditable]") : isStep(event))) return;
      apply(preventDefault, event, []);
      sayPressed(keyOf(event) === "Escape" ? { close: true } : { key: keyOn(event) });
    });
    return;
  }

  addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    const button = buttonOf(event);
    if (!button) return;
    const direct = isDirect(event, button, downOn);
    const { left, top, width, height } = apply(getBoundingClientRect, button, []);
    sayPressed({
      age: now() - timeOf(event), act: markOn(button, ""), value: apply(getAttribute, button, ["value"]) ?? "",
      words: wordsOn(button), direct, at: { left, top, width, height },
    });
    // A link or a form in the button does nothing more.
    apply(preventDefault, event, []);
    event.preventDefault();
  }, true);

  // A press on a picture of the card. The page opens it, because the frame has no room for it.
  const pictureOf = (target) => (closestTo(target, "a[href], button, label, summary") ? null : closestTo(target, `img:is(${marked("-picture")})`));
  const openPicture = (event) => {
    const picture = event.isTrusted && !event.defaultPrevented && pictureOf(apply(targetOf, event, [])[0]);
    if (!picture) return;
    apply(preventDefault, event, []);
    sayPressed({ age: now() - timeOf(event), picture: Number(markOn(picture, "-picture")) });
  };
  addEventListener("click", openPicture);
  addEventListener("keydown", (event) => { if (keyOf(event) === "Enter" || keyOf(event) === " ") openPicture(event); });
  // The same picture can stand in more than one place. Enlarge all copies with one read.
  if (isDesign) {
    const requested = new Set();
    presses.port1.onmessage = (event) => {
      const data = messageData(event);
      if (data.index === undefined) return;
      for (const image of document.querySelectorAll(`img:is(${marked("-preview")}):is(${marked("-picture", `="${data.index}"`)})`)) {
        for (const name of ["data-regular-staff-preview", "data-panels-preview"]) image.removeAttribute(name);
        image.src = data.src;
      }
    };
    addEventListener("DOMContentLoaded", () => {
      const watch = new ResizeObserver((entries) => {
        for (const { target, contentRect } of entries) {
          if (!target.naturalWidth || !contentRect.width) continue;
          // A copy at its intrinsic width can be holding an auto-sized slot open too narrowly.
          if (contentRect.width < target.naturalWidth && contentRect.height < target.naturalHeight &&
              contentRect.width * devicePixelRatio <= target.naturalWidth &&
              contentRect.height * devicePixelRatio <= target.naturalHeight) continue;
          watch.unobserve(target);
          const index = Number(markOn(target, "-picture"));
          if (requested.has(index)) continue;
          requested.add(index);
          sayPressed({ original: index });
        }
      });
      for (const image of document.querySelectorAll(`img:is(${marked("-preview")})`)) {
        if (image.complete) watch.observe(image);
        else image.addEventListener("load", () => watch.observe(image), { once: true });
      }
    });
  }
  addEventListener("DOMContentLoaded", () => {
    for (const picture of document.querySelectorAll(`img:is(${marked("-picture")})`)) {
      if (!pictureOf(picture)) continue;
      picture.tabIndex = 0;
      picture.setAttribute("role", "button");
      picture.setAttribute("aria-label", `Open ${picture.alt || "picture"}`);
    }
  });

  // A submit event alone is not a press. requestSubmit() also makes a trusted
  // submit event. Match it to a real click (including keyboard activation) in
  // this turn, after native validation. This signal can only reveal a draft.
  const submitterOf = getter(SubmitEvent, "submitter");
  const nextTurn = window.setTimeout.bind(window);
  let submitting = null;
  addEventListener("click", (event) => {
    submitting = event.isTrusted ? closestTo(apply(targetOf, event, [])[0], "button:not([name]),button[name=''],input[type=submit]") : null;
    if (submitting) nextTurn(() => { submitting = null; });
  }, true);
  addEventListener("submit", (event) => {
    if (!event.isTrusted || !submitting || submitterOf(event) !== submitting) return;
    submitting = null;
    const form = apply(targetOf, event, [])[0];
    if (closestTo(form, "form[data-answers]:valid")) sayPressed({ age: now() - timeOf(event), review: true });
  }, true);

  // A press on a button of a question. The page sends the answer only if it is the one on this button.
  const textOf = getter(Node, "textContent");
  const { trim } = String.prototype;
  const answerOf = (event) => closestTo(apply(targetOf, event, [])[0], "form[data-answers] button[name]");
  const answerOn = (button) => button && {
    name: apply(getAttribute, button, ["name"]), value: apply(getAttribute, button, ["value"]) || apply(trim, textOf(button), []), words: wordsOn(button),
  };
  let downOnAnswer = null;
  let downAnswer = null;
  addEventListener("pointerdown", (event) => { if (event.isTrusted) downAnswer = answerOn(downOnAnswer = answerOf(event)); }, true);
  addEventListener("click", (event) => {
    const button = answerOf(event);
    if (!button || !isDirect(event, button, downOnAnswer)) return;
    const answer = answerOn(button);
    if (answer.name === downAnswer.name && answer.value === downAnswer.value && answer.words === downAnswer.words) sayPressed({ age: now() - timeOf(event), answer });
  }, true);

  // The height, so that the card has no second scroll. HTML that measures its own window can grow
  // for ever, so the frame stops after 60 changes. A person who uses it starts the count again.
  let last = 0;
  let changes = 0;
  // Only a whole page can have a margin around its body.
  const isPage = markOn(root, "-page") !== null;
  const margins = () => {
    if (!isPage) return 0;
    const { marginTop, marginBottom } = getComputedStyle(document.body);
    return parseFloat(marginTop) + parseFloat(marginBottom);
  };
  // Where the field ends in which a person types, so that the message box does not cover it.
  let fieldEnd = null;
  const sayField = () => {
    const field = document.activeElement;
    const end = field && field !== document.body ? Math.max(0, Math.ceil(field.getBoundingClientRect().bottom)) : 0;
    if (end !== fieldEnd) send({ panels: "field", regularStaff: "field", end: fieldEnd = end });
  };
  for (const type of ["focusin", "focusout", "input", "scroll"]) addEventListener(type, sayField, true);
  const measure = () => {
    if (!document.body) return;
    sayField();
    const height = Math.ceil(Math.max(document.body.getBoundingClientRect().height, document.body.scrollHeight) + margins());
    if (height === last || changes >= 60) return;
    last = height;
    changes += 1;
    send({ panels: "height", regularStaff: "height", height });
  };
  for (const type of ["pointerdown", "keydown", "input"]) addEventListener(type, () => { changes = 0; }, true);
  addEventListener("input", (event) => { if (event.isTrusted) sayPressed({ edited: true }); }, true);
  for (const type of ["pointerdown", "pointerup"])
    addEventListener(type, (event) => { if (event.isTrusted) sayPressed({ age: now() - timeOf(event) }); }, true);
  addEventListener("DOMContentLoaded", () => {
    send({ panels: "ready", regularStaff: "ready" });
    measure();
    new ResizeObserver(measure).observe(document.body);
  });
  addEventListener("load", measure);

  addEventListener("message", ({ source, data, ports }) => {
    const about = wordOf(data);
    if (!about) return;
    if (source === parent) {
      if (about === "theme") style.textContent = data.css;
      if (about === "font") {
        font = data;
        document.fonts.add(new FontFace("Inter", data.bytes, { weight: "100 900" }));
      }
      // Kept answers go to the one frame that asked for them.
      if (about === "fill") inner()[data.part - 1]?.contentWindow.postMessage({ ...data, part: undefined }, "*");
      else for (const frame of inner()) frame.contentWindow.postMessage(data, "*");
      return;
    }
    const frame = [...inner()].find((one) => one.contentWindow === source);
    if (!frame) return;
    if (about === "height") frame.style.height = `${Math.min(data.height, 20000)}px`;
    if (about === "answers") send({ ...data, part: [...inner()].indexOf(frame) + 1 });
    if (about === "ready" && font) source.postMessage(font, "*");
    if (about === "start" && ports[0] && !started.has(source)) {
      started.add(source);
      ports[0].onmessage = ({ data: press }) => {
        if (press.edited) return;
        if (press.scroll) sayPressed({ scroll: press.scroll });
        else if (press.close) sayPressed({ close: true });
        else if (press.hold) sayPressed({ hold: press.hold });
        else if (press.key) { if (isPressed()) sayPressed({ key: press.key }); }
        else if (isPressed()) sayPressed({ age: press.age, href: press.href, direct: press.direct === true });
      };
    }
  });

  addEventListener("submit", (event) => event.preventDefault());
  // While ⌘ or Ctrl is held, the page shows its keys, so it hears the start and the end of the hold.
  for (const type of ["keydown", "keyup"]) addEventListener(type, (event) => {
    if (event.isTrusted && !repeatOf(event) && (keyOf(event) === "Meta" || keyOf(event) === "Control")) sayPressed({ hold: { key: keyOf(event), type } });
  });
  addEventListener("keydown", (event) => {
    if (event.isTrusted && keyOf(event) === "Escape" && !event.defaultPrevented) sayPressed({ close: true });
    else if (event.isTrusted && !event.defaultPrevented && forThePage(event)) {
      apply(preventDefault, event, []);
      sayPressed({ key: keyOn(event) });
    }
  });

  // Fill each slider up to its knob, and put the marks of its datalist where its scale has them.
  addEventListener("DOMContentLoaded", () => {
    const sliders = () => document.querySelectorAll("input[type=range]");
    const share = (slider, value) => {
      const low = +(slider.min || 0);
      const high = +(slider.max || 100);
      return high > low ? (value - low) / (high - low) : 0;
    };
    let asked = 0;
    const paint = () => {
      asked = 0;
      for (const slider of sliders()) {
        slider.style.setProperty("--at", share(slider, slider.value));
        const marks = slider.nextElementSibling;
        if (marks?.className !== "regular-staff-marks") continue;
        marks.style.width = `${slider.offsetWidth}px`;
        marks.style.marginLeft = getComputedStyle(slider).marginLeft;
      }
    };
    const ask = () => { asked ||= requestAnimationFrame(paint); };
    for (const slider of sliders()) {
      if (!slider.list?.options.length) continue;
      const marks = document.createElement("div");
      marks.className = "regular-staff-marks";
      for (const option of slider.list.options) {
        const mark = document.createElement("span");
        mark.textContent = option.label || option.value;
        mark.style.left = `calc(10px + (100% - 20px) * ${share(slider, option.value)})`;
        marks.append(mark);
      }
      slider.after(marks);
    }
    paint();
    for (const type of ["input", "change", "click", "keyup", "resize"]) addEventListener(type, ask);
  });
})();
