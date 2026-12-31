import SwiftUI
import UIKit

/// The places that a person visited, each with its path and its own page stack. A place out of
/// sight leaves the screen as the page under a pushed page does: its state stays, and its tasks stop.
@MainActor @Observable final class OpenPlaces {
    var paths: [AppDestination: [AppRoute]] = [:]
    @ObservationIgnored fileprivate var stacks: [AppDestination: UIViewController] = [:]

    func close(_ place: AppDestination) { stacks[place] = nil }
    func closeAll() { stacks = [:] }
}

struct OpenPlacesView<Inputs: Equatable, Stack: View>: UIViewControllerRepresentable {
    let places: OpenPlaces
    let shown: AppDestination
    /// What the shell gives a stack. A stack follows its own path, so a push does not wait for the
    /// shell: one that did would close the keyboard as a chat opens.
    let inputs: Inputs
    /// A sheet of the shell is open. It belongs to no place, so it stays at a switch.
    let shellSheet: Bool
    @ViewBuilder let stack: () -> Stack

    private final class Host: UIHostingController<Stack> {
        var inputs: Inputs?
    }

    func makeUIViewController(context: Context) -> UIViewController { UIViewController() }

    func updateUIViewController(_ container: UIViewController, context: Context) {
        let host = places.stacks[shown] as? Host ?? Host(rootView: stack())
        if places.stacks[shown] !== host {
            host.view.backgroundColor = .clear
            places.stacks[shown] = host
        } else if host.inputs != inputs {
            host.rootView = stack()
        }
        host.inputs = inputs
        guard container.children.first !== host else { return }
        // Review starts on its summary at each visit, so it does not stay.
        if shown != .review { places.close(.review) }
        // UIKit puts a sheet over the whole window, so it stays there when its page leaves.
        if !shellSheet, !container.children.isEmpty, let sheet = container.presentedViewController, !sheet.isBeingDismissed {
            sheet.presentingViewController?.dismiss(animated: true)
        }
        UIView.performWithoutAnimation {
            for left in container.children {
                left.willMove(toParent: nil)
                left.view.removeFromSuperview()
                left.removeFromParent()
            }
            container.addChild(host)
            host.view.frame = container.view.bounds
            host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            container.view.addSubview(host.view)
            host.didMove(toParent: container)
            host.view.layoutIfNeeded()
        }
    }
}
