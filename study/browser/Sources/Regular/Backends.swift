import SwiftUI
import Foundation

struct UIImage {
    enum Mode { case alwaysTemplate, alwaysOriginal }
    let name: String
    init?(named name: String) { return nil }
    init?(data: Data) { return nil }
    init(local: String) { name = local }
    func withRenderingMode(_ mode: Mode) -> Self { self }
}
extension Image { init(uiImage: UIImage) { if uiImage.name=="arrow.down" {self.init(systemName:uiImage.name)} else {self.init(uiImage.name)} } }
extension AppStore {
    var client: APIClient { .init() }
    var agentAccounts: AgentAccounts? { nil }
    func machineName(_ id: String?) -> String { "Demo" }
    func modelCatalog(_ owner: ConversationOwner, machineID: String?) -> ResourceHandle<TicketBackendCatalog> { modelCatalog(machineID: machineID) }
}
@Observable final class ConversationModel {
    var rows = SampleChat.rows
    var ownSends = 0
    let pages = ChatPages()
    var bodyErrors:[String:PartFailure]=[:]
    var visibleRows=Set<String>()
    var moving=false
    let composer = ComposerDraft()
    let credentialDrafts = CredentialRequestDrafts()
    var focusReplies = FocusReplyLayouts()
    var lens = ConversationLens.focus
    var asksForNewConversation=false
    var machineId:String?
    var machineLocale:String?
    var newConversationFor:String?
    var presentedMachineId: String?
    var conversationID: String?
    var backendKey: String?
    var accountID: String?
    var selectedModel: String?
    var reasoningEffort: String?
    func choose(_ picks: ModelChoice, on card: TicketBackend, account: String?) { selectedModel = picks.model }
}
extension AppStore {var pickerDrivers:DriverCatalog? {drivers}}
extension TicketBackend.Account.Usage {func leftText()->String? {nil}}
