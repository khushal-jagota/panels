@_spi(Renderer) import SwiftUI
import Foundation
import UIKit
import UniformTypeIdentifiers

enum ConversationTypography { static let body = Font.subheadline }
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
        } label: { label.accessibilityHint("Preview • Attachments unavailable") }
    }
}
struct ScreenTextEntryContext {
    let focus: Binding<UUID?>
    func requestFocus(_ id: UUID) { focus.wrappedValue=id }
    func endEditing() { focus.wrappedValue=nil }
}
extension EnvironmentValues {
    @Entry var screenTextEntry: ScreenTextEntryContext? = nil
}
struct ConversationKeyboard {
    static let shared = Self()
    let taking = false
    func take(_ action: () -> Bool) -> Bool { action() }
    func keepsKeyboard(for owner: ConversationOwner) -> Bool { false }
    func focusChanged(_ focused: Bool, owner: ConversationOwner, input: UUID, passes: Bool) {}
}
extension APIClient {
}
extension NSItemProvider {
    var registeredContentTypes: [UTType] { [.image] }
    func loadDataRepresentation(for type: UTType, _ result: @escaping (Data?,Error?) -> Void) -> Task<Void,Never> {
        Task { do { result(try await loadData(),nil) } catch { result(nil,error) } }
    }
}
extension UIImage { func byPreparingThumbnail(ofSize: CGSize) async -> UIImage? { nil } }
extension View {
    func screenTextInput(_ id: UUID) -> some View { accessibilityIdentifier("conversation-input") }
    func conversationMetadata() -> some View { font(.footnote) }
    func pasteDestination<T>(for type:T.Type, action: ([T])->Void, validator: ([T])->[T]) -> Self { self }
}
