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
            return "@layer panels{:root{\(wholePage ? "" : "color-scheme:\(scheme)!important;")--regular-staff-knob:\(isDark ? "var(--strong)" : "#fff");\(names)}}"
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
        let mark = switch holds { case .part: " data-panels-parts"; case .design: " data-panels-design data-panels-parts"; case .page: " data-panels-page" }
        return "<!doctype html><html\(mark)><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"\(isClosed ? Self.closedPolicy(nonce) : Self.policy)\(media)\"><meta name=\"viewport\" content=\"width=device-width\">"
            + "<style id=\"panels-theme\">\(theme.css(wholePage: holds == .page))</style><style>@layer panels{\(holds == .page ? Self.wholePageCSS : baseCSS)}</style>"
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
        case link(Pressed)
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
                guard let written = body["written"] as? String, let whole = (body["whole"] as? String).flatMap(URL.init(string:)) else { return nil }
                self = .link(Pressed(written: written, whole: whole, inPart: body["inPart"] as? Bool ?? false,
                                     isDirect: body["direct"] as? Bool ?? false))
            case "act":
                guard let name = body["act"] as? String, let words = body["words"] as? String, let isDirect = body["direct"] as? Bool,
                      let left = body["left"] as? Double, let top = body["top"] as? Double,
                      let width = body["width"] as? Double, let height = body["height"] as? Double else { return nil }
                self = .act(Act(name: name, words: words, isDirect: isDirect, place: CGRect(x: left, y: top, width: width, height: height)))
            default: return nil
            }
        }
    }

    /// A press on `<button data-panels="name">`. The HTML wrote all but `isDirect`.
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

    /// `whole` is how the web engine reads the link from the home, so no odd spelling gets past
    /// the rule.
    struct Pressed: Equatable {
        let written: String
        let whole: URL
        var inPart = false
        /// True only if a touch went down and up on this link.
        var isDirect = false
    }

    /// HTML of an agent leads only to other sites. An author's design stands in place of the
    /// whole card, so it also opens the files that the card names.
    static func target(of link: Pressed, home: URL, files: Set<String>) -> URL? {
        // The same name on another port or scheme is still the home.
        if host(link.whole) == host(home) {
            guard !link.inPart, files.contains(link.written), let whole = URLComponents(url: link.whole, resolvingAgainstBaseURL: true),
                  whole.percentEncodedPath.hasPrefix("/files/"), var own = URLComponents(url: home, resolvingAgainstBaseURL: true) else { return nil }
            own.percentEncodedPath = whole.percentEncodedPath
            own.percentEncodedQuery = whole.percentEncodedQuery
            own.percentEncodedFragment = whole.percentEncodedFragment
            return own.url
        }
        return isWeb(link.whole) ? link.whole : nil
    }

    enum RegularStaffPage: Equatable {
        case opens(URL)
        /// The web has this page, and the app opens nothing for it.
        case onlyOnTheWeb
    }

    /// A page of Regular Staff that only shows itself, by the same list as `frameLink` of the web card. The
    /// setup changes the home, and a file has its own rule.
    static func regularStaffPage(of link: Pressed, home: URL) -> RegularStaffPage? {
        guard link.isDirect, !link.inPart, ArtifactLink.sameServer(link.whole, home),
              let whole = URLComponents(url: link.whole, resolvingAgainstBaseURL: true), ["", "/"].contains(whole.percentEncodedPath),
              let fragment = whole.percentEncodedFragment, fragment.hasPrefix("/") else { return nil }
        let halves = fragment.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        let path = halves[0].split(separator: "/").map(String.init), query = halves.count > 1 ? "?" + halves[1] : ""
        func opens(_ page: String) -> RegularStaffPage? {
            var address = URLComponents(url: home, resolvingAgainstBaseURL: true)
            address?.percentEncodedPath = "/"
            address?.percentEncodedFragment = page
            guard let url = address?.url, ArtifactLink.screen(url, baseURL: home) != nil else { return nil }
            return .opens(url)
        }
        // The web still reads the addresses of older releases.
        switch path.first {
        case nil: return opens("/review")
        case "review" where path.count == 1: return opens("/review" + query)
        case "settings": return opens("/settings")
        case "board", "backlog": return .onlyOnTheWeb
        case "workspace" where path.count == 1, "agents" where path.count == 1: return .onlyOnTheWeb
        case "workspace":
            let opensFile = URLComponents(string: query)?.queryItems?.contains { $0.name == "source" } ?? !query.isEmpty
            return opensFile ? nil : opens("/" + path.joined(separator: "/"))
        case "chief", "day" where path.count == 1, "agents" where path == ["agents", "chief-of-staff"]: return opens("/workspace/chief-of-staff")
        case "ticket" where path.count > 1: return opens("/workspace/" + path[1])
        default: return nil
        }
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
    private static func isWeb(_ url: URL) -> Bool { ["http", "https"].contains(url.scheme?.lowercased() ?? "") }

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
        if (source !== parent || !Array.isArray(data?.panelsWindow)) return;
        [topEdge, bottomEdge] = data.panelsWindow;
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
          let presses = null, isReady = false, height = 0, said = 0, saidAt = -Infinity, wait = 0;
          // The app draws again for each height, so it gets only the last one, ten times a second at most.
          const sayHeight = () => { clearTimeout(wait); wait = 0; saidAt = performance.now(); if (height !== said) say({ kind: "height", height: said = height }); };
          addEventListener("message", ({ source, data, ports }) => {
            if (!data || !frame() || source !== frame().contentWindow) return;
            if (data.panels === "ready" && !isReady) { isReady = true; say({ kind: "ready" }); }
            if (data.panels === "height" && typeof data.height === "number") {
              height = data.height;
              const left = saidAt + 100 - performance.now();
              // A page that is not on the screen yet gets its timers late, so the first height needs none.
              if (left <= 0) sayHeight(); else wait ||= setTimeout(sayHeight, left);
            }
            if (data.panels === "left-out" || data.panels === "has-scripts") say({ kind: data.panels });
            if (data.panels === "answers") {
              const { first, title, fields, initial, form, hidden, part } = data;
              try { say({ kind: "answers", first: first === true, title, fields, initial, form, hidden, part: part ?? null }); } catch {}
            }
            // The first port is from our own script in the frame, which runs before the writer's.
            if (data.panels !== "start" || presses || !ports[0]) return;
            presses = ports[0];
            presses.onmessage = ({ data: press }) => {
              if (press.close) return say({ kind: "close" });
              if (navigator.userActivation?.isActive === false) return;
              if (Number.isInteger(press.picture)) return say({ kind: "picture", at: press.picture });
              if (typeof press.act === "string") {
                const { act, words, direct, at: { left, top, width, height } } = press;
                return say({ kind: "act", act, words, direct, left, top, width, height });
              }
              if (press.answer) {
                const { name, value, words } = press.answer;
                return say({ kind: "press", name, value, words, age: press.age });
              }
              if (typeof press.href !== "string") return;
              try { say({ kind: "link", written: press.href, whole: new URL(press.href, \(base)).href, inPart: press.inPart === true, direct: press.direct === true }); } catch {}
            };
          });
          globalThis.panelsTheme = (css, scheme) => {
            document.documentElement.style.colorScheme = scheme;
            frame()?.contentWindow.postMessage({ panels: "theme", css }, "*");
          };
          globalThis.panelsFill = (fields, part) => frame()?.contentWindow.postMessage({ panels: "fill", fields, part: part ?? undefined }, "*");
          globalThis.panelsLock = (fields, lock) => frame()?.contentWindow.postMessage({ panels: "fill", fields: fields ?? undefined, lock }, "*");
          // The rule of `answersKind` on the web.
          globalThis.panelsAnswersKind = () => {
            const controls = [...new DOMParser().parseFromString(frame()?.srcdoc ?? "", "text/html").querySelectorAll("form[data-answers]")]
              .flatMap((form) => [...form.elements]).filter((one) => one.getAttribute("name"));
            if (!controls.length) return null;
            return controls.every((one) => one.tagName === "BUTTON") && new Set(controls.map((one) => one.getAttribute("name"))).size === 1 ? "press" : "form";
          };
          globalThis.panelsHold = (isHeld) => frame()?.contentWindow.postMessage({ panelsHold: isHeld }, "*");
        })();
        """
    }

    static let linkDoor = "panelsLink"
    /// Hears a press on a link to Regular Staff in an HTML file of a message, which the home seals in a frame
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
            if (whole.origin !== home.origin || whole.pathname !== "/" || !whole.hash.startsWith("#/")) return;
            event.preventDefault();
            if (event.isTrusted) webkit.messageHandlers.\(linkDoor).postMessage({ kind: "link", written, whole: whole.href, direct: event.detail > 0 && link === downOn });
            return true;
          };
          // The home's own script in a closed page takes each press, so this one goes before it.
          const isClosed = () => document.documentElement.hasAttribute("data-panels-closed");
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
        else parent.postMessage({ panelsTouch: takes }, "*");
      };
      addEventListener("touchstart", ({ target, isTrusted }) => { if (isTrusted) answer(takesDrag(target)); }, { capture: true, passive: true });
      addEventListener("message", ({ source, data }) => {
        if (source === parent && typeof data?.panelsHold === "boolean") {
          document.documentElement.style.overflow = data.panelsHold ? "hidden" : "";
          return;
        }
        // Any frame inside can send this, so it counts ten times a second at most.
        if (typeof data?.panelsTouch !== "boolean" || performance.now() - passedOn < 100) return;
        passedOn = performance.now();
        const frame = [...document.querySelectorAll("iframe")].find((one) => one.contentWindow === source);
        if (frame) answer(data.panelsTouch || takesDrag(frame));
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
