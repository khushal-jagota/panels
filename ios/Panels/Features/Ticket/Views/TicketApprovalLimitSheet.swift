import SwiftUI

struct TicketApprovalLimitSheet: View {
    let presentation: TicketPresentation
    let save: (String?, Principal) async throws -> Void
    var body: some View {
        ReviewSettings(ticket: presentation.ticket, manifest: ReviewWorkerManifest(workflow: presentation.manifest),
                       intent: nil, save: save)
    }
}
