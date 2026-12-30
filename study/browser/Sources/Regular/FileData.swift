import Foundation
import SwiftUI
import UIKit
import WebKit

struct ArtifactDocument {
    let remoteURL=URL(string:"https://demo.example.org/files/chief/Lake%20poster.md")!
    var localURL:URL {remoteURL}
    let previewOnly=false
    let text:String?="# Lake poster\n\nDraw a **white boat** on the lake.\n\n- Add a red stripe.\n- Keep the sky clear."
}
func loadArtifact(_ target: ArtifactTarget, client: APIClient,shown: ArtifactDocument?,arriving: ()->Void, display:(ArtifactDocument) async throws -> Void) async throws {
    guard target.path=="Lake poster.md" else {throw APIError(status:404)}
    arriving()
    try await display(ArtifactDocument())
}
enum NotificationDestination {case ticket(String),orchestrator(String),chief,settings,review}
enum NotificationRouting {
    static func origin(_ url:String)->String? {url}
    static func linkDestination(_ path:String)->NotificationDestination? {nil}
}
struct NotificationOpen {let id:UUID,serverURL:String,destination:NotificationDestination}
extension DemoConnection {enum State {case connected,lost};var state:State{.connected}}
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
struct PageAccess {static let shared=Self();let asksFirst=true;func last(_ server:String)async->Self? {nil}}
struct ArtifactCopies {
    static let shared=Self()
    func open(server:String,id:String)async->URL?{nil}
    func remove(server:String,id:String)async{}
}
extension APIClient {
    func refreshPageCopy(_ target:ArtifactTarget,files:[URL])async->Bool {false}
    func savedArtifactDocument(_ target:ArtifactTarget)async->ArtifactDocument? {nil}
}
struct AnswersGo {
    enum File {case artifact(ConversationOwner)}
    let scope:String=""
    init?(_ dock:ArtifactDock,file:File,session:ReviewSession?,store:AppStore,conversationID:String?){return nil}
}
extension KeptAnswers {func hear(_ message:String,in scope:String,page:String,name:String)->String?{nil}}
func ArtifactWebView(url:URL,baseURL:URL,browser:ArtifactBrowser,source:ArtifactPageSource?,desktopPreview:Bool,reloadSignal:Int,failed:(String)->Void,arriving:()->Void,textReady:()->Void,ready:()->Void,reload:()->Void,navigated:(URL)->Void,openExternal:(URL)->Void,edgeSwipe:()->Void,pageFailed:(Error)->Void,otherFailed:(Error)->Void,processEnded:()->Void,loaded:(URL,[URL])->Void,heard:(String,URL)->String?,asksToOpen:(URL)->Void)->some View {Unsupported("Remote HTML and offline copies")}
func ArtifactURLShareSheet(url:URL)->some View {Unsupported("Sharing")}
func TicketArtifactDecision(ticketID:String,source:TicketProposal)->some View {Unsupported("File decision")}
struct ReviewArtifactDock:ViewModifier {
    let itemID:String,isMessage:Bool
    func body(content:Content)->some View{VStack{content;Unsupported("File decision")}}
}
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
extension AnsweredPage {static func key(sequence:Int,place:Int)->String {"\(sequence):\(place)"}}
extension ServerReadFailure {static func isPassing(_ error:Error)->Bool{false}}
extension UIApplication {func open(_ url:URL){print("Unsupported in preview • external links")}}
extension View {
    func asksToOpen(_ link:Binding<URL?>,open:@escaping(URL)->Void)->some View {
        alert("Open this link?", isPresented:Binding(get:{link.wrappedValue != nil}, set:{if !$0 {link.wrappedValue=nil}})){
            Button("Open"){if let url=link.wrappedValue {open(url)}}
            Button("Cancel", role:.cancel){}
        } message:{Text(link.wrappedValue?.absoluteString ?? "")}
    }
}
extension AppStore {func conversationID(of owner:ConversationOwner)async throws->String {"demo"}}
