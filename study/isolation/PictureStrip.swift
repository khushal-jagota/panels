import SwiftUI
import Foundation

// Only error boundaries. No replacement content, layout or older app code.
extension EnvironmentValues {
    @Entry var pictureSet: PictureSet? = nil
}
struct PictureStrip: View {
    struct Place {
        var bleed: CGFloat = 0
        var trailing = false
        var radius: CGFloat = 10
    }
    init(_ pictures: [StripPicture], in set: PictureSet, place: Place, refused: Bool, preparing: Bool) {}
    var body: some View { Unsupported("PictureStrip.swift failed to compile") }
}
struct PlacedPicture: View {
    let picture: StripPicture
    let set: PictureSet
    var body: some View { Unsupported("PictureStrip.swift failed to compile") }
}
struct PicturedMessage<Attachment: View>: View {
    let source: MessagePictures.Source
    let textSize: RegularStaffMarkdownTextSize
    var inChat = false
    var spacing: CGFloat = 8
    var bleed: CGFloat = 0
    var livePages: LiveMessagePages? = nil
    @ViewBuilder let file: (Int) -> Attachment
    var body: some View { Unsupported("PictureStrip.swift failed to compile") }
}
struct TextWithPictures: View {
    let text: String
    let baseURL: URL
    var emphasizesFirstParagraph = false
    var bleed: CGFloat = 0
    var body: some View { Unsupported("PictureStrip.swift failed to compile") }
}
