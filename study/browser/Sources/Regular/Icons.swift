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
enum AvatarResources {
    static let character=Avatar(character:"wizard",eyes:"deadpan")
    static let entry=AvatarEntry(id:"lake",avatar:character,avatarDefault:character,colour:"colour-gold",colourDefault:"colour-gold")
    static let all=AvatarsResponse(chief:entry,managers:[entry])
}
@Observable final class AvatarDrafts {
    var drafts:[AvatarOwner:AvatarLook]=[:]
    var saved:[AvatarOwner:AvatarLook]=[:]
    static let shared=AvatarDrafts()
    func shown(_ owner:AvatarOwner,in response:AvatarsResponse?)->AvatarLook? {drafts[owner] ?? saved[owner] ?? response?.entry(owner)?.look}
}
struct FeltPainter {
    static let shared=Self()
    enum Role {case still,settled,head,hero,choice,eyes}
    enum MarkStep {case lit,rest}
    struct Look {
        let key:String
        init(_ value:AvatarLook,markStep:MarkStep?=nil){self.init(value.avatar,colour:value.colour)}
        init(_ avatar:Avatar,colour:String){key=[AvatarCatalog.characters.firstIndex(of:avatar.character) ?? 0,AvatarCatalog.eyes.firstIndex(of:avatar.eyes) ?? 0,AvatarCatalog.colours.firstIndex(of:colour) ?? 0].map{String($0)}.joined(separator:"-")}
    }
    func cached(_ look:Look,points:CGFloat,scale:CGFloat,role:Role)->CGImage? {CGImage(name:"avatar.png?"+look.key+"-"+String(describing:role)+"-"+String(Int(points)))}
    func image(_ look:Look,points:CGFloat,scale:CGFloat,role:Role)throws->CGImage {CGImage(name:"avatar.png?"+look.key+"-"+String(describing:role)+"-"+String(Int(points)))}
}
extension ServerReadFailure {var message:String {note}}
