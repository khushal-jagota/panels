import SwiftUI
import Foundation

struct ConversationBody {
    struct Piece: Equatable {
        var piece: String, text: String?, fileName: String?
        var storedFileId: String?, mediaType: String?
        var width: Int? = 820, height: Int? = 616
        var isImage: Bool { piece=="image" }
        var isVideo: Bool { piece=="video" }
    }
}
enum FileOpening: Equatable {
    case image, video, file
    static func chat(_ name: String,image: Bool,video: Bool) -> Self { image ? .image : video ? .video : .file }
    static func sealedPage(_ url: URL?,name:String) -> URL? { url }
}
struct ConversationItem {
    struct LinkedMedia: Equatable { var kind:String, width:Int?, height:Int? }
    var linkedMedia: [String:LinkedMedia?]?
}
struct ConversationRow {
    let item: ConversationItem?, id:String, pieces:[ConversationBody.Piece], text:String, attachments:[ConversationSend.Piece], own:Bool
}
struct ArrivingReply { let words: String; static func words(_ value:String) -> Self { .init(words:value) } }
struct ArtifactTarget: Equatable {
    let title: String, id: String
    static func from(_ url: URL,baseURL: URL,title:String?=nil) -> Self? { nil }
}
enum ArtifactInlineMedia {
    static func isVideo(_ target: ArtifactTarget) -> Bool { false }
    static func isPhoto(_ target: ArtifactTarget) -> Bool { false }
}
enum ArtifactLink { static func sameServer(_ a: URL,_ b: URL) -> Bool { a.host==b.host } }
extension URL {
    init?(string: String,relativeTo base: URL) { self.init(string:string.hasPrefix("/") ? base.absoluteString+string : string) }
    var absoluteURL: URL { self }
    var pathComponents: [String] { ["/"]+path.split(separator:"/").map(String.init) }
}
struct ConversationFileLink {
    let conversation: String, file: String
    var id: String { StripPicture.path(conversation,file) }
    init?(_ url: URL,baseURL: URL,label:String) {
        guard url.host==baseURL.host,url.pathComponents.count==7 else { return nil }
        conversation=url.pathComponents[4]; file=url.pathComponents[6]
    }
    func metadata(_ client: APIClient) async throws -> ConversationItem.LinkedMedia? { nil }
}
struct SmallPicture {
    let image=UIImage(local:"lake.svg"), size=CGSize(width:820,height:616)
    static func read<T>(_ source:T,scale:CGFloat) -> Self? { nil }
}
struct SmallPictures {
    subscript(_ key:String)->SmallPicture? { key.hasSuffix("/lake") ? .init() : nil }
    func keep(_ image:SmallPicture,_ key:String) {}
    func forget(_ key:String) {}
    func read(_ key:String,load:() async throws -> SmallPicture) async throws -> SmallPicture { try await load() }
}
extension AppStore { var smallPictures: SmallPictures { .init() } }
extension APIClient {
    var baseURL: URL { URL(string:"https://demo.example.org")! }
    func pictureURL(_ picture: StripPicture) throws -> URL { URL(string:baseURL.absoluteString+picture.key)! }
    func smallPicture(_ picture:StripPicture,scale:CGFloat,isCover:Bool) async throws -> SmallPicture { throw APIError(status:404) }
}
struct DemoFile { let localURL:URL }
func loadArtifact(_ target: ArtifactTarget, client: APIClient,shown: URL?,arriving: ()->Void, display:(DemoFile) async throws -> Void) async throws { throw APIError(status:404) }
struct FileWait {
    enum Place { case notServed }
    let place:Place? = nil, load=0, read=0
    func start() {}
    func answer(load: Int) {}
    func fail(_ error: Error) {}
    func readAgain() {}
}
struct ConversationRowViewport {
    static let space = "row"
    func strip(_ set: PictureSet,takes: CGFloat) {}
    func strip(_ set: PictureSet,startsAt: CGFloat) {}
}
extension EnvironmentValues {
    @Entry var conversationRowViewport: ConversationRowViewport? = nil
}
struct FocusSlice<Content:View>:View {
    let margin: Double
    @ViewBuilder let content: Content
    var body: some View { content }
}
final class ReadingPlaceView: UIView {
    var isUserInteractionEnabled=false
    var bounds: CGRect { .zero }
    func noteReadingPlace(next: CGFloat) {}
}
extension View {
    func fileWait(_ wait: Binding<FileWait>,place: FileWait.Place?,name:String,quietInLoss:Bool,retry:@escaping ()->Void) -> Self { self }
}
struct RefusedMedia: ViewModifier {
    let refused:Bool,picture:Bool,radius:CGFloat
    func body(content:Content) -> some View { content.opacity(refused ? 0.6 : 1) }
}
extension RegularStaffTheme.Web { static let border = Color.gray.opacity(0.2) }
struct LiveMessagePages { let pages: ChatPages, conversationID:String, sequence:Int, owner:ConversationOwner? }
final class ChatPages { var recording=false }
enum TextLink { static let ink=RegularStaffTheme.accent; static func styled(_ text:String) -> String { text } }
extension InlineMarkdown { static func render(_ text:String,baseURL:URL?) -> AttributedString { AttributedString(text) }; static func render(_ text:String,baseURL:URL) -> String { text } }
enum RegularStaffMarkdownTextSize { case conversation }
struct RegularStaffMarkdown: View {
    let source:String,baseURL:URL
    var textSize:RegularStaffMarkdownTextSize = .conversation
    var inChat=false
    var livePages:LiveMessagePages?=nil
    var emphasizesFirstParagraph=false
    var inPlace=false
    var body: some View {
        VStack {
            Text(source).font(.subheadline).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)
            if source.contains("**") || source.contains("[") { Unsupported("Markdown formatting") }
        }
    }
}
struct OpensPictures: ViewModifier {
    let set: PictureSet,pictures:[StripPicture]
    func body(content: Content) -> some View {
        content.onAppear { set.show(pictures) }
            .sheet(isPresented:Binding(get:{ set.opened != nil },set:{ if !$0 { set.opened=nil } })) {
                VStack {
                    Button("Close") { set.opened=nil }
                    Image("lake.svg").resizable().scaledToFit()
                }
            }
    }
}
