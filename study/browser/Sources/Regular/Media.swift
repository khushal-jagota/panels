import SwiftUI
import Foundation

extension URL {
    init?(string: String,relativeTo base: URL) { self.init(string:string.hasPrefix("/") ? base.absoluteString+string : string) }
    var absoluteURL: URL { self }
    var pathComponents: [String] { ["/"]+path.split(separator:"/").map(String.init) }
}
