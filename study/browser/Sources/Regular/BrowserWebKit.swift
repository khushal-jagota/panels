import SwiftUI
import Foundation
import UIKit

// The preview accepts only the app's closed document. Nothing interprets a
// WebKit script, opens a URL or gives the document access to the parent.
struct WKContentWorld {
    let name:String
    static let page=Self(name:"page")
    static func world(name:String)->Self {Self(name:name)}
}
struct WKUserScript {
    enum Point {case atDocumentStart,atDocumentEnd}
    init(source:String,injectionTime:Point,forMainFrameOnly:Bool,in world:WKContentWorld){}
}
struct WKFrameInfo {var isMainFrame:Bool}
struct WKScriptMessage {var webView:WKWebView?=nil;let name:String,body:Any,frameInfo:WKFrameInfo}
@MainActor protocol WKScriptMessageHandler:AnyObject {
    func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage)
}
protocol WKNavigationDelegate:AnyObject {}
protocol WKUIDelegate:AnyObject {}
struct WKNavigationAction {enum Kind {case linkActivated,other};var navigationType=Kind.other;let targetFrame:WKFrameInfo?,shouldPerformDownload:Bool,request:URLRequest}
struct WKNavigationResponse {let response:URLResponse,isForMainFrame:Bool;let canShowMIMEType:Bool}
enum WKNavigationActionPolicy {case allow,cancel,download}
typealias WKNavigationResponsePolicy=WKNavigationActionPolicy
enum WKPermissionDecision {case deny}
struct WKSecurityOrigin {}
struct WKMediaCaptureType {}
extension CocoaError.Code {static var featureUnsupported:CocoaError.Code{.fileReadUnknown}}
struct WKContentRuleListStore {
    static func `default`()->Self? {Self()}
    struct Rules {let closed:Bool}
    func compileContentRuleList(forIdentifier id:String,encodedContentRuleList source:String)async throws->Rules? {
        guard !source.isEmpty else{return nil}
        return Rules(closed:id=="closed-page")
    }
}
@MainActor final class WKUserContentController {
    private(set) var closed=false
    private weak var receiver:WKScriptMessageHandler?
    func add(_ rules:WKContentRuleListStore.Rules){closed=rules.closed}
    func add(_ target:WKScriptMessageHandler,contentWorld:WKContentWorld,name:String){
        if contentWorld.name=="panels-card",name=="sealedPage"{receiver=target}
    }
    func addUserScript(_ script:WKUserScript){}
    func report(_ body:[String:Any]) {
        receiver?.userContentController(self,didReceive:.init(name:"sealedPage",body:body,frameInfo:.init(isMainFrame:true)))
    }
}
@MainActor final class WKWebViewConfiguration {
    final class Preferences {var javaScriptCanOpenWindowsAutomatically=false}
    let preferences=Preferences()
    var allowsInlineMediaPlayback=false
    private var sources:[String:WKURLSchemeHandler]=[:]
    func setURLSchemeHandler(_ source:WKURLSchemeHandler,forURLScheme name:String){sources[name]=source}
    struct Store {static func nonPersistent()->Self{Self()}}
    enum Media {case all}
    var websiteDataStore=Store.nonPersistent()
    var mediaTypesRequiringUserActionForPlayback=Media.all
    let userContentController=WKUserContentController()
}
@MainActor final class WKWebView:UIView {
    var isOpaque=false,url:URL?
    let scrollView=UIScrollView()
    weak var navigationDelegate:WKNavigationDelegate?
    weak var uiDelegate:WKUIDelegate?
    var allowsLinkPreview=false
    private let bridge:WKUserContentController
    private(set) var document="",issue="",locked=false,points=120.0
    var form=false
    init(frame:CGRect,configuration:WKWebViewConfiguration){
        bridge=configuration.userContentController
        super.init(frame:frame)
    }
    func loadHTMLString(_ outer:String,baseURL:URL?) {
        issue="Only an offline closed page is available"
        let frames=outer.components(separatedBy:" srcdoc=\"")
        guard baseURL==nil,bridge.closed,frames.count==2,
              let source=frames.last?.components(separatedBy:"\"").first else{return}
        let html=source.replacing("&lt;",with:"<").replacing("&gt;",with:">").replacing("&quot;",with:"\"")
            .replacing("&#39;",with:"'").replacing("&amp;",with:"&")
        guard escapedHTML(html)==source else{return}
        let css=html.components(separatedBy:"<style").dropFirst().prefix(2).compactMap{ part -> String? in
            guard let start=part.firstIndex(of:">") else{return nil}
            return String(part[part.index(after:start)...]).components(separatedBy:"</style>").first
        }.joined(separator:"\n")
        let pages=html.components(separatedBy:"<body data-page=\"")
        guard css.contains("--"),css.contains("button"),pages.count==2,
              let fragment=pages.last?.components(separatedBy:"\"").first,!fragment.isEmpty else{return}
        let parts=html.hasPrefix("<!doctype html><html data-panels-parts") ? "parts:" : "plain:"
        document=parts+Data(fragment.utf8).base64EncodedString()+":"+css
        issue=""
    }
    func measured(_ height:Double) {
        points=max(1,height-22)
        bridge.report(["kind":"height","height":height])
        bridge.report(["kind":"ready"])
    }
    // Only named host operations are accepted. No JavaScript evaluator.
    func callAsyncJavaScript(_ command:String,arguments:[String:Any]=[:],in frame:WKFrameInfo?,in world:WKContentWorld,
                             completionHandler:((Result<Any,Error>)->Void)?=nil) {
        guard world.name=="panels-card" else{return}
        switch command {
        case "return true": if issue.isEmpty {completionHandler?(.success(true))}
        case "return panelsAnswersKind()":completionHandler?(.success(form ? "form":""))
        case "panelsLock(fields, true)":locked=true
        case "panelsLock(null, false)":locked=false
        case "panelsHold(held)":break
        default:issue="This web view operation requires WebKit"
        }
    }
}
extension SealedFrame {
    func showPictures(at y:CGFloat){} // The sandbox blocks remote pictures.
}

// File browsing stays offline. Do not give a URL from a branch to a browser.
@MainActor protocol WKURLSchemeHandler:AnyObject {}
@MainActor protocol WKURLSchemeTask:AnyObject {
    var request:URLRequest{get}
    func didFailWithError(_ error:Error)
    func didReceive(_ data:Data)
    func didReceive(_ response:URLResponse)
    func didFinish()
}
protocol WKDownloadDelegate:AnyObject {}
final class WKDownload {weak var delegate:WKDownloadDelegate?}
final class WKNavigation {}
struct WKWindowFeatures {}
extension WKContentWorld {static let defaultClient=Self(name:"client")}
extension WKWebView {
    enum Option {case new}
    struct Change<V>{var newValue:V?}
    func observe<V>(_ path:KeyPath<WKWebView,V>,options:Set<Option>,handler:@escaping (WKWebView,Change<V>)->Void)->NSKeyValueObservation{.init()}
    var canGoBack:Bool {false}
    var canGoForward:Bool {false}
    func goBack(){}
    func goForward(){}
    @discardableResult func load(_ request:URLRequest)->WKNavigation? {
        issue="Remote pages and offline copies require WebKit"
        return nil
    }
    func reload()->WKNavigation? {nil}
    func evaluateJavaScript(_ script:String,completionHandler:((Any?,Error?)->Void)?=nil) {
        completionHandler?(nil,APIError(status:0,message:"No script runtime in this preview"))
    }
}
