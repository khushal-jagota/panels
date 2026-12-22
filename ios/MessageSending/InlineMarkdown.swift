import Foundation
import SwiftUI

enum InlineMarkdown {
    static func label(_ source: String) -> String {
        guard source.contains("[") else { return source }
        let value = parse(source, baseURL: nil)
        guard value.runs.contains(where: { $0.link != nil }) else { return source }
        return String(value.characters)
    }

    static func render(_ text: String, baseURL: URL?) -> AttributedString {
        var value = parse(text, baseURL: baseURL)
        for run in value.runs where run.link != nil {
            value[run.range].swiftUI.underlineStyle = .single
        }
        return value
    }

    private static func parse(_ text: String, baseURL: URL?) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace), baseURL: baseURL)) ?? AttributedString(text)
    }
}
