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
        var scheme: String { isDark ? "dark" : "light" }
        func css(wholePage: Bool = false) -> String {
            let names = colors.sorted { $0.key < $1.key }.map { "--\($0.key):\($0.value);" }.joined()
            return "@layer panels{:root{\(wholePage ? "" : "color-scheme:\(scheme)!important;")--panels-knob:\(isDark ? "var(--strong)" : "#fff");\(names)}}"
        }
    }

    let baseCSS: String
    let script: String
    /// Go around `script` in a closed page: the first says what was left out, and the last builds the page without its scripts.
    var saysLeftOut = ""
    var withoutScripts = ""

    func frame(_ html: String, theme: Theme, holds: Holds, isClosed: Bool = false) -> String {
        let nonce = UUID().uuidString
        let mark = switch holds { case .part: ""; case .design: " data-panels-design"; case .page: " data-panels-page" }
        return "<!doctype html><html\(mark)><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"\(isClosed ? Self.closedPolicy(nonce) : Self.policy)\"><meta name=\"viewport\" content=\"width=device-width\">"
            + "<style id=\"panels-theme\">\(theme.css(wholePage: holds == .page))</style><style>@layer panels{\(holds == .page ? Self.wholePageCSS : baseCSS)}</style>"
            + (isClosed ? "<script nonce=\"\(nonce)\">\(saysLeftOut)\n\(script)</script><body data-page=\"\(escapedHTML(html))\"><script nonce=\"\(nonce)\">\(withoutScripts)</script>"
                : "<script>\(script)</script>\(html)")
    }

    /// The pictures of a design are in its text, so this runs away from the main thread.
    func document(_ html: String, title: String, theme: Theme, holds: Holds, isClosed: Bool = false) async -> String {
        "<!doctype html><html style=\"color-scheme:\(theme.scheme)\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1,user-scalable=no\">"
            + "<style>html,body{margin:0;height:100%;background:transparent}iframe{display:block;width:100%;height:100%;border:0;background:transparent}</style>"
            + "<iframe title=\"\(escapedHTML(title))\" sandbox=\"\(Self.seal)\" srcdoc=\"\(escapedHTML(frame(html, theme: theme, holds: holds, isClosed: isClosed)))\"></iframe>"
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
        case close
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
                self = .link(Pressed(written: written, whole: whole, inPart: body["inPart"] as? Bool ?? false))
            default: return nil
            }
        }
    }

    /// `whole` is how the web engine reads the link from the home, so no odd spelling gets past
    /// the rule.
    struct Pressed: Equatable {
        let written: String
        let whole: URL
        var inPart = false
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

    // MARK: What the web view may load

    /// The app opens every link itself.
    static func mayLoad(_ url: URL?, inMainFrame: Bool, home: URL, isClosed: Bool = false) -> Bool {
        guard let url else { return false }
        // HTML can use the part after # for its own tabs.
        if url.scheme == "about" { return ["about:blank", "about:srcdoc"].contains(url.absoluteString.prefix { $0 != "#" }) }
        return !isClosed && !inMainFrame && url.scheme == "https" && host(url) != host(home)
    }

    /// The home knows this iPhone by its network, so the web view may send it nothing, not even a read.
    static func blockList(home: URL, isClosed: Bool = false) -> String {
        let name = host(home).map { $0.isLetter || $0.isNumber || $0 == "-" ? String($0) : "[\($0)]" }.joined()
        let rule: [String: Any] = ["trigger": ["url-filter": isClosed ? "^[a-z]+://" : "^[a-z]+://([^/@]*@)?\(name)[.]?[:/]"], "action": ["type": "block"]]
        return String(decoding: try! JSONSerialization.data(withJSONObject: [rule]), as: UTF8.self)
    }

    static func host(_ url: URL) -> String {
        let name = url.host(percentEncoded: false)?.lowercased() ?? ""
        return name.hasSuffix(".") ? String(name.dropLast()) : name
    }
    private static func isWeb(_ url: URL) -> Bool { ["http", "https"].contains(url.scheme?.lowercased() ?? "") }

    // MARK: The app's own scripts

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
              if (press.answer) {
                const { name, value, words } = press.answer;
                return say({ kind: "press", name, value, words, age: press.age });
              }
              if (typeof press.href !== "string") return;
              try { say({ kind: "link", written: press.href, whole: new URL(press.href, \(base)).href, inPart: press.inPart === true }); } catch {}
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
