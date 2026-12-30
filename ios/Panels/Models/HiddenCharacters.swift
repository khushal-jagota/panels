import Foundation

enum HiddenCharacters {
    /// The rule of `requestLines` on the web. Emoji use two of these characters, and there they hide nothing.
    private static let hidden = try! NSRegularExpression(pattern: #"(?<!\p{Extended_Pictographic})\x{FE0F}|(?<!\p{Extended_Pictographic}[\x{FE0F}\x{1F3FB}-\x{1F3FF}]?)\x{200D}|(?![\n\t\x{FE0F}\x{200D}]|\r\n)[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]"#)
    /// A character that the screen does not show gets its code in its place, such as "[U+202E]".
    static func visible(_ text: String) -> String {
        let source = text as NSString, shown = NSMutableString(string: text)
        for match in hidden.matches(in: text, range: NSRange(location: 0, length: source.length)).reversed() {
            guard let found = source.substring(with: match.range).unicodeScalars.first else { continue }
            shown.replaceCharacters(in: match.range, with: String(format: "[U+%04X]", found.value))
        }
        return shown as String
    }
}
