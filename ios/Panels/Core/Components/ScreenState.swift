import SwiftUI
import UIKit

struct LoadErrorView: View {
    let message: String
    let retry: () async -> Void
    var body: some View {
        HStack(alignment: .center, spacing: RegularStaffTheme.Space.md) {
            Text(message).textSelection(.enabled).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
                .frame(maxWidth: .infinity, alignment: .leading)
            ScreenRetryButton(retry: retry)
                .accessibilityIdentifier("screen-refresh-error.retry")
        }.padding(.vertical, RegularStaffTheme.Space.sm)
    }
}

struct RowLoadError: View {
    let message: String
    var lines = 1
    let retry: () async -> Void
    var body: some View {
        HStack(spacing: RegularStaffTheme.Space.md) {
            Text(message).lineLimit(lines).textSelection(.enabled).foregroundStyle(RegularStaffTheme.muted)
                .frame(maxWidth: .infinity, alignment: .leading)
            // Borderless, so a tap on the reason does not retry.
            ScreenRetryButton(retry: retry).buttonStyle(.borderless).fixedSize()
                .accessibilityIdentifier("screen-refresh-error.retry")
        }
    }
}

struct ReadPlaceholder: View {
    let label: String
    let error: String?
    let retry: () async -> Void
    var body: some View {
        RingSpinner(label, still: error != nil)
            .frame(maxWidth: .infinity, alignment: .leading)
            .opacity(error == nil ? 1 : 0)
            .accessibilityHidden(error != nil)
            .overlay { if let error { RowLoadError(message: error, lines: 2, retry: retry) } }
    }
}

struct ScreenRetryButton: View {
    let retry: () async -> Void
    @State private var retrying = false
    var body: some View {
        Button {
            retrying = true
            Task { await retry(); retrying = false }
        } label: {
            Text(retrying ? "Retrying…" : "Try again").frame(minHeight: 44)
        }.disabled(retrying)
    }
}

/// A read that answers within a second shows nothing.
struct ScreenLoadingView: View {
    let title: String
    @State private var visible = false
    var body: some View {
        // The ring is a UIKit view, which a push can draw before its opacity applies, so
        // it is built only when it is due.
        ZStack { if visible { RingSpinner() } }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .allowsHitTesting(false)
            .accessibilityElement(children: .ignore).accessibilityLabel("Loading \(title)")
            .task { do { try await Task.sleep(for: .seconds(1)); visible = true } catch {} }
    }
}

private struct ScreenLoadState: ViewModifier {
    let title: String
    let hasContent: Bool
    let error: String?
    let retry: () async -> Void

    /// A failed refresh keeps the content on screen with no note; only a refused first load shows
    /// its error.
    func body(content: Content) -> some View {
        content
            .overlay {
                if !hasContent {
                    if let error {
                        ContentUnavailableView {
                            Label("Couldn’t load \(title)", systemImage: "exclamationmark.circle")
                        } description: {
                            Text(error).textSelection(.enabled).quietOnPaper()
                        } actions: {
                            ScreenRetryButton(retry: retry).buttonStyle(.bordered)
                        }
                    } else { ScreenLoadingView(title: title) }
                }
            }
    }
}

extension View {
    func screenLoadState(_ title: String, hasContent: Bool, error: String?, retry: @escaping () async -> Void) -> some View {
        modifier(ScreenLoadState(title: title, hasContent: hasContent, error: error, retry: retry))
    }
}

extension View {
    /// A stamp that first appears never reloads, and a reload never cancels that first load.
    func reload(onChangeOf stamp: String?, _ reload: @escaping () async -> Void) -> some View {
        modifier(RecordReload(stamp: stamp, reload: reload))
    }

    func navigationDemand(_ name: String, selected: ViewOwner? = nil, windows: [ViewWindowRequest] = []) -> some View {
        modifier(NavigationDemand(name: name, selected: selected, windows: windows))
    }
}

private struct RecordReload: ViewModifier {
    let stamp: String?
    let reload: () async -> Void
    @State private var seen: String?
    @State private var present = false
    @State private var reloads = 0

    func body(content: Content) -> some View {
        content
            .onChange(of: stamp, initial: true) { _, stamp in
                guard let stamp else {
                    if present { present = false; reloads += 1 }
                    return
                }
                if let seen, seen != stamp { reloads += 1 }
                seen = stamp; present = true
            }
            .task(id: reloads) { if reloads > 0 { await reload() } }
    }
}

private struct NavigationDemand: ViewModifier {
    @Environment(AppStore.self) private var store
    let name: String
    let selected: ViewOwner?
    let windows: [ViewWindowRequest]

    func body(content: Content) -> some View {
        content
            .onAppear {
                if let selected { store.setNavigationDemand(name, selected: selected, windows: windows) }
                else { store.setNavigationDemand(name, windows) }
            }
            .onDisappear { store.withdrawNavigationDemand(name) }
    }
}

struct ConversationSignalMark: View {
    let signal: ConversationSignal?
    var body: some View {
        Group {
            if signal?.messageForOwner == true {
                Circle().fill(RegularStaffTheme.accent).frame(width: 8, height: 8).accessibilityLabel("Unread message")
            } else if let activity = signal?.activity, activity.holdsWork {
                RingSpinner(size: .compact, color: RegularStaffTheme.faint)
                    .accessibilityLabel(activity.busyWords)
            }
        }.frame(width: 14, height: 14, alignment: .trailing)
    }
}

extension View {
    func conversationAccessibility(label: String, signal: ConversationSignal?) -> some View {
        accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityValue(signal?.spokenState ?? "")
    }
}

private struct AccessibleSegmentedPicker: ViewModifier {
    @Environment(\.dynamicTypeSize) private var typeSize

    @ViewBuilder func body(content: Content) -> some View {
        if typeSize.isAccessibilitySize {
            content.pickerStyle(.menu)
        } else {
            content.pickerStyle(.segmented)
        }
    }
}

extension View {
    func accessibleSegmentedPicker() -> some View { modifier(AccessibleSegmentedPicker()) }
}

struct TicketMachineLabel: View {
    let locale: String?
    var machineId: String? = nil
    var machineName: String? = nil
    var selectable = false
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        let name = TicketMachine.name(locale, machineId: machineId, machineName: machineName, machines: store.machines)
        Label {
            if selectable {
                RegularStaffSelectableText(name, font: typeSize.uiFont(.footnote), color: UIColor(RegularStaffTheme.muted))
            } else { Text(name) }
        } icon: { Image(systemName: TicketMachine.symbol(machineId: machineId, machines: store.machines)) }
            .font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
            .accessibilityLabel("Runs on \(name)")
    }
}
