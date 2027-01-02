/* The iPhone app carries this file too, so test a change there as well. */
/* Runs in a page of an agent. It reads each form that has `data-answers`, and tells the page around
 * it what the person chose and wrote. The page around it keeps the answers and gives them back when
 * the page opens again. On the iPhone a page has nothing around it, so it tells itself. */
(() => {
  if (globalThis.regularStaffAnswers) return;
  globalThis.regularStaffAnswers = true;
  /** Two different words count as none, because an older page around this one checks only the old name. */
  const wordOf = (data) => {
    const { regularStaff, panels } = data ?? {};
    if (regularStaff === undefined) return panels;
    return panels === undefined || panels === regularStaff ? regularStaff : undefined;
  };
  const isButton = (one) => one.tagName === "BUTTON";
  const isTick = (one) => one.type === "checkbox" || one.type === "radio";
  const controls = () => [...document.querySelectorAll("form[data-answers]")].flatMap((form) => [...form.elements])
    .filter((one) => one.name && !["FIELDSET", "OUTPUT", "OBJECT"].includes(one.tagName) && !["file", "password", "submit", "reset", "image", "button"].includes(isButton(one) ? "" : one.type));
  const valuesOf = (one) => {
    if (isButton(one)) return one.getAttribute("aria-pressed") === "true" ? [one.value || one.textContent.trim()] : [];
    if (isTick(one)) return one.checked ? [one.hasAttribute("value") ? one.value : "Yes"] : [];
    return one.multiple && one.selectedOptions ? [...one.selectedOptions].map((option) => option.value) : [one.value];
  };
  // Only edits and kept answers supply values. Native range and color inputs always have a value.
  const answers = new WeakMap();
  const read = () => {
    const fields = new Map();
    for (const one of controls()) fields.set(one.name, [...(fields.get(one.name) ?? []), ...(answers.get(one) ?? [])]);
    return [...fields];
  };

  /** Tells one version of the questions from the next, because the answers to old ones must go. */
  const formOf = () => {
    const shown = [...document.querySelectorAll("form[data-answers]")].map((form) => [form.textContent,
      [...form.querySelectorAll("img")].map((one) => one.getAttribute("src"))]);
    const asked = controls().map((one) => [one.name, one.type, isButton(one) || isTick(one) ? one.value : one.placeholder]);
    let sum = 0;
    for (const letter of JSON.stringify([shown, asked])) sum = (Math.imul(sum, 31) + letter.codePointAt(0)) | 0;
    return sum;
  };
  const hiddenNames = () => {
    const seen = new Set(controls().filter((one) => one.type !== "hidden").map((one) => one.name));
    return [...new Set(controls().map((one) => one.name))].filter((name) => !seen.has(name));
  };

  /** "asked" waits for the kept answers, so the first state of the page cannot replace them. */
  let state = "new";
  let initial = [];
  let form = 0;
  let last = "";
  /** The fields that the person used before the kept answers came. An own control of the page can have no name. */
  const used = new Set();
  const say = (first) => {
    const fields = read();
    const text = JSON.stringify(fields);
    if (!first && text === last) return;
    last = text;
    parent.postMessage({ panels: "answers", regularStaff: "answers", first, title: document.title, fields, initial, form, hidden: hiddenNames() }, "*");
  };
  /** The ring of a chosen button must be seen on the fill that the page gives it. */
  const seen = new WeakSet();
  const markOwnFills = (buttons) => {
    const fresh = buttons.filter((one) => !seen.has(one));
    if (!fresh.length) return;
    const probe = document.body.appendChild(document.createElement("i"));
    const ours = ["--fill", "--button-primary-fill"].map((name) => {
      probe.style.backgroundColor = `var(${name})`;
      return getComputedStyle(probe).backgroundColor;
    });
    probe.remove();
    for (const one of fresh) {
      seen.add(one);
      one.toggleAttribute("data-regular-staff-own-fill", !ours.includes(getComputedStyle(one).backgroundColor));
    }
  };
  const blank = (one) => {
    if (isButton(one)) {
      if (one.getAttribute("aria-pressed") !== "false") one.setAttribute("aria-pressed", "false");
    } else if (isTick(one)) one.checked = false;
    else if (one.options) one.selectedIndex = -1;
    else if (one.type !== "range" && one.type !== "color" && one.value) one.value = "";
  };
  // A property assignment such as input.value = text fires no event and changes
  // no attribute. Listen only on controls of a form the User has started editing.
  const observed = new WeakSet();
  const watchWrites = (field, keys) => {
    if (observed.has(field) || !Object.isExtensible(field)) return;
    observed.add(field);
    for (const key of keys) {
      const property = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), key);
      if (!property?.set || Object.hasOwn(field, key)) continue;
      Object.defineProperty(field, key, {
        ...property,
        set(value) {
          property.set.call(this, value);
          later();
        },
      });
    }
  };
  const lastValues = new WeakMap();
  const readChanges = (found) => {
    for (const one of found) {
      const values = lastValues.get(one.form);
      if (!values) continue;
      if (one.options) {
        watchWrites(one, ["value", "selectedIndex"]);
        for (const option of one.options) watchWrites(option, ["selected"]);
      } else if (!isButton(one) && one.type !== "hidden") {
        watchWrites(one, isTick(one) ? ["checked", "value"] : ["value", "valueAsNumber", "valueAsDate"]);
      }
      const current = valuesOf(one);
      const comparable = JSON.stringify(current);
      if (values.get(one) === comparable) continue;
      values.set(one, comparable);
      answers.set(one, current);
      used.add(one.name);
    }
  };
  const look = () => {
    const found = controls();
    markOwnFills(found.filter(isButton));
    for (const one of found) if (isButton(one)) {
      // A submit button would act on Enter in a text box.
      if (one.type !== "button") one.type = "button";
    }
    if (state === "locked") lock(found);
    else readChanges(found);
    for (const one of found) {
      if (!lastValues.has(one.form) && !answers.has(one) && one.type !== "hidden") blank(one);
      if (one.type === "range" || one.type === "color") one.toggleAttribute("data-unanswered", !answers.has(one));
    }
    if (state === "locked" || state === "asked" || (!found.length && !document.querySelector("form[data-answers]"))) return;
    if (state === "open") return say(false);
    state = "asked";
    initial = read().map(([name]) => [name, []]);
    form = formOf();
    say(true);
  };
  const fill = (fields, changed = [], notify = true) => {
    const kept = new Map(fields);
    for (const one of controls()) {
      if (changed.includes(one.name)) continue;
      const values = kept.get(one.name);
      if (!values) continue;
      const before = JSON.stringify(valuesOf(one));
      // Writing even the same attribute can make the page rebuild its fields.
      if (isButton(one)) {
        const pressed = String(values.includes(one.value || one.textContent.trim()));
        if (one.getAttribute("aria-pressed") !== pressed) one.setAttribute("aria-pressed", pressed);
      } else if (isTick(one)) {
        const checked = values.includes(one.hasAttribute("value") ? one.value : "Yes");
        if (one.checked !== checked) one.checked = checked;
      } else if (one.multiple && one.options) {
        for (const option of one.options) {
          const selected = values.includes(option.value);
          if (option.selected !== selected) option.selected = selected;
        }
      } else if (values.length) {
        if (one.value !== values[0]) one.value = values[0];
        kept.set(one.name, values.slice(1));
      }
      if (values.length) answers.set(one, valuesOf(one));
      else {
        answers.delete(one);
        blank(one);
      }
      if (!notify || JSON.stringify(valuesOf(one)) === before) continue;
      for (const type of ["input", "change"]) one.dispatchEvent(new Event(type, { bubbles: true }));
    }
  };

  /** The page has its one answer: its forms show it and take no other. */
  let answer = [];
  let shown = [];
  /** A control can stand outside its form. */
  const setInert = (inert) => { for (const one of [...document.querySelectorAll("form[data-answers]"), ...controls()]) if (one.inert !== inert) one.inert = inert; };
  const lock = (found) => {
    setInert(true);
    const sameCount = found.length === shown.length;
    if (sameCount && found.every((one, index) => one === shown[index])) return;
    // An input handler can replace the field on every fill. Restore replacements silently.
    shown = found;
    fill(answer, [], !sameCount);
  };

  let waiting = 0;
  const later = () => { waiting ||= setTimeout(() => { waiting = 0; look(); }); };
  addEventListener("message", ({ source, data }) => {
    if (source !== parent || wordOf(data) !== "fill" || data.part) return;
    if (data.lock) {
      state = "locked";
      answer = data.fields;
      for (const one of controls()) answers.delete(one);
      shown = [];
      return look();
    }
    if (data.lock === false && state === "locked") {
      shown = [];
      setInert(false);
      state = "asked";
    }
    if (state !== "asked") return;
    state = "open";
    if (data.fields) {
      readChanges(controls());
      fill(data.fields, [...used]);
    }
    // A kept answer can have no place in the page. What the page holds now is what counts.
    last = "";
    look();
  });
  // A script of the page can mark the button before this one does. So look at it before the page hears the press.
  const wasPressed = new WeakMap();
  addEventListener("click", (event) => {
    const button = event.target.closest?.("button[name]");
    // A scripted click on a checkbox or radio also produces native input and change events.
    if (!event.isTrusted && isTick(event.target) && event.target.form?.hasAttribute("data-answers") && !lastValues.has(event.target.form)) event.preventDefault();
    if (button) wasPressed.set(event, button.getAttribute("aria-pressed") === "true");
  }, true);
  addEventListener("click", (event) => {
    const button = event.target.closest?.("button[name]");
    if (!button?.form?.hasAttribute("data-answers") || event.defaultPrevented) return;
    if (!event.isTrusted && !lastValues.has(button.form) && !wasPressed.get(event)) return;
    const press = !wasPressed.get(event);
    for (const one of button.form.elements) if (isButton(one) && one.name === button.name) {
      one.setAttribute("aria-pressed", String(press && one === button));
      answers.set(one, valuesOf(one));
    }
    used.add(button.name);
  });
  // The page sends the form nowhere.
  addEventListener("submit", (event) => { if (event.target.hasAttribute?.("data-answers")) { event.preventDefault(); later(); } }, true);
  // Custom controls can write long after a gesture. Remember what was already there
  // before the first interaction with each form, including defaults set by scripts.
  for (const type of ["pointerdown", "keydown", "click", "input", "change"]) {
    addEventListener(type, (event) => {
      if (!event.isTrusted || state === "locked" || event.key === "Tab") return;
      const form = event.target.form ?? event.target.closest?.("form[data-answers]");
      if (!form?.hasAttribute("data-answers") || lastValues.has(form)) return;
      const values = new WeakMap();
      for (const field of controls()) if (field.form === form) values.set(field, JSON.stringify(valuesOf(field)));
      lastValues.set(form, values);
      later();
    }, true);
  }
  for (const type of ["click", "input", "change"]) {
    addEventListener(type, (event) => {
      const one = event.target;
      if (state !== "locked" && one.form?.hasAttribute("data-answers") && one.name &&
          type !== "click" && (event.isTrusted || event.detail === "regularStaffDictation")) {
        if (one.type === "radio") for (const other of one.form.elements) {
          if (other.type === "radio" && other.name === one.name) answers.delete(other);
        }
        answers.set(one, valuesOf(one));
        used.add(one.name);
      }
      later();
    });
  }
  const start = () => {
    // The User must see what is chosen, also when the page gives its buttons a look of their own.
    const chosen = document.createElement("style");
    chosen.textContent = `@layer regular-staff {
      form[data-answers] button[aria-pressed="true"] { outline:2px solid; outline-offset:-2px }
      input[data-unanswered]::-webkit-slider-thumb { opacity:0 }
      input[data-unanswered]::-moz-range-thumb { opacity:0 }
      input[data-unanswered]::-webkit-color-swatch { opacity:0 }
      input[data-unanswered]::-moz-color-swatch { opacity:0 }
    }`;
    document.head.append(chosen);
    // A script of the page can set a hidden field, which gives no event.
    new MutationObserver(later).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["value", "checked", "selected", "aria-pressed", "name", "data-answers"] });
    look();
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", start);
  else start();
})();
