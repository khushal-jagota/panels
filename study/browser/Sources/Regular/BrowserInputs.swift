import Foundation
import UIKit
import SwiftUI
enum UIResponder {
    static let keyboardWillShowNotification=Notification.Name("keyboardShow")
    static let keyboardWillHideNotification=Notification.Name("keyboardWillHide")
}
extension UIFontMetrics {func scaledFont(for font:UIFont)->UIFont{font}}
extension UIImage {func jpegData(compressionQuality:Double)->Data?{nil}}
protocol UIImagePickerControllerDelegate:AnyObject{}
@MainActor final class UIImagePickerController:UIViewController {
    enum Source {case camera}
    enum Quality {case typeHigh}
    enum InfoKey {case mediaURL,originalImage}
    static func isSourceTypeAvailable(_ source:Source)->Bool{false}
    weak var delegate:UIImagePickerControllerDelegate?
    var sourceType=Source.camera,mediaTypes:[String]=[],videoQuality=Quality.typeHigh
    override var content:AnyView{AnyView(Unsupported("Camera"))}
}
protocol UINavigationControllerDelegate:AnyObject{}
protocol QLPreviewItem {}
extension URL:QLPreviewItem {}
protocol QLPreviewControllerDataSource:AnyObject{}
@MainActor final class QLPreviewController:UIViewController {
    static func canPreview(_ url:URL)->Bool {false}
    weak var dataSource:QLPreviewControllerDataSource?
    override var content:AnyView{AnyView(Unsupported("Quick Look"))}
}
@MainActor final class UIActivityViewController:UIViewController {
    class Popover {weak var sourceView:UIView?}
    var popoverPresentationController:Popover?
    var completionWithItemsHandler:((String?,Bool,[Any]?,Error?)->Void)?
    init(activityItems:[Any],applicationActivities:[Any]?){super.init()}
    override var content:AnyView{AnyView(Unsupported("System sharing"))}
}
@MainActor class UIRefreshControl:UIView {
    enum Event {case valueChanged}
    func addTarget(_ target:AnyObject,action:@escaping(UIRefreshControl)->Void,for event:Event){}
    func endRefreshing(){}
}
struct NSLayoutConstraint {
    @MainActor static func activate(_ constraints:[Self]) {
        for c in constraints {c.apply()}
    }
    let apply:@MainActor ()->Void
    @MainActor struct Anchor {
        let view:UIView, axis:WritableKeyPath<CGRect,CGFloat>
        func constraint(equalToConstant value:CGFloat)->NSLayoutConstraint {
            .init {view.frame[keyPath:axis]=value}
        }
        func constraint(equalTo other:Anchor)->NSLayoutConstraint {
            constraint(equalToConstant:other.view.frame[keyPath:other.axis])
        }
    }
}
extension UIView {
    var centerXAnchor:NSLayoutConstraint.Anchor{.init(view:self,axis:\.origin.x)}
    var centerYAnchor:NSLayoutConstraint.Anchor{.init(view:self,axis:\.origin.y)}
    var widthAnchor:NSLayoutConstraint.Anchor{.init(view:self,axis:\.size.width)}
    var heightAnchor:NSLayoutConstraint.Anchor{.init(view:self,axis:\.size.height)}
}
final class UIScreenEdgePanGestureRecognizer:UIGestureRecognizer {
    enum Edges {case left}
    var edges=Edges.left
    init(target:AnyObject,action:(UIScreenEdgePanGestureRecognizer)->Void){}
    func translation(in view:UIView)->CGPoint{local}
    func velocity(in view:UIView)->CGPoint{.zero}
}
let NSURLErrorCancelled = -999
extension ShareLink where Label == Text {
    init(_ title:String,item:URL) {self.init(item:item){Text(title)}}
}
struct BrowserSubview:View,Identifiable {
    let id:Int,body:AnyView
}
extension SwiftUI.Group {
    @MainActor init<V:View,R:View>(subviews content:V,@ViewBuilder transform:([BrowserSubview])->R) {
        // TupleView stores the already type-erased children. Do not copy application rows.
        let children=(Mirror(reflecting:content).children.first(where:{$0.label=="content"})?.value as? [AnyView]) ?? [AnyView(content)]
        let views=children.enumerated().map{BrowserSubview(id:$0.offset,body:$0.element)}
        self.init {transform(views)}
    }
}
enum AVCaptureDevice {
    enum Media {case video}
    enum Permission {case authorized,notDetermined,denied,restricted}
    static func authorizationStatus(for type:Media)->Permission{.denied}
    static func requestAccess(for type:Media)async->Bool{false}
}
protocol DataScannerViewControllerDelegate:AnyObject{}
enum RecognizedItem {
    struct Code {let payloadStringValue:String?}
    case barcode(Code),text
}
@MainActor final class DataScannerViewController:UIViewController {
    enum Symbol {case qr}
    enum Kind {case barcode(symbologies:[Symbol])}
    enum Quality {case balanced}
    static let isSupported=false,isAvailable=false
    let isScanning=false
    weak var delegate:DataScannerViewControllerDelegate?
    init(recognizedDataTypes:[Kind],qualityLevel:Quality,recognizesMultipleItems:Bool=false,isHighFrameRateTrackingEnabled:Bool=false,isPinchToZoomEnabled:Bool=false,isGuidanceEnabled:Bool=false,isHighlightingEnabled:Bool){super.init()}
    func startScanning() throws {throw APIError(status:0,message:"Camera unavailable")}
    func stopScanning(){}
    override var content:AnyView{AnyView(Unsupported("Camera"))}
}
extension UIApplication {static let didBecomeActiveNotification=Notification.Name("becameActive")}
extension NotificationCenter { func publisher(for event:Notification.Name)->Notification.Name{event} }
extension View {
    func onReceive(_ event:Notification.Name,perform:@escaping (Notification)->Void)->some View {
        modifier(BrowserNotice(name:event,action:perform))
    }
}
private struct BrowserNotice:ViewModifier {
    let name:Notification.Name,action:(Notification)->Void
    @State private var token:NSObjectProtocol?
    func body(content:Content)->some View {
        content.onAppear {
            if token==nil {token=NotificationCenter.default.addObserver(forName:name,object:nil,queue:.main){note in action(note)}}
        }.onDisappear {if let token {NotificationCenter.default.removeObserver(token); self.token=nil}}
    }
}

// A browser has no Siri donation store. Fail before exporting any contact or picture.
struct Logger {
    let subsystem:String,category:String
    func info(_ message:String){}
    func error(_ message:String){print("Unavailable in the browser: "+category)}
}
struct INImage {let imageData:Data}
struct INSpeakableString {let spokenPhrase:String}
struct INSendMessageIntent {
    enum Kind {case outgoingMessageText}
    let recipients:[String]?,outgoingMessageType:Kind,content:String?,speakableGroupName:INSpeakableString
    let conversationIdentifier:String,serviceName:String?,sender:String?,attachments:[String]?
    func setImage(_ image:INImage,forParameterNamed key:KeyPath<Self,INSpeakableString>){}
}
final class INInteraction {
    enum Direction {case outgoing}
    var direction=Direction.outgoing,groupIdentifier=""
    init(intent:INSendMessageIntent,response:String?){}
    func donate() async throws{throw APIError(status:0,message:"Sharing needs an iPhone")}
    static func delete(with id:String)async throws{}
    static func deleteAll()async throws{}
}
extension Bundle {
    var bundleURL:URL {URL(fileURLWithPath:"/Preview.app")}
    init?(url:URL){guard url==Self.main.bundleURL else{return nil};self = .main}
}
final class UIGraphicsImageRendererFormat {var scale=1.0,opaque=true}
struct UIGraphicsImageRenderer {
    struct Drawing {func fill(_ rect:CGRect){}}
    let size:CGSize,format:UIGraphicsImageRendererFormat
    func pngData(actions:(Drawing)->Void)->Data{
        // No contact image leaves the preview. The interaction rejects donation.
        Data()
    }
}
extension UIColor {func setFill(){}}
extension UIImage {func draw(in rect:CGRect){}}
