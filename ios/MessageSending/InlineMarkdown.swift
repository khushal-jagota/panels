import Foundation

/// One inline parser for chat, compact prose and the Share extension.
enum InlineMarkdown {
    /// Controls keep their own action. Strip destinations before layout or truncation.
    static func label(_ source: String) -> String {
        guard source.contains("[") else { return source }
        let value = render(source, baseURL: nil)
        guard value.runs.contains(where: { $0.link != nil }) else { return source }
        return String(value.characters)
    }

    static func render(_ text: String, baseURL: URL?) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace), baseURL: baseURL)) ?? AttributedString(text)
    }
}
