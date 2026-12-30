import SwiftUI
import Foundation

// The fixture service returns a cached still from our web app's Felt renderer.
struct CGImage:Sendable {
    let name:String
    var width=96
    func cropping(to rect:CGRect)->Self? {nil}
}
extension UIImage {
    func preparingForDisplay()->Self? {self}
    var cgImage:CGImage? {.init(name:name)}
    init(cgImage:CGImage){self.init(local:cgImage.name)}
}
extension Image {
    init(decorative image:CGImage,scale:CGFloat){self.init(image.name)}
}
enum AvatarOwner {case chief,manager(String)}
struct AvatarsResponse {}
enum AvatarResources {static let all=AvatarsResponse()}
struct AvatarDrafts {
    static let shared=Self()
    func shown(_ owner:AvatarOwner,in response:AvatarsResponse?)->AvatarOwner? {owner}
}
struct FeltPainter {
    static let shared=Self()
    enum Role {case still,settled,head,hero}
    enum MarkStep {case lit,rest}
    struct Look {
        let key="wizard"
        init(_ value:AvatarOwner,markStep:MarkStep?){}
    }
    func cached(_ look:Look,points:CGFloat,scale:CGFloat,role:Role)->CGImage? {CGImage(name:"avatar.png")}
    func image(_ look:Look,points:CGFloat,scale:CGFloat,role:Role)throws->CGImage {CGImage(name:"avatar.png")}
}
struct ConnectionServiceIndex {
    struct Entry {var ways:[String]=[],icon:[Double]?=nil}
    let byID=[String:Entry]()
    init(_ list:[String]){}
}
extension APIClient {func connectionServices() async throws->[String] {[]}}
extension ServerReadFailure {var message:String {note}}
