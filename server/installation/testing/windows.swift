import CoreGraphics
import Foundation
setbuf(stdout, nil)
while true {
  let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
  for one in all {
    let size = one[kCGWindowBounds as String] as? [String: Any]
    print("\(one[kCGWindowOwnerName as String] ?? "?") \(size?["Width"] ?? 0)x\(size?["Height"] ?? 0)")
  }
  usleep(300_000)
}
