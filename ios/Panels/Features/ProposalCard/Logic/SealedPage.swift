import Foundation

/// The sealed page that holds HTML of an agent or an author. It has no login, no storage, no
/// address, and no way to the home. The page inside is the one that the web card makes
/// (`web/src/lib/proposalCard/frame.ts`), with the same script and styles.
struct SealedPage: Sendable {
    static let seal = "allow-scripts allow-forms"
    /// HTML on a card loads only from https, and it sends no form.
    static let policy = "default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src https: wss: data: blob:; form-action 'none'"
    static let heightLimit = 20_000.0

    enum Holds: Sendable { case part, design }

    /// The colors of the app. The names are the ones that the guide gives a writer.
    struct Theme: Equatable, Sendable {
        let isDark: Bool
        /// CSS colors by name: strong, text, quiet, line, fill, page, accent, good, bad, series-1 to series-4.
        let colors: [String: String]
        var scheme: String { isDark ? "dark" : "light" }
        var css: String {
            let names = colors.sorted { $0.key < $1.key }.map { "--\($0.key):\($0.value);" }.joined()
            return "@layer panels{:root{color-scheme:\(scheme)!important;--panels-knob:\(isDark ? "var(--strong)" : "#fff");\(names)}}"
        }
    }

    let baseCSS: String
    let script: String

    /// The page inside the seal.
    func frame(_ html: String, theme: Theme, holds: Holds) -> String {
        "<!doctype html><html\(holds == .design ? " data-panels-design" : "")><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"\(Self.policy)\"><meta name=\"viewport\" content=\"width=device-width\">"
            + "<style id=\"panels-theme\">\(theme.css)</style><style>@layer panels{\(baseCSS)}</style><script>\(script)</script>\(html)"
    }

    /// Our own page around it. It holds one sealed frame and nothing else. The pictures of a design are
    /// in its text, so this runs away from the main thread.
    func document(_ html: String, title: String, theme: Theme, holds: Holds) async -> String {
        "<!doctype html><html style=\"color-scheme:\(theme.scheme)\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1,user-scalable=no\">"
            + "<style>html,body{margin:0;height:100%;background:transparent}iframe{display:block;width:100%;height:100%;border:0;background:transparent}</style>"
            + "<iframe title=\"\(escapedHTML(title))\" sandbox=\"\(Self.seal)\" srcdoc=\"\(escapedHTML(frame(html, theme: theme, holds: holds)))\"></iframe>"
    }

    // MARK: What the app hears

    enum Message: Equatable {
        case ready
        case height(Double)
        case link(Pressed)
        case close

        /// Nil for anything else. The writer of the HTML can send any height.
        init?(_ body: Any) {
            guard let body = body as? [String: Any] else { return nil }
            switch body["kind"] as? String {
            case "ready": self = .ready
            case "close": self = .close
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

    /// The link under a press of a person. `whole` is how the web engine reads it from the home, so
    /// no odd spelling gets past the rule.
    struct Pressed: Equatable {
        let written: String
        let whole: URL
        /// In a design: the press was in HTML of an agent, inside a part.
        var inPart = false
    }

    /// What a press on a link opens. HTML of an agent leads only to other sites. An author's design
    /// stands in place of the whole card, so it also opens the files that the card names.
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

    /// The first page, and pages from other sites inside a frame. The app opens every link itself.
    static func mayLoad(_ url: URL?, inMainFrame: Bool, home: URL) -> Bool {
        guard let url else { return false }
        // HTML can use the part after # for its own tabs.
        if url.scheme == "about" { return ["about:blank", "about:srcdoc"].contains(url.absoluteString.prefix { $0 != "#" }) }
        return !inMainFrame && url.scheme == "https" && host(url) != host(home)
    }

    /// The home knows this iPhone by its network, so the web view may send it nothing, not even a read.
    static func blockList(home: URL) -> String {
        let name = host(home).map { $0.isLetter || $0.isNumber || $0 == "-" ? String($0) : "[\($0)]" }.joined()
        let rule: [String: Any] = ["trigger": ["url-filter": "^[a-z]+://([^/@]*@)?\(name)[.]?[:/]"], "action": ["type": "block"]]
        return String(decoding: try! JSONSerialization.data(withJSONObject: [rule]), as: UTF8.self)
    }

    private static func host(_ url: URL) -> String {
        let name = url.host(percentEncoded: false)?.lowercased() ?? ""
        return name.hasSuffix(".") ? String(name.dropLast()) : name
    }
    private static func isWeb(_ url: URL) -> Bool { ["http", "https"].contains(url.scheme?.lowercased() ?? "") }

    // MARK: The app's own scripts

    /// Runs in our page, in the app's own script world, so no HTML on the card sees it or its door
    /// to the app. It takes the messages of the one frame.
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
            // The first port is from our own script in the frame, which runs before the writer's.
            if (data.panels !== "start" || presses || !ports[0]) return;
            presses = ports[0];
            presses.onmessage = ({ data: press }) => {
              if (press.close) return say({ kind: "close" });
              if (navigator.userActivation?.isActive === false) return;
              if (typeof press.href !== "string") return;
              try { say({ kind: "link", written: press.href, whole: new URL(press.href, \(base)).href, inPart: press.inPart === true }); } catch {}
            };
          });
          globalThis.panelsTheme = (css, scheme) => {
            document.documentElement.style.colorScheme = scheme;
            frame()?.contentWindow.postMessage({ panels: "theme", css }, "*");
          };
        })();
        """
    }

    /// Runs in every frame before the HTML, in the script world of the HTML. These connections are no
    /// web requests, so neither the policy nor the block list stops them.
    static let noDirectConnections = """
    for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "WebTransport"]) delete globalThis[name];
    """

    /// Runs in every frame, in the app's own script world. At each touch it says whether the thing
    /// under the finger moves sideways, so the card knows if the drag is its own. A frame inside
    /// another one asks the frame around it too.
    static let touches = """
    (() => {
      if (parent === window) return;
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
        // Any frame inside can send this, so it counts ten times a second at most.
        if (typeof data?.panelsTouch !== "boolean" || performance.now() - passedOn < 100) return;
        passedOn = performance.now();
        const frame = [...document.querySelectorAll("iframe")].find((one) => one.contentWindow === source);
        if (frame) answer(data.panelsTouch || takesDrag(frame));
      });
    })();
    """
}
