import SwiftUI
import UIKit

/// The places that a person visited, each with its own page stack. A place out of sight leaves the
/// screen as the page under a pushed page does: its state stays, and its tasks stop.
@MainActor final class OpenPlaces {
    fileprivate var stacks: [AppDestination: UIViewController] = [:]

    func close(_ place: AppDestination) { stacks[place] = nil }
    func closeAll() { stacks = [:] }
}

struct OpenPlacesView<Stack: View>: UIViewControllerRepresentable {
    let places: OpenPlaces
    let shown: AppDestination
    /// The page stack of the shown place. SwiftUI gives it no environment objects of its own.
    let stack: Stack

    func makeUIViewController(context: Context) -> UIViewController { UIViewController() }

    func updateUIViewController(_ container: UIViewController, context: Context) {
        let host: UIHostingController<Stack>
        if let open = places.stacks[shown] as? UIHostingController<Stack> {
            host = open
            host.rootView = stack
        } else {
            host = UIHostingController(rootView: stack)
            host.view.backgroundColor = .clear
            places.stacks[shown] = host
        }
        guard container.children.first !== host else { return }
        // Review starts on its summary at each visit, so it does not stay.
        if shown != .review { places.close(.review) }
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
