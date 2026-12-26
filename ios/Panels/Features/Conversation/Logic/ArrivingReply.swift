import Foundation

/// A reply that still arrives shows its words up to the first HTML. The home finds the pages when the
/// reply ends.
enum ArrivingReply {
    static func words(_ text: String) -> (words: String, hasPage: Bool) {
        guard text.contains("<") else { return (text, false) }
        var isCode = false
        var at = text.startIndex
        while at < text.endIndex {
            let end = text[at...].firstIndex(of: "\n") ?? text.endIndex
            let line = text[at..<end]
            if line.range(of: #"^ {0,3}(?:```|~~~)"#, options: .regularExpression) != nil { isCode.toggle() }
            else if !isCode, line.range(of: #"^ {0,3}<(?:!doctype|[a-z][a-z0-9-]*)(?=[\s>/]|$)"#, options: [.regularExpression, .caseInsensitive]) != nil {
                return (String(text[..<at]), true)
            }
            at = end == text.endIndex ? end : text.index(after: end)
        }
        return (text, false)
    }
}
