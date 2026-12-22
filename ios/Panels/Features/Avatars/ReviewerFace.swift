import SwiftUI
import UIKit

/// What face stands beside a Reviewer role: the User, a staff member, or a short dash for None.
enum ReviewerAvatar: Equatable, Sendable {
    case user
    case staff(AvatarOwner)
    case none

    /// Maps a Reviewer principal (or nil for None) to its face.
    /// Only `owner` maps to the User; `chief` maps to `.chief`; `manager` maps to `.manager(id)`.
    static func forReviewer(_ principal: Principal?) -> ReviewerAvatar {
        guard let principal else { return .none }
        switch principal.kind {
        case "owner": return .user
        case "chief": return .staff(.chief)
        case "manager": return .staff(.manager(principal.id))
        default: return .none
        }
    }
}

/// The plain User character at one small size. Switches immediately when the theme changes.
struct UserAvatarView: View {
    let size: CGFloat
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.displayScale) private var scale

    var body: some View {
        let theme: FeltPainter.UserTheme = colorScheme == .dark ? .dark : .light
        let image = FeltPainter.shared.userImage(points: size, scale: scale, theme: theme)
        Image(decorative: image, scale: CGFloat(image.width) / size)
            .interpolation(.high)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
            .task(id: "\(size).\(scale)") {
                // Keep the other theme warm so a theme switch draws from cache.
                let other: FeltPainter.UserTheme = theme == .dark ? .light : .dark
                let (size, scale) = (size, scale)
                await Task.detached(priority: .utility) {
                    _ = FeltPainter.shared.userImage(points: size, scale: scale, theme: other)
                }.value
            }
    }
}

/// The face of one Reviewer choice: User, Manager, The Boss, or a short dash for None.
/// Decorative only; the role text beside it owns the accessible name.
struct ReviewerFaceView: View {
    let avatar: ReviewerAvatar
    let size: CGFloat
    /// True in lists so "None" lines up with roles that have a face; false on the button.
    var showDashForNone = true

    var body: some View {
        Group {
            switch avatar {
            case .user:
                UserAvatarView(size: size)
            case .staff(let owner):
                FeltAvatarView(owner: owner, size: size, role: .still)
            case .none:
                if showDashForNone {
                    Capsule()
                        .fill(PanelsTheme.Web.secondary)
                        .frame(width: size * 0.5, height: max(1.5, size * 0.075))
                        .frame(width: size, height: size)
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// Decides from width, stage label, mark presence, Reviewer title and text size whether a stage
/// header row has room for a 20 pt Reviewer face without wrapping.
enum StageHeaderFit {
    static let buttonFaceSize: CGFloat = 20
    static let sheetFaceSize: CGFloat = 24

    static func requiredWidth(label: String, hasMark: Bool, reviewerTitle: String? = nil, dynamicTypeSize: DynamicTypeSize) -> CGFloat {
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(dynamicTypeSize))
        let metrics = UIFontMetrics(forTextStyle: .body)
        let labelFont = UIFont.systemFont(ofSize: metrics.scaledValue(for: PanelsTheme.Web.bodySize, compatibleWith: traits), weight: .semibold)
        let regularKeyFont = UIFont.systemFont(ofSize: metrics.scaledValue(for: PanelsTheme.TypeScale.smallestSize, compatibleWith: traits), weight: .regular)
        let mediumKeyFont = UIFont.systemFont(ofSize: metrics.scaledValue(for: PanelsTheme.TypeScale.smallestSize, compatibleWith: traits), weight: .medium)

        let labelWidth = ceil((InlineMarkdown.label(label) as NSString).size(withAttributes: [.font: labelFont]).width)
        let reviewerWordWidth = ceil(("Reviewer" as NSString).size(withAttributes: [.font: regularKeyFont]).width)
        var roleWidth = max(
            ceil(("Manager" as NSString).size(withAttributes: [.font: mediumKeyFont]).width),
            ceil(("The Boss" as NSString).size(withAttributes: [.font: mediumKeyFont]).width)
        )
        if let reviewerTitle {
            let titleWidth = ceil((InlineMarkdown.label(reviewerTitle) as NSString).size(withAttributes: [.font: mediumKeyFont]).width)
            roleWidth = max(roleWidth, titleWidth)
        }

        // Left: 12 pt padding each side + 10 pt before Spacer (+ 9 pt mark and 10 pt gap when present) + label.
        let leftWidth: CGFloat = 24 + (hasMark ? 29 : 10) + labelWidth
        // Right: 12 pt padding each side + "Reviewer" + 8 pt gap + 20 pt face + 4 pt gap + widest role or title.
        let rightWidth: CGFloat = 24 + reviewerWordWidth + 8 + buttonFaceSize + 4 + roleWidth
        // 8 pt gap between stage name and Reviewer button.
        return leftWidth + 8 + rightWidth
    }

    static func showsFace(availableWidth: CGFloat, label: String, hasMark: Bool, reviewerTitle: String? = nil, dynamicTypeSize: DynamicTypeSize) -> Bool {
        guard !dynamicTypeSize.isAccessibilitySize, availableWidth > 0 else { return false }
        return requiredWidth(label: label, hasMark: hasMark, reviewerTitle: reviewerTitle, dynamicTypeSize: dynamicTypeSize) <= availableWidth
    }
}
