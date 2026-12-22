import Foundation

/// How long ago something happened, by the web's rule (`recapAgeText`): "just now",
/// "12 min ago", "3 h ago", and from 24 hours on "1 d ago". Each step rounds down.
enum AgeText {
    static func ago(_ date: Date, now: Date = .now) -> String {
        let minutes = Int(max(0, now.timeIntervalSince(date)) / 60)
        if minutes < 1 { return "just now" }
        if minutes < 60 { return "\(minutes) min ago" }
        if minutes < 24 * 60 { return "\(minutes / 60) h ago" }
        return "\(minutes / (24 * 60)) d ago"
    }

    static func moment(_ date: Date, now: Date = .now) -> String {
        let clock = Date.FormatStyle.dateTime.hour().minute()
        return date.formatted(Calendar.current.isDate(date, inSameDayAs: now) ? clock : clock.day().month(.abbreviated))
    }
}
