import Intents
import SwiftUI
import UIKit

final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        EarlierNames.moveSettings()
        NativeClientIdentity.readAgain()
        overrideUserInterfaceStyle = switch RegularStaffAppearance.shared {
        case .system: .unspecified
        case .light: .light
        case .dark: .dark
        }
        let inputs = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        let providers = inputs.flatMap { $0.attachments ?? [] }
        let titles = inputs.flatMap { input in (input.attachments ?? []).map { _ in ShareItems.linkTitle(input.attributedTitle?.string, content: input.attributedContentText?.string) } }
        let intent = extensionContext?.intent as? INSendMessageIntent
        let model = ShareModel(client: SharedServerAddress.selection().map { ShareClient(home: $0) },
                               suggestion: intent.map { $0.conversationIdentifier ?? "" }) { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: nil)
        }
        let sheet = ShareSheetView(model: model) { [weak self] in
            ShareFiles.clear()
            self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
        }
        let host = UIHostingController(rootView: sheet)
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        Task { await model.load(providers, titles: titles) }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        Task.detached(priority: .utility) { ShareModel.removeEarlierManagerLists() }
    }
}
