import Foundation
import SwiftUI
import UIKit
import WebKit

typealias NSURL=URL
struct PDFDocument {let url:URL}
final class PDFView:UIView {
    enum Mode {case singlePageContinuous}
    var displayMode:Mode = .singlePageContinuous,autoScales=false,document:PDFDocument?
}
extension URLComponents {var percentEncodedFragment:String? {get {fragment} set {fragment=newValue}}}
extension String {var lastPathComponent:String {String(split(separator:"/").last ?? "")}}
extension Substring {var removingPercentEncoding:String? {String(self).removingPercentEncoding}}
extension URL {
    private var credentials:String? {
        guard let separator=absoluteString.range(of:"://"),let host=absoluteString[separator.upperBound...].split(separator:"/").first,let at=host.lastIndex(of:"@") else{return nil}
        return String(host[..<at])
    }
    var user:String? {credentials?.split(separator:":").first.map(String.init)}
    var password:String? {credentials?.split(separator:":").dropFirst().first.map(String.init)}
}
extension UIApplication {func open(_ url:URL){print("Unsupported in preview • external links")}}
