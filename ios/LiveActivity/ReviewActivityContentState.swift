import Foundation

struct ReviewCountWording: Equatable, Sendable {
    let newCount: Int
    let skippedCount: Int

    var lead: (count: Int, suffix: String)? {
        if newCount > 0 && skippedCount > 0 { return (newCount + skippedCount, " to review.") }
        if newCount > 0 { return (newCount, " new.") }
        if skippedCount > 0 { return (skippedCount, " skipped.") }
        return nil
    }
    var headline: String { lead.map { "\($0.count)\($0.suffix)" } ?? "All clear." }
    var detail: String {
        if newCount > 0 && skippedCount > 0 { return "\(newCount) new, \(skippedCount) skipped." }
        if newCount > 0 { return "Ready to review." }
        if skippedCount > 0 { return "Nothing new." }
        return "Nothing to review."
    }
}

/// The server pushes this as content-state, so every key must match the server's payload exactly.
struct ReviewActivityContentState: Codable, Hashable {
    var count: Int
    var skipped: Int? = nil
    var arrivedTitle: String?

    var wording: ReviewCountWording? {
        skipped.map { ReviewCountWording(newCount: max(0, count - $0), skippedCount: min(count, $0)) }
    }
    var isClear: Bool { count == 0 }
    var lead: (count: Int, suffix: String)? {
        guard let wording else { return isClear ? nil : (count, " to review.") }
        return wording.lead
    }
    var headline: String { lead.map { "\($0.count)\($0.suffix)" } ?? "All clear." }
    var detail: String { wording?.detail ?? (isClear ? "Nothing to review." : "Ready to review.") }
    var onlySkipped: Bool { wording.map { $0.newCount == 0 && $0.skippedCount > 0 } ?? false }
}
