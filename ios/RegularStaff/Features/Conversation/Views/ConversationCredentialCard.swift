import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct ConversationCredentialCard: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let request: ConversationBody
    let drafts: CredentialRequestDrafts
    let readOnly: Bool
    var alsoWaiting: [String] = []
    @State private var showsKey = false
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.conversationRowTap) private var rowTap
    @State private var importing = false
    /// The picker clears importing before its completion runs.
    @State private var importTarget: String?

    var body: some View {
        let draft = drafts.draft(for: request)
        let current = CredentialRequestEntry.current(request, draft: draft)
        let pending = current.state == "pending"
        let refused = current.delivery?.status == "refused"
        let title = CredentialRequestEntry.isReplacement(current) ? CredentialRequestEntry.title(current) : "Add a key from " + (current.provider ?? "API")
        let result = [CredentialRequestEntry.outcome(current), CredentialRequestEntry.deliveryNote(current)?.text].compactMap { $0 }.joined(separator: " ")
        VStack(alignment: .leading, spacing: 12) {
            PermissionCard(title: title, subtitle: current.use, key: true, result: pending ? nil : result, failed: refused)
            if pending {
                if !alsoWaiting.isEmpty {
                    Text(alsoWaiting.formatted(.list(type: .and)) + (alsoWaiting.count == 1 ? " also waits for this." : " also wait for this."))
                        .font(.footnote).foregroundStyle(RegularStaffTheme.Web.secondary)
                }
                if readOnly { Text(current.name ?? "").font(.footnote) }
                else { form(current, draft: draft) }
            } else {
                if !readOnly, refused {
                    Button(draft.busy ? "Sending…" : "Retry") {
                        keyWrite(draft) { await draft.act(.retryDelivery, current, row: request, using: store.client) }
                    }.buttonStyle(ReviewButtonStyle()).disabled(draft.busy)
                }
                if let error = draft.error { errorText(error) }
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: pending)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("credential-card")
    }

    @ViewBuilder private func keyNote(_ note: (text: String, removes: Bool)?) -> some View {
        if let note {
            Text(note.text).conversationMetadata()
                .foregroundStyle(note.removes ? RegularStaffTheme.PageKit.attention : RegularStaffTheme.faint)
        }
    }

    private func fileChooser(_ name: String, draft: CredentialRequestDraft) -> some View {
        HStack(spacing: RegularStaffTheme.Space.sm) {
            Button(draft.files[name] == nil ? "Choose file" : "Choose another file") { importTarget = name; importing = true }
                .disabled(draft.busy).frame(minHeight: 44)
                .accessibilityLabel("Choose a file for \(name)")
                .accessibilityIdentifier("credential-file-" + name)
            Text(draft.files[name] ?? "No file chosen").font(.system(.footnote, design: .monospaced))
                .foregroundStyle(RegularStaffTheme.faint).lineLimit(1).truncationMode(.middle)
        }
    }

    /// A file field keeps only the file's text, in memory, and only while the request waits.
    private func choose(_ result: Result<URL, Error>, field name: String, body current: ConversationBody, draft: CredentialRequestDraft) {
        guard case .success(let url) = result else { return }
        do {
            let text = try CredentialRequestEntry.readKeyFile(url)
            guard !draft.busy, current.state == "pending" else { return }
            draft.fields[name] = text
            draft.files[name] = url.lastPathComponent
            draft.error = nil
        } catch {
            draft.error = (error as? CredentialRequestFailure)?.message ?? "That file could not be read."
            Haptics.play(.error)
        }
    }

    private func keyWrite(_ draft: CredentialRequestDraft, _ work: @escaping @MainActor () async -> Void) {
        Haptics.play(.press); Haptics.prepare(.success)
        let wasStale = draft.stale, shown = draft.error
        Task {
            await work()
            if draft.stale && !wasStale { Haptics.play(.warning) }
            else if draft.error == nil { Haptics.play(.success) }
            else { Haptics.playError(shown: shown, now: draft.error) }
        }
    }

    private func errorText(_ text: String) -> some View {
        Text(text).conversationMetadata().foregroundStyle(RegularStaffTheme.error)
            .accessibilityIdentifier("credential-error")
    }
    @ViewBuilder private func form(_ current: ConversationBody, draft: CredentialRequestDraft) -> some View {
        @Bindable var draft = draft
        let replacement = CredentialRequestEntry.isReplacement(current)
        VStack(alignment: .leading, spacing: 12) {
            if !draft.stale {
                if let fields = CredentialRequestEntry.requestedFields(current) {
                    ForEach(fields, id: \.name) { requested in
                        field(requested.name) {
                            if requested.file { fileChooser(requested.name, draft: draft) }
                            else {
                                keyInput(requested.name, text: Binding(
                                    get: { draft.fields[requested.name] ?? "" },
                                    set: { draft.fields[requested.name] = $0; draft.saveFailed = false }),
                                    identifier: "credential-field-" + requested.name, draft: draft)
                                keyNote(CredentialRequestEntry.pastedKeyNote(draft.fields[requested.name] ?? "", bearer: false))
                            }
                        }
                    }
                } else {
                    field(replacement ? "New API key" : "Key") {
                        keyInput(replacement ? "Paste the new key" : "Paste the key", text: Binding(
                            get: { draft.secret }, set: { draft.secret = $0; draft.saveFailed = false }),
                            identifier: "credential-secret", draft: draft)
                        keyNote(CredentialRequestEntry.pastedKeyNote(draft.secret, bearer: current.authKind == "bearer"))
                    }
                }
            }
            field("Key name") {
                if replacement {
                    Text(current.name ?? "").font(.system(.footnote, design: .monospaced)).foregroundStyle(RegularStaffTheme.text).textSelection(.enabled)
                } else {
                    TextField("KEY_NAME", text: $draft.name, prompt: .regularStaffPrompt("KEY_NAME"))
                        .font(.system(.footnote, design: .monospaced))
                        .textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(nil)
                        .disabled(draft.busy)
                        .accessibilityLabel("Key name").accessibilityIdentifier("credential-name")
                        .modifier(ThreadInput())
                }
            }
            if replacement {
                Text("Replaces this key everywhere it is used.").conversationMetadata().foregroundStyle(RegularStaffTheme.Item.system)
            }
            if draft.helpOpen, current.help?.isEmpty == false || current.helpUrl != nil {
                VStack(alignment: .leading, spacing: 4) {
                    if let help = current.help, !help.isEmpty {
                        InlineProse(help).regularStaffScaledFont(size: RegularStaffTheme.Item.labelSize, relativeTo: .footnote).foregroundStyle(RegularStaffTheme.Item.quiet)
                    }
                    if let link = current.helpUrl.flatMap(URL.init(string:)), link.scheme == "https" {
                        Link("\(current.provider ?? "Provider") guide", destination: link)
                            .buttonStyle(.borderless) // It leaves the app, so it does not hold the thread.
                            .regularStaffScaledFont(size: RegularStaffTheme.Item.labelSize, relativeTo: .footnote).textLink()
                    }
                }
            }
            if let error = draft.error { errorText(error) }
            if draft.stale {
                Button("Review current key") { keyWrite(draft) { await draft.act(.review, current, row: request, using: store.client) } }
                    .buttonStyle(ReviewButtonStyle()).disabled(draft.busy)
                    .accessibilityIdentifier("credential-review")
            }
            if draft.reviewed {
                Text("Current key, updated just now").conversationMetadata().foregroundStyle(RegularStaffTheme.Item.system)
            }
            if current.help?.isEmpty == false || current.helpUrl != nil {
                Button { rowTap?.hold(); draft.helpOpen.toggle() } label: {
                    HStack(spacing: 2) {
                        Text("How to get a key")
                        ConversationItemIcon(mark: .icon(.chevron), size: 14)
                            .rotationEffect(.degrees(draft.helpOpen ? 90 : 0))
                            .animation(reduceMotion ? nil : RegularStaffTiming.move.animation, value: draft.helpOpen)
                    }
                    .regularStaffScaledFont(size: RegularStaffTheme.Item.labelSize, relativeTo: .footnote)
                    .foregroundStyle(RegularStaffTheme.Item.quiet).frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(draft.helpOpen ? "Expanded" : "Collapsed")
            }
            ReviewButtonRow {
                Button("No") { keyWrite(draft) { await draft.act(.reject, current, row: request, using: store.client) } }
                    .buttonStyle(ReviewButtonStyle()).disabled(draft.busy)
                    .accessibilityIdentifier("credential-decline")
                if !draft.stale {
                    Button(draft.busy ? "Saving…" : draft.saveFailed ? "Retry" : replacement ? "Replace key" : "Save key") {
                        keyWrite(draft) { await draft.submit(current, row: request, using: store.client) }
                    }
                    .buttonStyle(ReviewButtonStyle(primary: true))
                    .disabled(draft.busy || !CredentialRequestEntry.canSave(current, draft: draft))
                    .accessibilityIdentifier("credential-save")
                }
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item]) { result in
            guard let name = importTarget else { return }
            importTarget = nil
            choose(result, field: name, body: current, draft: draft)
        }
    }

    private func field<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).regularStaffScaledFont(size: RegularStaffTheme.Item.labelSize, relativeTo: .footnote, weight: .medium)
                .foregroundStyle(RegularStaffTheme.Item.keyText).accessibilityHidden(true)
            content()
        }
    }

    private func keyInput(_ prompt: String, text: Binding<String>, identifier: String, draft: CredentialRequestDraft) -> some View {
        HStack(spacing: 4) {
            Group {
                // A one-time-code type keeps iOS from offering to save the key to Passwords.
                if showsKey { TextField(prompt, text: text, prompt: .regularStaffPrompt(prompt)) } else { SecureField(prompt, text: text, prompt: .regularStaffPrompt(prompt)) }
            }
            .font(.system(.footnote, design: .monospaced))
            .textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(.oneTimeCode)
            .disabled(draft.busy)
            .accessibilityIdentifier(identifier)
            Button { showsKey.toggle() } label: {
                ConversationItemIcon(mark: .icon(.eye)).foregroundStyle(RegularStaffTheme.Item.quiet).frame(width: 32, height: 32).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(showsKey ? "Hide the key" : "Show the key")
        }
        .modifier(ThreadInput())
    }
}

private struct ThreadInput: ViewModifier {
    func body(content: Content) -> some View {
        content
            .padding(.leading, 12).padding(.trailing, 4)
            .frame(minHeight: 44)
            .background(RegularStaffTheme.Web.recessed, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Item.innerRadius))
    }
}
