import Foundation
import SwiftUI
import UIKit
import WebKit

struct ArtifactBrowser {
    let canGoBack=false,canGoForward=false
    func goBack(){}
    func goForward(){}
}
struct ArtifactPageSource {
    let pageURL:URL,isClosed:Bool
    init?(client:APIClient,target:ArtifactTarget,isClosed:Bool){return nil}
    func remote(_ url:URL)->URL {url}
}
extension APIClient {
}
func ArtifactWebView(url:URL,baseURL:URL,browser:ArtifactBrowser,source:ArtifactPageSource?,desktopPreview:Bool,reloadSignal:Int,failed:(String)->Void,arriving:()->Void,textReady:()->Void,ready:()->Void,reload:()->Void,navigated:(URL)->Void,openExternal:(URL)->Void,edgeSwipe:()->Void,pageFailed:(Error)->Void,otherFailed:(Error)->Void,processEnded:()->Void,loaded:(URL,[URL])->Void,heard:(PageAnswers.Message,URL)->[PageAnswers.Field]?,asksToOpen:(URL)->Void)->some View {Unsupported("Remote HTML and offline copies")}
func ArtifactURLShareSheet(url:URL)->some View {Unsupported("Sharing")}
typealias NSURL=URL
enum QLPreviewController {static func canPreview(_ url:URL)->Bool {false}}
struct PDFDocument {let url:URL}
final class PDFView:UIView {
    enum Mode {case singlePageContinuous}
    var displayMode:Mode = .singlePageContinuous,autoScales=false,document:PDFDocument?
}
func ArtifactSystemPreview(url:URL,owner:ArtifactDocument)->some View {Unsupported("Quick Look")}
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
