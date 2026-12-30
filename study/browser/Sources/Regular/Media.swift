import SwiftUI
import Foundation

struct ArrivingReply { let words: String; static func words(_ value:String) -> Self { .init(words:value) } }
extension URL {
    init?(string: String,relativeTo base: URL) { self.init(string:string.hasPrefix("/") ? base.absoluteString+string : string) }
    var absoluteURL: URL { self }
    var pathComponents: [String] { ["/"]+path.split(separator:"/").map(String.init) }
}
extension APIClient {
}
extension EnvironmentValues {
}
extension View {
}

enum TextLink { static let ink=Color(hex:0xaa3463), underline=Color(hex:0xaa3463).opacity(0.45); static func styled(_ text:String) -> String { text } }
