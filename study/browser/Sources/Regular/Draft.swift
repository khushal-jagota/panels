@_spi(Renderer) import SwiftUI
import Foundation
import UIKit
import UniformTypeIdentifiers

enum ConversationLayout {
    static func restingInset(barAtSide: Bool) -> CGFloat { barAtSide ? 16 : 34 }
    static let restingHeight: CGFloat = 48, cardHeight: CGFloat = 95, cardInset: CGFloat = 12
}
struct ConversationSend {
    struct Piece: Hashable {
        struct Saved: Hashable { var preparationError: String?; var id: String }
        var piece: String, fileName: String?
        var byteCount: Int64 = 0
        var preparationError: String?
        var savedFile: Saved?
        var photoData: Data?
        var uploadId: String?, data: Data?, width: Int?, height: Int?
    }
}
enum ConversationTypography { static let body = Font.subheadline }
protocol ConversationDraftEditor: AnyObject { @MainActor func displayDraft(_ value: String) }
@Observable final class ComposerDraft {
    @ObservationIgnored weak var focusedEditor: ConversationDraftEditor?
    var draft = ""
    var editCount = 0
    var commandQuery: String?
    var attachments: [ConversationSend.Piece] = []
    var sendError: String?
    var hasDraft: Bool { !draft.isEmpty || !attachments.isEmpty }
    var voiceDraftID: String? { "sample" }
    let hasPendingVoice = false, preparingPhoto = false, preparingDraftPhotos = false, sending = false
    let importsInFlight = 0
    var failedAttachment: String? { nil }
    var filesInPreparation: [LocalStore.FilePreparation] { [] }
    func removeInPreparation(_ id: UUID) {}
    func refreshPendingVoice() {}
    func attach(_ data: Data, type: UTType, fileName: String) async { sendError = "⚠ Attachments are unavailable in preview" }
    func attachPhoto(fileName: String, type: UTType, tileOnFailure: Bool, load: () async throws -> Data?) async { sendError = "⚠ File drops are unavailable in preview" }
}
@Observable final class VoiceRecorder {
    enum Phase { case saved, recording, failed, idle }
    var error: String?
    let phase = Phase.idle
    let starting = false, showingRing = false, formattedDuration = "", level = 0.0, startedAt = Date()
    var boundAPI: APIClient? { nil }
    func shown(by id: UUID) {}
    func hidden(by id: UUID) {}
    func preserve() {}
    func finishRecordingForStop() {}
    func cancel() { error=nil }
    func restore(api: APIClient, draftID: String, savedWork: [String]) {}
    func transcribe(api: APIClient) async -> Bool { false }
    func start(api: APIClient, draftID: String) async { error = "⚠ Voice recording is unavailable in preview" }
}
struct Outbox {
    static let shared = Self(), noSpeechNote = "No speech"
    func entries(_ server: String,draftID: String) -> [String] { [] }
}
struct LocalStore {
    static let shared = Self()
    static func server(_ url: URL) -> String { url.absoluteString }
    func outgoingRevision(_ server: String) -> Int { 0 }
    struct FilePreparation: Identifiable {
        enum Kind { case photo, video, file }
        var id: UUID, kind: Kind, fileName: String, progress: Double
    }
}
struct PressedWords {
    private var held: String?
    mutating func press(_ pressed: Bool, words: String) { if pressed { held=words } }
    mutating func take(shown: String, now: String) -> Bool { defer { held=nil }; return shown==now && (held ?? shown)==now }
}
struct ReplyAnswers {
    struct Tile { var page: String, scope: String; func remove() {} }
    var tiles: [Tile] { [] }
    var text: String { "" }
    func including(_ draft: String) -> String { draft }
}
struct KeptAnswers {
    struct Summary { let text="", changed=false, count=0 }
    static let shared = Self()
    func summary(_ scope: String,page: String) -> Summary { .init() }
}
func AnswersTile(current: @escaping () -> KeptAnswers.Summary?) -> some View { Unsupported("Saved answers") }
struct Undelivered: Equatable {
    enum Action { case chooseModel, copyError, dismiss, sendAgain }
    let error: String
}
func UndeliveredSign(undelivered: Undelivered,open: Binding<Bool>,run: @escaping (Undelivered.Action) -> Void = { _ in }) -> some View { Unsupported(undelivered.error) }
struct AttachmentPicking {}
struct AttachmentPickers: ViewModifier {
    @Binding var picking: AttachmentPicking
    var multiple = false
    func body(content: Content) -> some View { content }
}
struct AttachmentMenu<Label:View>:View {
    let model: ComposerDraft
    @Binding var picking: AttachmentPicking
    var command: (() -> Void)? = nil
    @ViewBuilder let label: Label
    var body: some View {
        Menu {
            if let command { Button("Command", action: command) }
            Button("⚠ Attachments unavailable") { model.sendError="⚠ Files are unavailable in preview" }
        } label: { label }
    }
}
struct ScreenTextEntryContext {
    let focus: Binding<UUID?>
    func requestFocus(_ id: UUID) { focus.wrappedValue=id }
    func endEditing() { focus.wrappedValue=nil }
}
extension EnvironmentValues {
    @Entry var screenTextEntry: ScreenTextEntryContext? = nil
    @Entry var barAtSide: Bool = false
}
struct ConversationKeyboard {
    static let shared = Self()
    let taking = false
    func take(_ action: () -> Bool) -> Bool { action() }
    func keepsKeyboard(for owner: ConversationOwner) -> Bool { false }
    func focusChanged(_ focused: Bool, owner: ConversationOwner, input: UUID, passes: Bool) {}
}
enum ModelName { static func display(_ name: String?, in backend: TicketBackend?) -> String? { name } }
struct ConversationCommand { let displayText: String, insertionText: String, description: String }
extension ConversationModel {
    struct Status { var turnRunning = false }
    struct Ask { var started=false, saved=false, editors=[String:ComposerDraft]() }
    var replyAnswers: ReplyAnswers { .init() }
    var preparingOutgoingID: String? { nil }
    var pendingRequests: [String] { [] }
    var askDecision: Ask? { nil }
    var lastKnownStatus: Status? { nil }
    var composer: ComposerDraft { ComposerDraft() }
    var error: String? { nil }
    func refresh(using api: APIClient,transcript: Bool) async {}
    func send(to owner: ConversationOwner) async -> Bool { false }
}
extension APIClient {
    func commands(_ id: String) async throws -> [ConversationCommand] { [] }
    func interruptConversation(_ id: String) async throws { throw APIError(status: 501) }
}
struct DemoConnection {
    struct Banner { var voiceWaitSubtitle: String? }
    var banner: Banner? { nil }
}
extension AppStore {
    var connectionSession: Int { 0 }
    var serverConnection: DemoConnection { .init() }
}
extension NSItemProvider {
    var registeredContentTypes: [UTType] { [.image] }
    func loadDataRepresentation(for type: UTType, _ result: @escaping (Data?,Error?) -> Void) -> Task<Void,Never> {
        Task { do { result(try await loadData(),nil) } catch { result(nil,error) } }
    }
}
extension DynamicTypeSize { func uiFont(_ style: UIFont.TextStyle) -> UIFont { .preferredFont(forTextStyle: style) } }
extension UIImage { func byPreparingThumbnail(ofSize: CGSize) async -> UIImage? { nil } }
extension View {
    func screenTextInput(_ id: UUID) -> some View { accessibilityIdentifier("conversation-input") }
    func conversationMetadata() -> some View { font(.footnote) }
    func pasteDestination<T>(for type:T.Type, action: ([T])->Void, validator: ([T])->[T]) -> Self { self }
}
enum ServerReadFailure { static func note(_ error: Error) -> String? { nil } }
extension RegularStaffTheme {
    static let chip = surface, track = surface, composer = raised, placeholder = faint
}
extension RegularStaffTheme.Item { static let control = Color.gray }
extension RegularStaffTheme.Web { static let error = RegularStaffTheme.error, secondary = RegularStaffTheme.muted, tertiary = RegularStaffTheme.faint }
extension RegularStaffTheme.TypeScale { static let caption = Font.caption, smallestSize: CGFloat = 12, bodySize: CGFloat = 17 }
struct CardErrors: PreferenceKey {
    static var defaultValue: [String] { [] }
    static func reduce(value: inout [String],nextValue: ()->[String]) { value += nextValue() }
}
enum SpinnerSize { case compact }
func RingSpinner(size: SpinnerSize, color: Color = .secondary) -> some View { ProgressView().tint(color) }
