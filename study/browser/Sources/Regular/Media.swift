import SwiftUI
import Foundation

struct ArrivingReply { let words: String; static func words(_ value:String) -> Self { .init(words:value) } }
extension URL {
    init?(string: String,relativeTo base: URL) { self.init(string:string.hasPrefix("/") ? base.absoluteString+string : string) }
    var absoluteURL: URL { self }
    var pathComponents: [String] { ["/"]+path.split(separator:"/").map(String.init) }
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
struct FileWait {
    enum Place { case notServed,ring,noAnswer,failed,lost }
    let place:Place? = nil, load=0, read=0
    func start() {}
    func answer(load: Int) {}
    @discardableResult func fail(_ error: Error) -> Bool {false}
    func readAgain() {}
}
extension EnvironmentValues {
}
struct FocusSlice<Content:View>:View {
    let margin: Double
    @ViewBuilder let content: Content
    var body: some View { content }
}
final class ReadingPlaceView: UIView {
    func noteReadingPlace(next: CGFloat) {}
}
extension View {
    func fileWait(_ wait: Binding<FileWait>,place: FileWait.Place?,name:String,quietInLoss:Bool=false,covers:Bool=false,retry:@escaping ()->Void) -> Self { self }
}
extension RegularStaffTheme.Web { static let border = Color.gray.opacity(0.2) }
struct LiveMessagePages { let pages: ChatPages, conversationID:String, sequence:Int, owner:ConversationOwner? }
final class ChatPages { var recording=false }
enum TextLink { static let ink=RegularStaffTheme.accent; static func styled(_ text:String) -> String { text } }
