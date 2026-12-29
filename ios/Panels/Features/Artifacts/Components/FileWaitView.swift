import SwiftUI

extension View {
    func fileWait(_ wait: Binding<FileWait>, place: FileWait.Place?, name: String, covers: Bool = false, quietInLoss: Bool = false,
                  again: @escaping () -> Void) -> some View {
        overlay { FileWaitView(wait: wait, loadPlace: place, name: name, covers: covers, quietInLoss: quietInLoss, again: again) }
    }
}

private struct FileWaitView: View {
    @Binding var wait: FileWait
    let loadPlace: FileWait.Place?
    let name: String
    let covers: Bool
    let quietInLoss: Bool
    let again: () -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var place: FileWait.Place? {
        let banner = store.serverConnection.banner
        return FileWait.shown(loadPlace, duringLoss: banner.map { !$0.isNote } ?? false, quiet: quietInLoss)
    }

    var body: some View {
        ZStack {
            // The ring is a UIKit view, which a push can draw before its opacity applies, so
            // it is built only when it is due.
            switch place {
            case nil: EmptyView()
            case .ring:
                RingSpinner().accessibilityLabel(FileWait.spoken(.ring, name: name))
                    .padding(RegularStaffTheme.Space.sm).background { if covers { Circle().fill(RegularStaffTheme.surface) } }
                    .allowsHitTesting(false).transition(.opacity)
            case .noAnswer:
                message("No answer yet", ["\(name) is still on its way, or the connection is lost."], retry: true)
            case .failed(let reason):
                message("This file did not load", [reason ?? "The connection was lost before \(name) arrived."], retry: true)
            case .lost:
                message("This file did not load", [], retry: false)
            case .notServed:
                message("This file is not available", [name, "It was moved or deleted, or Regular Staff does not serve it."], retry: false)
            }
        }
        .animation(reduceMotion ? nil : RegularStaffTiming.state.animation, value: place)
        .task(id: wait.load) {
            for moment in [FileWait.ringDelay, FileWait.answerLimit] {
                do { try await Task.sleep(until: wait.started + moment, clock: .continuous) } catch { return }
                wait.update()
            }
        }
        .onChange(of: store.connectionSession) { wait.returned() }
        .onChange(of: place.map { FileWait.spoken($0, name: name) }) { _, words in
            if let words { AccessibilityNotification.Announcement(words).post() }
        }
    }

    private func message(_ title: String, _ lines: [String], retry: Bool) -> some View {
        ViewThatFits(in: .vertical) {
            text(title, lines, retry: retry)
            text(title, [], retry: retry)
        }
        .padding(RegularStaffTheme.Space.md)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { if covers { RegularStaffTheme.surface } }
        .transition(.opacity)
    }

    private func text(_ title: String, _ lines: [String], retry: Bool) -> some View {
        VStack(spacing: RegularStaffTheme.Space.xs) {
            Text(title).fontWeight(.semibold).foregroundStyle(RegularStaffTheme.text)
            ForEach(lines, id: \.self) { Text($0).foregroundStyle(RegularStaffTheme.muted) }
            if retry { Button("Try again", action: again).buttonStyle(.bordered).padding(.top, RegularStaffTheme.Space.sm) }
        }
        .font(RegularStaffTheme.TypeScale.small).multilineTextAlignment(.center).textSelection(.enabled)
    }
}
