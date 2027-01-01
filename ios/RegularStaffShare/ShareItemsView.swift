import SwiftUI

private typealias Palette = RegularStaffTheme.Web

struct ShareItemsView: View {
    let model: ShareModel

    var body: some View {
        if !model.items.isEmpty {
            let media = model.items.filter(\.isMedia)
            VStack(alignment: .leading, spacing: 8) {
                if media.count == 1 { ShareMediaView(item: media[0], alone: true) }
                else if media.count > 1 {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 4), spacing: 6) {
                        ForEach(media) { ShareMediaView(item: $0, alone: false) }
                    }
                }
                ForEach(media) { ShareMediaFailure(item: $0) }
                ForEach(model.items.filter { !$0.isMedia }) { ShareItemCard(item: $0) }
            }
            .padding(.bottom, 20)
        }
    }
}

private struct ShareMediaFailure: View {
    let item: ShareItem

    var body: some View {
        if item.error != nil {
            Text(left).font(.system(size: 13)).foregroundStyle(Palette.error).padding(.horizontal, 2)
        }
    }

    private var left: String {
        let thing = item.kind == .video ? "This video" : "This photo"
        return thing + (item.tooLarge ? " is too large to include." : " could not be included.") + " The rest will send."
    }
}

private struct ShareMediaView: View {
    let item: ShareItem
    let alone: Bool

    var body: some View {
        picture
            .accessibilityElement()
            .accessibilityLabel(item.kind == .video ? "Video" : "Photo")
    }

    @ViewBuilder private var picture: some View {
        if !alone {
            ShareStyle.tile.aspectRatio(1, contentMode: .fit)
                .overlay { if let preview = item.preview { Image(decorative: preview, scale: 1).resizable().scaledToFill() } }
                .overlay(alignment: .bottomLeading) { badge }
                .overlay { state }
                .clipShape(RoundedRectangle(cornerRadius: 10))
        } else if let preview = item.preview {
            Image(decorative: preview, scale: 1).resizable().scaledToFit()
                .overlay(alignment: .bottomLeading) { badge }
                .overlay { state }
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .frame(maxWidth: .infinity, maxHeight: 176, alignment: .leading)
        } else {
            ShareStyle.tile.frame(width: 132, height: 176)
                .overlay { state }
                .clipShape(RoundedRectangle(cornerRadius: 12))
        }
    }

    @ViewBuilder private var badge: some View {
        if item.kind == .video, let duration = item.duration {
            HStack(spacing: 4) {
                Image(systemName: "play.fill").font(.system(size: 9))
                Text(Self.length(duration))
            }
            .font(.system(size: 12, weight: .semibold)).monospacedDigit().foregroundStyle(.white)
            .shadow(color: .black.opacity(0.6), radius: 3, y: 1)
            .padding(6)
        }
    }

    @ViewBuilder private var state: some View {
        if item.preparing {
            Color.black.opacity(0.45)
        } else if item.error != nil {
            Color.black.opacity(0.55).overlay {
                Image(systemName: "exclamationmark.triangle").font(.system(size: 22)).foregroundStyle(Color(hex: 0xf0c9c6))
            }
        }
    }

    private static func length(_ seconds: Double) -> String {
        let whole = Int(seconds.rounded())
        return "\(whole / 60):" + String(format: "%02d", whole % 60)
    }
}

private struct ShareItemCard: View {
    let item: ShareItem

    var body: some View {
        switch item.kind {
        case .text where item.error == nil:
            Text(InlineMarkdown.label(item.text ?? "")).font(.system(size: 15)).foregroundStyle(Palette.text).lineLimit(6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14).padding(.vertical, 12)
                .regularStaffCard(Palette.surface2, radius: 12)
        case .link where item.unreadableLink:
            row(title: item.title ?? "Link", detail: "Unreadable link", failed: true) {
                Image(systemName: "link").foregroundStyle(Palette.errorText)
            }
        case .link:
            let address = item.text ?? "", host = Self.host(item.text)
            row(title: item.title.map(InlineMarkdown.label) ?? host, detail: item.title == nil ? address : host, failed: false) {
                Text(host.prefix(1).uppercased()).font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.tertiary)
            }
        default:
            let failure = item.error == nil ? nil : item.tooLarge ? "Too large to include" : "Could not be included"
            row(title: item.name.isEmpty ? "File" : item.name, detail: failure ?? item.detail, failed: failure != nil) {
                Image(systemName: "doc").font(.system(size: 20)).foregroundStyle(Palette.tertiary)
            }
        }
    }

    private func row(title: String, detail: String?, failed: Bool, @ViewBuilder icon: () -> some View) -> some View {
        HStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 8).fill(ShareStyle.iconFill).frame(width: 44, height: 44).overlay { icon() }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 15, weight: .medium)).foregroundStyle(Palette.strong).lineLimit(1)
                if let detail { Text(detail).font(.system(size: 13)).foregroundStyle(failed ? Palette.error : Palette.tertiary).lineLimit(1) }
            }
            Spacer(minLength: 0)
        }
        .padding(10).frame(minHeight: 64)
        .regularStaffCard(Palette.surface2, radius: 12)
    }

    private static func host(_ link: String?) -> String {
        let host = link.flatMap(URL.init(string:))?.host() ?? link ?? ""
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }
}
