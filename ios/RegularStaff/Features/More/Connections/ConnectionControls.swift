import SwiftUI

/// The small key at the end of a row: "Connect", "Sign in again", "Copy".
struct ConnectionKeyStyle: ButtonStyle {
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .regularStaffScaledFont(size: 13, relativeTo: .footnote, weight: .semibold)
            .lineLimit(typeSize.isAccessibilitySize ? nil : 1).fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: true)
            .foregroundStyle(RegularStaffTheme.text)
            .padding(.horizontal, 11).frame(minHeight: 30)
            .background(RegularStaffTheme.Item.control, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.md))
            .opacity(!isEnabled ? 0.38 : configuration.isPressed ? 0.7 : 1)
            .contentShape(Rectangle().inset(by: -7))
            .animation(RegularStaffTiming.state.animation, value: configuration.isPressed)
    }
}

/// The full-width buttons of the Connect sheet and of an open key.
struct ConnectionButtonStyle: ButtonStyle {
    enum Kind { case primary, plain, quiet }
    var kind = Kind.primary
    var color: Color? = nil
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .regularStaffScaledFont(size: 15, relativeTo: .subheadline, weight: .semibold).multilineTextAlignment(.center)
            .foregroundStyle(color ?? (kind == .primary ? RegularStaffTheme.ink : RegularStaffTheme.strong))
            .padding(.horizontal, RegularStaffTheme.Space.md).padding(.vertical, RegularStaffTheme.Space.sm)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background(kind == .primary ? RegularStaffTheme.accent : kind == .plain ? RegularStaffTheme.Item.control : .clear,
                        in: RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.lg))
            .contentShape(Rectangle())
            .opacity(!isEnabled ? 0.38 : configuration.isPressed ? 0.7 : 1)
            .animation(RegularStaffTiming.state.animation, value: configuration.isPressed)
    }
}

struct SheetCloseButton: View {
    let close: () -> Void
    var body: some View {
        Button(action: close) {
            Image(systemName: "xmark").font(.system(size: 14, weight: .semibold)).foregroundStyle(RegularStaffTheme.muted)
                .frame(width: 30, height: 30).background(RegularStaffTheme.Item.control, in: Circle())
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityLabel("Close")
    }
}

struct SignInAgainKey: View {
    let name: String
    let action: () -> Void
    var body: some View {
        Button(action: action) { Label("Sign in again", systemImage: "arrow.right.to.line").labelStyle(TightLabel()) }
            .buttonStyle(ConnectionKeyStyle())
            .accessibilityLabel("Sign in again to \(name)")
    }
    private struct TightLabel: LabelStyle {
        func makeBody(configuration: Configuration) -> some View { HStack(spacing: 5) { configuration.icon; configuration.title } }
    }
}

struct AllowOnMacKey: View {
    let name: String
    let action: () -> Void
    var body: some View { Button("Allow", action: action).buttonStyle(ConnectionKeyStyle()).accessibilityLabel("\(name), no access. Allow") }
}

/// Allow, Ask first or Off, for one tool or for a group.
struct ToolChoiceControl: View {
    let label: String
    let choice: ConnectionToolChoice?
    let set: (ConnectionToolChoice) -> Void
    var body: some View {
        HStack(spacing: 0) {
            ForEach(ConnectionToolChoice.allCases, id: \.self) { option in
                let isOn = option == choice
                Button { if !isOn { Haptics.play(.press); set(option) } } label: {
                    Image(systemName: option.symbol).font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(isOn ? RegularStaffTheme.strong : RegularStaffTheme.faint)
                        .frame(width: 44, height: 40)
                        .background(isOn ? RegularStaffTheme.selectedPart : .clear, in: RoundedRectangle(cornerRadius: 10))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(option.label), \(label)").accessibilityAddTraits(isOn ? .isSelected : [])
                .accessibilityIdentifier("connection-choice.\(label).\(option.rawValue)")
            }
        }
        .padding(2).background(RegularStaffTheme.recessed, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.lg))
        .animation(RegularStaffTiming.state.animation, value: choice)
        .fixedSize()
    }
}

/// The three choices of an account, with the widths of the design. Large text stacks them.
struct ConnectionPermissionPicker: View {
    let permission: ConnectionPermission?
    let set: (ConnectionPermission) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var highlight

    var body: some View {
        let layout = typeSize > .xxLarge ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(Parts(widths: [113, 150, 85]))
        layout {
            ForEach(ConnectionPermission.allCases, id: \.self) { option in
                let isOn = option == permission
                Button { if !isOn { Haptics.play(.press); set(option) } } label: {
                    Text(option.label).regularStaffScaledFont(size: 13, relativeTo: .footnote, weight: isOn ? .semibold : .regular)
                        .lineLimit(1).minimumScaleFactor(0.85)
                        .foregroundStyle(isOn ? RegularStaffTheme.strong : RegularStaffTheme.muted)
                        .frame(maxWidth: .infinity, minHeight: 40)
                        .background {
                            if isOn {
                                RoundedRectangle(cornerRadius: 9).fill(RegularStaffTheme.selectedPart)
                                    .matchedGeometryEffect(id: "chosen", in: highlight)
                            }
                        }
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isOn ? .isSelected : [])
                .accessibilityIdentifier("connection-permission.\(option.rawValue)")
            }
        }
        .padding(3).background(RegularStaffTheme.recessed, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.lg))
        .animation(reduceMotion ? nil : RegularStaffTiming.move.animation, value: permission)
        .accessibilityElement(children: .contain).accessibilityLabel("Permissions")
    }

    private struct Parts: Layout {
        let widths: [CGFloat]
        func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
            let width = proposal.width ?? widths.reduce(0, +)
            return CGSize(width: width, height: zip(subviews, parts(width)).map { $0.sizeThatFits(.init(width: $1, height: nil)).height }.max() ?? 0)
        }
        func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
            var x = bounds.minX
            for (view, width) in zip(subviews, parts(bounds.width)) {
                view.place(at: CGPoint(x: x, y: bounds.minY), proposal: .init(width: width, height: bounds.height))
                x += width
            }
        }
        private func parts(_ width: CGFloat) -> [CGFloat] { let all = widths.reduce(0, +); return widths.map { $0 / all * width } }
    }
}

/// Removes something for every agent, so it needs a second press.
struct ConnectionRemoveButton: View {
    let title: String
    let question: String
    let action: SheetAction
    let remove: () async throws -> Void
    var onRemoved: () -> Void = {}
    @State private var armed = false
    var body: some View {
        VStack(spacing: RegularStaffTheme.Space.xs) {
            Button {
                guard armed else { armed = true; Haptics.play(.press); return }
                action.start(remove, onSuccess: onRemoved)
            } label: {
                Text(armed ? question : title).multilineTextAlignment(.center).foregroundStyle(RegularStaffTheme.error).frame(maxWidth: .infinity).contentTransition(.opacity)
            }
            .disabled(action.busy)
            .animation(RegularStaffTiming.state.animation, value: armed)
            .accessibilityIdentifier("connection-remove")
            if let error = action.error { Text(error).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error) }
        }
    }
}

/// "Dangerous mode for connections" stands on two pages and is one switch.
struct ConnectionsDangerousModeRow: View {
    let editor: DangerousModeEditor
    @Environment(AppStore.self) private var store
    static let title = "Dangerous mode for connections"
    private static let warning = "Connected services stop asking. Your agents can send, change and delete without you. A tool that is Off stays blocked."

    var body: some View {
        let mode = store.resources.handle(ConnectionResources.dangerousMode)
        if let value = mode.value {
            SettingsSwitchRow(title: Self.title, description: Self.warning, titleColor: RegularStaffTheme.error, tint: RegularStaffTheme.error,
                              isOn: value.enabled, failure: editor.error, isSaving: editor.isSaving, identifier: "settings-connections-dangerous-mode") { enabled in
                Task { await editor.save(enabled: enabled, using: store.client, resources: store.resources) }
            } retry: { await editor.retry(using: store.client, resources: store.resources) }
        }
    }
}

extension AppStore {
    /// The sign-in that a card asks for: the same account again, or a new one.
    func connectRequest(_ card: ConnectionCard) -> ConnectRequest {
        let service = connectionCatalog.index?.byID[card.service]
        let account = resources.handle(ConnectionResources.accounts).value?.accounts.first { $0.accountId == card.accountId }
        if let account { return .again(account, in: service) }
        return service.map(ConnectRequest.new) ?? .init(service: card.service, name: card.serviceName)
    }
}
