// row look|press <text> [x y]: finds the row of a name in System Settings, brings it into view, and presses its switch.
import ApplicationServices
import AppKit
let a = CommandLine.arguments
func get(_ e: AXUIElement, _ n: String) -> CFTypeRef? { var v: CFTypeRef?; return AXUIElementCopyAttributeValue(e, n as CFString, &v) == .success ? v : nil }
func frame(_ e: AXUIElement) -> CGRect { var p = CGPoint.zero, s = CGSize.zero
  if let v = get(e, "AXPosition") { AXValueGetValue(v as! AXValue, .cgPoint, &p) }; if let v = get(e, "AXSize") { AXValueGetValue(v as! AXValue, .cgSize, &s) }; return CGRect(origin: p, size: s) }
func click(_ p: CGPoint) { for t in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] { CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap); usleep(120000) } }
guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").first else { print("no System Settings"); exit(1) }
var all: [(AXUIElement, String, String)] = []
func walk(_ e: AXUIElement, _ d: Int) { if d > 40 { return }; all.append((e, get(e, "AXRole") as? String ?? "", (get(e, "AXValue") as? String) ?? (get(e, "AXTitle") as? String) ?? (get(e, "AXDescription") as? String) ?? "")); for c in (get(e, "AXChildren") as? [AXUIElement]) ?? [] { walk(c, d + 1) } }
print("accessibility allowed:", AXIsProcessTrusted())
walk(AXUIElementCreateApplication(app.processIdentifier), 0)
if let t = all.first(where: { $0.1 == "AXStaticText" && $0.2 == a[2] }) {
  AXUIElementPerformAction(t.0, "AXScrollToVisible" as CFString); usleep(900000); let f = frame(t.0)
  let near = all.filter { $0.1 == "AXCheckBox" || $0.1 == "AXSwitch" }.min { abs(frame($0.0).midY - f.midY) < abs(frame($1.0).midY - f.midY) }
  print("rows with this name:", all.filter { $0.1 == "AXStaticText" && $0.2 == a[2] }.count)
  for r in all where r.1 == "AXStaticText" && abs(frame(r.0).midY - f.midY) < 25 { print("text:", r.2) }
  if let s = near { print("switch:", get(s.0, "AXValue") ?? "none" as CFTypeRef, frame(s.0)); if a[1] == "press" { click(CGPoint(x: frame(s.0).midX, y: frame(s.0).midY)); usleep(1500000); print("switch after the press:", get(s.0, "AXValue") ?? "none" as CFTypeRef) } } else { print("no switch") }
} else { print("no row of", a[2], "in", all.count, "elements"); if a[1] == "press", a.count > 4 { print("press at the place in the picture"); click(CGPoint(x: Double(a[3])!, y: Double(a[4])!)) } }
