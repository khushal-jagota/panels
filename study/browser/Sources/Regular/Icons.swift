import SwiftUI
import Foundation

extension UIImage {
    func preparingForDisplay()->Self? {self}
    var cgImage:CGImage? {.init(name:name)}
    init(cgImage:CGImage){self.init(local:cgImage.name)}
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
extension ServerReadFailure {var message:String {note}}
