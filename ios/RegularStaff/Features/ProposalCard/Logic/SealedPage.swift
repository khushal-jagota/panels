import Foundation

/// The sealed page has no login, no storage, no address, and no way to the home. The page inside
/// is the one that the web card makes (`web/src/lib/proposalCard/frame.ts`), with the same script
/// and styles.
struct SealedPage: Sendable {
    static let seal = "allow-scripts allow-forms"
    /// HTML on a card loads only from https, and it sends no form.
    static let policy = "default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src https: wss: data: blob:; form-action 'none'"
    static let heightLimit = 20_000.0
    /// The page of an agent that asks first. It loads nothing, and only the app's own scripts run in it.
    static func closedPolicy(_ nonce: String) -> String {
        "default-src data: blob:; style-src 'unsafe-inline' data: blob:; script-src 'nonce-\(nonce)'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
    }

    /// A whole page in a text keeps the look that its writer saw when it opened alone.
    enum Holds: Sendable { case part, design, page }
    private static let wholePageCSS = "body{display:flow-root}"

    static func isWholePage(_ html: String) -> Bool {
        html.prefix(20_000).range(of: #"^\s*(?:<!--(?:(?!-->)[\s\S])*-->\s*)*<(?:!doctype|html)\b"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// The color names are the ones that the guide gives a writer.
    struct Theme: Equatable, Sendable {
        let isDark: Bool
        let colors: [String: String]
        var parts: [String: String] = [:]

        /// Like frame.ts, give a whole page only the named colors. A part also needs the tokens its styles use.
        static func read(tokens: String, names: [String: String], parts: String) -> (light: Self, dark: Self) {
            let source = tokens.replacing(/(?s)\/\*.*?\*\//, with: "")
            let used = Set(parts.matches(of: /var\(--([\w-]+)/).map { String($0.1) })
                .subtracting(names.keys).subtracting(["at"])
            func theme(dark: Bool) -> Self {
                var values: [String: String] = [:]
                for rule in source.matches(of: /(?m)^:root(\[data-theme="light"\])? \{([^}]*)\}/) {
                    if dark && rule.1 != nil { continue }
                    for declaration in rule.2.matches(of: /(--[\w-]+):\s*([^;]+);/) {
                        values[String(declaration.1)] = String(declaration.2)
                    }
                }
                func value(_ name: String) -> String {
                    (values[name] ?? "").replacing(/var\((--[\w-]+)\)/) { value(String($0.1)) }
                }
                var colors = names.mapValues(value)
                // A phone keeps :hover on a tapped link.
                colors["link-hover"] = "transparent"
                colors["link-hover-ink"] = colors["link"]
                return Self(isDark: dark, colors: colors, parts: Dictionary(uniqueKeysWithValues: used.map { ($0, value("--" + $0)) }))
            }
            return (theme(dark: false), theme(dark: true))
        }

        var scheme: String { isDark ? "dark" : "light" }
        func css(wholePage: Bool = false) -> String {
            let given = wholePage ? colors : colors.merging(parts) { color, _ in color }
            let names = given.sorted { $0.key < $1.key }.map { "--\($0.key):\($0.value);" }.joined()
            return "@layer regular-staff{:root{\(wholePage ? "" : "color-scheme:\(scheme)!important;")--regular-staff-knob:\(isDark ? "var(--strong)" : "#fff");\(names)}}"
        }
    }

    let baseCSS: String
    let script: String
    /// Go around `script` in a closed page: the first says what was left out, and the last builds the page without its scripts.
    var saysLeftOut = ""
    var withoutScripts = ""

    func frame(_ html: String, theme: Theme, holds: Holds, isClosed: Bool = false, films: [String] = []) -> String {
        let videos = films.filter { $0.contains("/page-films/") }
        let pictures = films.filter { $0.contains("/page-pictures/") }
        let sources = isClosed ? "data: blob: " : "data: blob: https: "
        let media = (videos.isEmpty ? "" : "; media-src " + sources + videos.joined(separator: " "))
            + (pictures.isEmpty ? "" : "; img-src " + sources + pictures.joined(separator: " "))
        let nonce = UUID().uuidString
        // Until the shared styles and scripts of `web/` have only the new names, each mark also has its earlier name.
        let names = switch holds { case .part: ["parts"]; case .design: ["design", "parts"]; case .page: ["page"] }
        let mark = names.map { " data-regular-staff-\($0) data-panels-\($0)" }.joined()
        return "<!doctype html><html\(mark)><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"\(isClosed ? Self.closedPolicy(nonce) : Self.policy)\(media)\"><meta name=\"viewport\" content=\"width=device-width\">"
            + "<style>@layer panels,regular-staff;</style><style id=\"regular-staff-theme\">\(theme.css(wholePage: holds == .page))</style><style id=\"panels-theme\"></style><style>@layer regular-staff{\(holds == .page ? Self.wholePageCSS : baseCSS)}</style>"
            + (isClosed ? "<script nonce=\"\(nonce)\">\(saysLeftOut)\n\(script)</script><body data-page=\"\(escapedHTML(html))\"><script nonce=\"\(nonce)\">\(withoutScripts)</script>"
                : "<script>\(script)</script>\(html)")
    }

    /// The pictures of a design are in its text, so this runs away from the main thread.
    func document(_ html: String, title: String, theme: Theme, holds: Holds, isClosed: Bool = false, films: [String] = []) async -> String {
        "<!doctype html><html style=\"color-scheme:\(theme.scheme)\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1,user-scalable=no\">"
            + "<style>html,body{margin:0;height:100%;background:transparent}iframe{display:block;width:100%;height:100%;border:0;background:transparent}</style>"
            + "<iframe title=\"\(escapedHTML(title))\" sandbox=\"\(Self.seal)\" srcdoc=\"\(escapedHTML(frame(html, theme: theme, holds: holds, isClosed: isClosed, films: films)))\"></iframe>"
    }

    /// Why a closed page does not show all of itself.
    enum LeftOut: Sendable {
        case scripts, other
        var words: String {
            switch self {
            case .scripts: "Some parts are left out. The Mac app shows them."
            case .other: "Some parts are left out, because the agent that wrote this page asks first."
            }
        }
    }

    // MARK: What the app hears

    enum Message: Equatable {
        case ready
        case height(Double)
        case interaction(edited: Bool)
        case review
        case link(URL)
        case act(Act)
        case close
        /// Its place in the pictures of the card.
        case picture(Int)
        case answers(PageAnswers.Message)
        /// The age is in milliseconds.
        case press(PageAnswers.Press, age: Double)
        case leftOut(LeftOut)

        /// The writer of the HTML can send any height.
        init?(_ body: Any) {
            guard let body = body as? [String: Any] else { return nil }
            switch body["kind"] as? String {
            case "ready": self = .ready
            case "interaction": self = .interaction(edited: body["edited"] as? Bool == true)
            case "review": self = .review
            case "close": self = .close
            case "picture":
                guard let at = body["at"] as? Int else { return nil }
                self = .picture(at)
            case "has-scripts": self = .leftOut(.scripts)
            case "left-out": self = .leftOut(.other)
            case "answers":
                guard let answers = PageAnswers.Message(body) else { return nil }
                self = .answers(answers)
            case "press":
                guard let name = body["name"] as? String, let value = body["value"] as? String, let words = body["words"] as? String,
                      let age = body["age"] as? Double else { return nil }
                self = .press(.init(name: name, value: value, words: words), age: age)
            case "height":
                guard let height = body["height"] as? Double, height > 0 else { return nil }
                self = .height(min(height.rounded(.up), SealedPage.heightLimit))
            case "link":
                guard body["direct"] as? Bool == true,
                      let url = (body["whole"] as? String).flatMap(URL.init(string:)), ArtifactLink.isWeb(url) else { return nil }
                self = .link(url)
            case "act":
                guard let name = body["act"] as? String, let words = body["words"] as? String, let isDirect = body["direct"] as? Bool,
                      let left = body["left"] as? Double, let top = body["top"] as? Double,
                      let width = body["width"] as? Double, let height = body["height"] as? Double else { return nil }
                self = .act(Act(name: name, words: words, isDirect: isDirect, place: CGRect(x: left, y: top, width: width, height: height)))
            default: return nil
            }
        }
    }

    /// A press on `<button data-regular-staff="name">`. The HTML wrote all but `isDirect`.
    struct Act: Equatable {
        let name: String
        let words: String
        /// True only if a touch went down and up on this button. Any other press can come from a
        /// focus that the HTML moved.
        var isDirect: Bool
        let place: CGRect
        /// The button is in the page of an agent that asks first. The app says it.
        var isClosed = false
    }

    // MARK: What the web view may load

    /// The app opens every link itself.
    static func mayLoad(_ url: URL?, inMainFrame: Bool, home: URL, isClosed: Bool = false) -> Bool {
        guard let url else { return false }
        // HTML can use the part after # for its own tabs.
        if url.scheme == "about" { return ["about:blank", "about:srcdoc"].contains(url.absoluteString.prefix { $0 != "#" }) }
        return !isClosed && !inMainFrame && url.scheme == "https" && host(url) != host(home)
    }

    /// The home knows this iPhone by its network, so the web view may send it nothing, not even a read.
    static func blockList(home: URL, isClosed: Bool = false, films: [String] = []) -> String {
        let name = host(home).map { $0.isLetter || $0.isNumber || $0 == "-" ? String($0) : "[\($0)]" }.joined()
        let rule: [String: Any] = ["trigger": ["url-filter": isClosed ? "^[a-z]+://" : "^[a-z]+://([^/@]*@)?\(name)[.]?[:/]"], "action": ["type": "block"]]
        let exceptions: [[String: Any]] = films.map { film in
            let exact = film.replacingOccurrences(of: ".", with: "[.]")
            return ["trigger": ["url-filter": "^\(exact)$", "url-filter-is-case-sensitive": true, "resource-type": [film.contains("/page-pictures/") ? "image" : "media"]], "action": ["type": "ignore-previous-rules"]]
        }
        return String(decoding: try! JSONSerialization.data(withJSONObject: [rule] + exceptions), as: UTF8.self)
    }

    static func host(_ url: URL) -> String {
        let name = url.host(percentEncoded: false)?.lowercased() ?? ""
        return name.hasSuffix(".") ? String(name.dropLast()) : name
    }

    // MARK: The app's own scripts

    static let picturesInWindow = """
    (() => {
      if (window === top || parent !== top) return;
      // WebKit sees the full height of an expanded card. Only the app knows which rows are visible.
      const waiting = new Map();
      for (const image of document.querySelectorAll('img[loading="lazy"]')) {
        if (!image.src.includes("/files/page-pictures/") || image.complete || image.closest("picture")) continue;
        if (image.getBoundingClientRect().top < 720) continue;
        waiting.set(image, [image.src, image.srcset]);
        image.removeAttribute("srcset");
        image.removeAttribute("src");
      }
      if (!waiting.size) return;
      let topEdge = 0, bottomEdge = 640;
      const show = () => {
        for (const [image, [src, srcset]] of waiting) {
          const box = image.getBoundingClientRect();
          if (box.bottom < topEdge - 80 || box.top > Math.min(innerHeight, bottomEdge) + 80) continue;
          waiting.delete(image);
          if (image.hasAttribute("src") || image.hasAttribute("srcset")) continue;
          if (srcset) image.srcset = srcset;
          image.src = src;
        }
      };
      addEventListener("message", ({source, data}) => {
        if (source !== parent || !Array.isArray(data?.regularStaffWindow)) return;
        [topEdge, bottomEdge] = data.regularStaffWindow;
        show();
      });
      addEventListener("scroll", show, true);
      addEventListener("resize", show);
      show();
    })();
    """

    /// Runs in our page, in the app's own script world, so no HTML on the card sees it or its
    /// door to the app.
    static func relay(home: URL) -> String {
        let base = String(decoding: try! JSONEncoder().encode(home.absoluteString), as: UTF8.self)
        return """
        (() => {
          const say = (message) => webkit.messageHandlers.sealedPage.postMessage(message);
          const frame = () => document.querySelector("iframe");
          let presses = null, isReady = false;
          let height = 0, said = 0, next = 0, timer = 0;
          // Start at once. During a CSS transition only the latest height needs another layout.
          const sayHeight = () => {
            clearTimeout(timer);
            timer = 0;
            if (height === said) return;
            next = performance.now() + 100;
            say({ kind: "height", height: said = height });
          };
          addEventListener("message", ({ source, data, ports }) => {
            if (!data || !frame() || source !== frame().contentWindow) return;
            const { regularStaff, panels } = data;
            // Two different words count as none, because an older page around this one checks only the old name.
            const about = regularStaff === undefined ? panels : panels === undefined || panels === regularStaff ? regularStaff : undefined;
            if (about === "ready" && !isReady) { isReady = true; say({ kind: "ready" }); }
            if (about === "height" && typeof data.height === "number") {
              height = data.height;
              const wait = next - performance.now();
              if (wait <= 0) sayHeight();
              else timer ||= setTimeout(sayHeight, wait);
            }
            if (about === "left-out" || about === "has-scripts") say({ kind: about });
            if (about === "answers") {
              const { first, title, fields, initial, form, hidden, part } = data;
              try { say({ kind: "answers", first: first === true, title, fields, initial, form, hidden, part: part ?? null }); } catch {}
            }
            // The first port is from our own script in the frame, which runs before the writer's.
            if (about !== "start" || presses || !ports[0]) return;
            presses = ports[0];
            presses.onmessage = ({ data: press }) => {
              if (press.voiceFields) return say({ kind: "voiceFields" });
              if (press.voiceBoxes) return say({ kind: "voiceBoxes", boxes: press.voiceBoxes });
              if (press.edited || typeof press.age === "number") {
                next = 0;
                say({ kind: "interaction", edited: press.edited === true });
              }
              if (press.close) return say({ kind: "close" });
              if (navigator.userActivation?.isActive === false) return;
              if (Number.isInteger(press.picture)) return say({ kind: "picture", at: press.picture });
              if (typeof press.act === "string") {
                const { act, words, direct, at: { left, top, width, height } } = press;
                return say({ kind: "act", act, words, direct, left, top, width, height });
              }
              if (press.review === true && press.age >= 0 && press.age < 1000) return say({ kind: "review" });
              if (press.answer) {
                const { name, value, words } = press.answer;
                return say({ kind: "press", name, value, words, age: press.age });
              }
              if (typeof press.href !== "string") return;
              try { say({ kind: "link", whole: new URL(press.href, \(base)).href, direct: press.direct === true }); } catch {}
            };
          });
          globalThis.regularStaffVoice = data => presses?.postMessage(data);
          globalThis.regularStaffTheme = (css, scheme) => {
            document.documentElement.style.colorScheme = scheme;
            frame()?.contentWindow.postMessage({ regularStaff: "theme", panels: "theme", css }, "*");
          };
          globalThis.regularStaffFill = (fields, part) => frame()?.contentWindow.postMessage({ regularStaff: "fill", panels: "fill", fields, part: part ?? undefined }, "*");
          globalThis.regularStaffLock = (fields, lock) => frame()?.contentWindow.postMessage({ regularStaff: "fill", panels: "fill", fields: fields ?? undefined, lock }, "*");
          // The rule of `answersKind` on the web.
          globalThis.regularStaffAnswersKind = () => {
            const forms = [...new DOMParser().parseFromString(frame()?.srcdoc ?? "", "text/html").querySelectorAll("form[data-answers]")];
            if (!forms.length) return null;
            const elements = forms.flatMap((form) => [...form.elements]);
            if (elements.some(one => one.type === "submit" && (one.tagName === "INPUT" || (one.tagName === "BUTTON" && !one.name)))) return "review";
            const controls = elements.filter(one => one.getAttribute("name"));
            // A page can add its first named field at the last step.
            if (!controls.length) return "form";
            return controls.every((one) => one.tagName === "BUTTON") && new Set(controls.map((one) => one.getAttribute("name"))).size === 1 ? "press" : "form";
          };
          globalThis.regularStaffHold = (isHeld) => frame()?.contentWindow.postMessage({ regularStaffHold: isHeld }, "*");
        })();
        """
    }

    static let linkDoor = "regularStaffLink"
    /// Hears a press on a link in an HTML file of a message, which the home seals in a frame
    /// of its own page. It runs in the app's own script world, so the HTML cannot see it or speak for it.
    static func fileLinks(home: URL) -> String {
        let base = String(decoding: try! JSONEncoder().encode(home.absoluteString), as: UTF8.self)
        return """
        (() => {
          // The frame gets no touch until the page around it listens for one.
          if (parent === window) return addEventListener("touchstart", () => {}, { capture: true, passive: true });
          if (parent !== top) return;
          const home = new URL(\(base));
          const linkOf = ({ target }) => (target instanceof Element ? target.closest("a[href]") : null);
          let downOn = null;
          addEventListener("pointerdown", (event) => { if (event.isTrusted) downOn = linkOf(event); }, true);
          const pressed = (event) => {
            const link = event.defaultPrevented ? null : linkOf(event);
            if (!link) return;
            const written = link.getAttribute("href");
            let whole;
            // The address of the file is not the address of the app.
            try { whole = new URL(written.startsWith("#") ? written : link.href, home); } catch { return; }
            if (written.startsWith("#") && !written.startsWith("#/")) return;
            if (!["http:", "https:"].includes(whole.protocol)) return;
            event.preventDefault();
            if (event.isTrusted) webkit.messageHandlers.\(linkDoor).postMessage({ kind: "link", closed: isClosed(), whole: whole.href, direct: event.detail > 0 && link === downOn });
            return true;
          };
          // The home's own script in a closed page takes each press, so this one goes before it.
          const isClosed = () => document.documentElement.matches("[data-regular-staff-closed], [data-panels-closed]");
          addEventListener("click", (event) => { if (isClosed() && pressed(event)) event.stopImmediatePropagation(); }, true);
          addEventListener("click", (event) => { if (!isClosed()) pressed(event); });
        })();
        """
    }

    /// Runs in every frame before the HTML, in the script world of the HTML. These connections are no
    /// web requests, so neither the policy nor the block list stops them.
    static let noDirectConnections = """
    for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "WebTransport"]) delete globalThis[name];
    """

    /// WebKit can focus a field above the visible part of the card. Show its first
    /// validation message beside the button the person can still see.
    static let formWarning = """
    (() => {
      if (window === top || parent !== top) return;
      let button, warning;
      const clear = () => { warning?.remove(); warning = null; };
      addEventListener("input", clear, true);
      addEventListener("pointerdown", clear, true);
      addEventListener("click", event => {
        if (!event.isTrusted) return;
        const target = event.target.closest("button,input");
        if (target?.type !== "submit" || !target.form?.matches("form[data-answers]")) return;
        clear();
        button = target;
        setTimeout(() => { button = null; });
      }, true);
      addEventListener("invalid", event => {
        const field = event.target;
        if (!event.isTrusted || !button || field.form !== button.form) return;
        event.preventDefault();
        if (warning) return;
        warning = document.createElement("span");
        warning.setAttribute("role", "alert");
        // Adding a row can fold the page behind Show all. Float above the press instead.
        warning.popover = "manual";
        warning.style.cssText = "position:fixed;inset:auto;margin:0;pointer-events:none;box-sizing:border-box;" +
          "max-width:100%;padding:6px 10px;border:1px solid;border-radius:8px;overflow-wrap:anywhere;" +
          "font:14px/1.4 system-ui;background:Canvas;color:var(--bad,CanvasText)";
        // A radio label names one option. The legend names the question.
        const label = field.type === "radio"
          ? field.closest("fieldset")?.querySelector(":scope > legend")
          : field.labels?.[0];
        const title = label?.innerText.trim();
        warning.textContent = (title ? title + " · " : "") + field.validationMessage;
        document.body.append(warning);
        warning.showPopover();
        const box = button.getBoundingClientRect();
        const above = box.top - warning.offsetHeight - 6;
        warning.style.left = Math.max(0, Math.min(box.left, innerWidth - warning.offsetWidth)) + "px";
        warning.style.top = Math.max(0, above >= 0 ? above : Math.min(box.bottom + 6, innerHeight - warning.offsetHeight)) + "px";
      }, true);
    })();
    """

    /// A frame inside another one asks the frame around it too. While the card cuts a page, the page
    /// does not scroll in its place, so a drag on it scrolls the card.
    static let touches = """
    (() => {
      // iOS 27 gives a frame no touch and no pointer event when the page around it does not listen too.
      if (parent === window) return addEventListener("touchstart", () => {}, { capture: true, passive: true });
      const takesDrag = (element) => {
        for (let one = element; one instanceof Element; one = one.parentElement) {
          const { overflowX, touchAction } = getComputedStyle(one);
          if (one.matches("input[type=range],select,textarea")) return true;
          if (one.scrollWidth > one.clientWidth + 1 && /auto|scroll/.test(overflowX)) return true;
          if (/none|pan-y|pinch/.test(touchAction)) return true;
        }
        return false;
      };
      let passedOn = -Infinity;
      const answer = (takes) => {
        if (parent.parent === parent) webkit.messageHandlers.sealedTouch.postMessage(takes);
        else parent.postMessage({ regularStaffTouch: takes }, "*");
      };
      addEventListener("touchstart", ({ target, isTrusted }) => { if (isTrusted) answer(takesDrag(target)); }, { capture: true, passive: true });
      addEventListener("message", ({ source, data }) => {
        if (source === parent && typeof data?.regularStaffHold === "boolean") {
          document.documentElement.style.overflow = data.regularStaffHold ? "hidden" : "";
          return;
        }
        // Any frame inside can send this, so it counts ten times a second at most.
        if (typeof data?.regularStaffTouch !== "boolean" || performance.now() - passedOn < 100) return;
        passedOn = performance.now();
        const frame = [...document.querySelectorAll("iframe")].find((one) => one.contentWindow === source);
        if (frame) answer(data.regularStaffTouch || takesDrag(frame));
      });
    })();
    """

    /// Tells the app where the field with the focus is. A frame inside the page tells the page around it.
    static let fields = """
    (() => {
      if (parent === window) return;
      const say = (field) => {
        if (parent.parent === parent) webkit.messageHandlers.sealedField.postMessage(field);
        else parent.postMessage({ regularStaffField: field }, "*");
      };
      const focused = () => {
        let one = document.activeElement;
        while (one?.shadowRoot?.activeElement) one = one.shadowRoot.activeElement;
        return one === document.body || one === document.documentElement ? null : one;
      };
      const tell = () => {
        const one = focused();
        if (one instanceof HTMLIFrameElement) return;
        if (!one) return say(null);
        const { left, top, width, height } = one.getBoundingClientRect();
        say({ left, top, width, height });
      };
      const tellNext = () => requestAnimationFrame(tell);
      addEventListener("focusin", tell, true);
      addEventListener("focusout", tellNext, true);
      addEventListener("input", tellNext, true);
      addEventListener("resize", () => {
        // On the full screen the page scrolls itself. In a card all of the page is in its window.
        if (document.hasFocus()) focused()?.scrollIntoView({ block: "nearest" });
        tell();
      });
      addEventListener("message", ({ source, data }) => {
        const field = data?.regularStaffField;
        if (field === undefined) return;
        const frame = [...document.querySelectorAll("iframe")].find((one) => one.contentWindow === source);
        if (!frame) return;
        if (!field) return say(null);
        const { left, top, width, height } = field, box = frame.getBoundingClientRect();
        if ([left, top, width, height].every(Number.isFinite)) say({ left: box.left + left, top: box.top + top, width, height });
      });
    })();
    """
}

enum OutsideLink {
    static let limit = 600
    static func shown(_ url: URL) -> String {
        let address = url.absoluteString
        return address.count <= limit ? address : "\(address.prefix(limit))… and \(address.count - limit) more characters"
    }
}
