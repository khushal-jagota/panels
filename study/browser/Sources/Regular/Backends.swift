import SwiftUI
import Foundation

struct UIImage {
    enum Mode { case alwaysTemplate, alwaysOriginal }
    let name: String
    init?(named name: String) { return nil }
    init?(data: Data) {guard let value=LocalPicture.name(data) else{return nil};name=value}
    init(local: String) { name = local }
    func withRenderingMode(_ mode: Mode) -> Self { self }
}
extension Image { init(uiImage: UIImage) { if uiImage.name=="arrow.down" {self.init(systemName:uiImage.name)} else {self.init(uiImage.name)} } }
extension TicketBackend.Account.Usage {func leftText()->String? {nil}}
