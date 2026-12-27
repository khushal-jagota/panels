import Foundation

enum InlineMarkdown {
    static func label(_ source: String) -> String {
        guard source.contains("[") else { return source }
        let value = parse(source, baseURL: nil)
        guard value.runs.contains(where: { $0.link != nil }) else { return source }
        return String(value.characters)
    }

    /// Marks the links. `TextLink` gives them their look where they are drawn.
    static func render(_ text: String, baseURL: URL?) -> AttributedString {
        parse(text, baseURL: baseURL)
    }

    private static func parse(_ text: String, baseURL: URL?) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace), baseURL: baseURL)) ?? AttributedString(text)
    }
}
