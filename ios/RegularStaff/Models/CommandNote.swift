import Foundation

/// What Regular Staff adds to a command that waits for a yes. It is not the agent's reason. The rule
/// is the one of `server/shared/commandNote.ts`.
enum CommandNote {
    static func of(_ command: String?) -> String? {
        guard let command, opensAPreview(command) else { return nil }
        return "If you allow this, the preview opens with your login and can act as you."
    }

    private static let parts = try! NSRegularExpression(pattern: #"((?:\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|[^\s;&|()`'"\\])+)|([;&|()`\n])|[\s\S]"#)
    private static let quotes = try! NSRegularExpression(pattern: #"'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])"#)

    /// The commands in a text, as words. A quote holds one word.
    private static func commands(_ text: String) -> [[String]] {
        let text = text.replacing(/\\\r?\n/, with: " ") as NSString
        var found: [[String]] = [[]]
        for match in parts.matches(in: text as String, range: NSRange(location: 0, length: text.length)) {
            if match.range(at: 2).location != NSNotFound { found.append([]) }
            if match.range(at: 1).location != NSNotFound { found[found.count - 1].append(unquoted(text.substring(with: match.range(at: 1)))) }
        }
        return found
    }
    private static func unquoted(_ word: String) -> String {
        let source = word as NSString, out = NSMutableString(string: word)
        for match in quotes.matches(in: word, range: NSRange(location: 0, length: source.length)).reversed() {
            func part(_ at: Int) -> String? { match.range(at: at).location == NSNotFound ? nil : source.substring(with: match.range(at: at)) }
            let words = part(1) ?? part(2)?.replacing(/\\(["\\$`])/) { $0.1 } ?? part(3) ?? ""
            out.replaceCharacters(in: match.range, with: words)
        }
        return out as String
    }
    /// The words of a command after its options. An option can have a value.
    private static func afterOptions(_ words: ArraySlice<String>, _ names: Set<String>) -> ArraySlice<String>? {
        var rest = words
        while let first = rest.first, first.hasPrefix("-") { rest = rest.dropFirst(rest.dropFirst().first.map(names.contains) ?? false ? 1 : 2) }
        guard let first = rest.first, names.contains(first) else { return nil }
        return rest.dropFirst()
    }
    /// `panels preview prepare` or `register`, also with a full path, in another command or as a list.
    private static func opensAPreview(_ text: String, depth: Int = 0) -> Bool {
        if depth > 5 { return false }
        return (list(text).map { [$0] } ?? commands(text)).contains { words in
            words.indices.contains { at in
                guard words[at].contains(/(?:^|[\/=])(?:panels|staff)$/), let rest = afterOptions(words[(at + 1)...], ["preview"]) else { return false }
                return afterOptions(rest, ["prepare", "register"]) != nil
            } || words.contains { $0.contains(/[\s`]/) && opensAPreview($0, depth: depth + 1) }
        }
    }
    private static func list(_ text: String) -> [String]? {
        guard text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("["),
              let values = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [Any] else { return nil }
        return values.map { "\($0)" }
    }
}
