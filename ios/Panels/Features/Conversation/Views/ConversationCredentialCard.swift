import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct ConversationCredentialCard: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let request: ConversationBody
    let drafts: CredentialRequestDrafts
    let readOnly: Bool
    var requester: String? = nil
    var threadOpen: Binding<Bool>? = nil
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
        Group {
            if let threadOpen { threadItem(current, draft: draft, open: threadOpen) }
            else if current.state != "pending" { settled(current, draft: draft) }
            else if readOnly {
                quietLine("\(current.provider ?? "API") API key, \(current.name ?? ""), requested")
            } else { pending(current, draft: draft) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("credential-card")
    }

    private func quietLine(_ text: String) -> some View {
        RegularStaffSelectableText(text, font: dynamicTypeSize.uiFont(.subheadline), color: UIColor(RegularStaffTheme.faint))
    }

    @ViewBuilder private func settled(_ current: ConversationBody, draft: CredentialRequestDraft) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            quietLine(CredentialRequestEntry.settledLine(current))
            if let note = CredentialRequestEntry.deliveryNote(current) {
                Text(note.text).conversationMetadata()
                    .foregroundStyle(note.caution ? RegularStaffTheme.PageKit.attention : RegularStaffTheme.faint)
            }
            if !readOnly, current.delivery?.status == "refused" {
                Button(draft.busy ? "Sending…" : "Retry delivery") {
                    keyWrite(draft) { await draft.act(.retryDelivery, current, row: request, using: store.client) }
                }
                .buttonStyle(ReviewButtonStyle())
                .disabled(draft.busy)
            }
            if let error = draft.error { errorText(error) }
        }
    }

    @ViewBuilder private func pending(_ current: ConversationBody, draft: CredentialRequestDraft) -> some View {
        @Bindable var draft = draft
        let replacement = CredentialRequestEntry.isReplacement(current)
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.md) {
            VStack(alignment: .leading, spacing: RegularStaffTheme.Space.xs) {
                Text([UserAttentionLabel.key, requester].compactMap { $0 }.joined(separator: ", ")).conversationMetadata().foregroundStyle(RegularStaffTheme.accent)
                Text(InlineMarkdown.label(CredentialRequestEntry.title(current))).font(.headline).foregroundStyle(RegularStaffTheme.strong)
                if let use = current.use, !use.isEmpty {
                    InlineProse(use).font(ConversationTypography.body).foregroundStyle(RegularStaffTheme.muted)
                }
            }
            field("Key name") {
                if replacement {
                    Text(current.name ?? "").font(.system(.body, design: .monospaced)).foregroundStyle(RegularStaffTheme.text)
                        .textSelection(.enabled)
                } else {
                    TextField("KEY_NAME", text: $draft.name, prompt: .regularStaffPrompt("KEY_NAME"))
                        .font(.system(.body, design: .monospaced))
                        .textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(nil)
                        .disabled(draft.busy)
                        .accessibilityLabel("Key name").accessibilityIdentifier("credential-name")
                        .modifier(CredentialWell())
                }
            }
            if !draft.stale {
                if let fields = CredentialRequestEntry.requestedFields(current) {
                    ForEach(fields, id: \.name) { requested in
                        field(requested.name) {
                            if requested.file { fileChooser(requested.name, draft: draft) }
                            else {
                                secureEntry(requested.name, text: Binding(
                                    get: { draft.fields[requested.name] ?? "" },
                                    set: { draft.fields[requested.name] = $0; draft.saveFailed = false }),
                                    identifier: "credential-field-" + requested.name, draft: draft)
                                keyNote(CredentialRequestEntry.pastedKeyNote(draft.fields[requested.name] ?? "", bearer: false))
                            }
                        }
                    }
                } else {
                    field(replacement ? "New API key" : "API key") {
                        secureEntry(replacement ? "Paste the new key" : "Paste the key", text: Binding(
                            get: { draft.secret }, set: { draft.secret = $0; draft.saveFailed = false }),
                            identifier: "credential-secret", draft: draft)
                        keyNote(CredentialRequestEntry.pastedKeyNote(draft.secret, bearer: current.authKind == "bearer"))
                    }
                }
            }
            if replacement {
                Text("Replaces this key everywhere it is used.").conversationMetadata().foregroundStyle(RegularStaffTheme.faint)
            }
            if current.help?.isEmpty == false || current.helpUrl != nil { help(current, draft: draft) }
            if let error = draft.error { errorText(error) }
            if draft.stale {
                Button("Review current key") { keyWrite(draft) { await draft.act(.review, current, row: request, using: store.client) } }
                    .buttonStyle(ReviewButtonStyle()).disabled(draft.busy)
                    .accessibilityIdentifier("credential-review")
            }
            if draft.reviewed {
                Text("Current key, updated just now").conversationMetadata().foregroundStyle(RegularStaffTheme.faint)
            }
            let actions = dynamicTypeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: RegularStaffTheme.Space.sm)) : AnyLayout(HStackLayout(spacing: RegularStaffTheme.Space.sm))
            actions {
                Button("Decline") { keyWrite(draft) { await draft.act(.reject, current, row: request, using: store.client) } }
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
        .padding(RegularStaffTheme.Space.lg)
        .background(RegularStaffTheme.raised, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.lg))
        .overlay(RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.lg).stroke(RegularStaffTheme.border))
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item]) { result in
            guard let name = importTarget else { return }
            importTarget = nil
            choose(result, field: name, body: current, draft: draft)
        }
    }

    private func field<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).conversationMetadata().foregroundStyle(RegularStaffTheme.faint).accessibilityHidden(true)
            content()
        }
    }

    private func secureEntry(_ prompt: String, text: Binding<String>, identifier: String, draft: CredentialRequestDraft) -> some View {
        // A one-time-code type keeps iOS from offering to save the key to Passwords.
        SecureField(prompt, text: text)
            .textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(.oneTimeCode)
            .disabled(draft.busy)
            .accessibilityIdentifier(identifier)
            .modifier(CredentialWell())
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

    @ViewBuilder private func help(_ current: ConversationBody, draft: CredentialRequestDraft) -> some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
            Button {
                rowTap?.hold()
                draft.helpOpen.toggle()
            } label: {
                HStack(spacing: 4) {
                    Text("How to get a key").underline()
                    Image(systemName: draft.helpOpen ? "chevron.down" : "chevron.right").font(.caption)
                }
            }
            .buttonStyle(.plain).foregroundStyle(RegularStaffTheme.text).frame(minHeight: 44)
            .accessibilityValue(draft.helpOpen ? "Expanded" : "Collapsed")
            if draft.helpOpen {
                if let help = current.help, !help.isEmpty {
                    InlineProse(help).conversationMetadata().foregroundStyle(RegularStaffTheme.faint)
                }
                if let link = current.helpUrl.flatMap(URL.init(string:)), link.scheme == "https" {
                    Link("\(current.provider ?? "Provider") guide", destination: link).textLink().conversationMetadata()
                        .buttonStyle(.borderless) // It leaves the app, so it does not hold the thread.
                }
            }
        }
    }

    private func errorText(_ text: String) -> some View {
        Text(text).conversationMetadata().foregroundStyle(RegularStaffTheme.error)
            .accessibilityIdentifier("credential-error")
    }
}

extension ConversationCredentialCard {
    @ViewBuilder fileprivate func threadItem(_ current: ConversationBody, draft: CredentialRequestDraft, open: Binding<Bool>) -> some View {
        let pending = current.state == "pending"
        let failed = current.delivery?.status == "refused"
        let line = ConversationItemLine(mark: .icon(.key), status: pending ? .waiting : .done,
                                        label: pending ? UserAttentionLabel.key : CredentialRequestEntry.outcome(current),
                                        preview: pending ? CredentialRequestEntry.title(current) : current.provider,
                                        ended: failed ? "Not delivered" : nil, failed: failed)
        ConversationItemRow(line: line, open: open) {
            VStack(alignment: .leading, spacing: 4) {
                if let use = current.use, !use.isEmpty { ConversationItemWords { InlineProse(use) } }
                if pending {
                    if readOnly { ConversationItemWords(current.name ?? line.words) }
                    else { threadForm(current, draft: draft) }
                } else {
                    ConversationItemWords(CredentialRequestEntry.settledLine(current))
                    if let note = CredentialRequestEntry.deliveryNote(current) {
                        Text(note.text).conversationMetadata()
                            .foregroundStyle(note.caution ? RegularStaffTheme.PageKit.attention : RegularStaffTheme.Item.system).padding(.leading, 24)
                    }
                    if !readOnly, failed {
                        Button(draft.busy ? "Sending…" : "Retry delivery") {
                            keyWrite(draft) { await draft.act(.retryDelivery, current, row: request, using: store.client) }
                        }
                        .conversationMetadata().foregroundStyle(RegularStaffTheme.Item.action).frame(minHeight: 44).padding(.leading, 24)
                        .disabled(draft.busy)
                    }
                    if let error = draft.error { errorText(error).padding(.leading, 24) }
                }
            }
        }
    }

    @ViewBuilder private func threadForm(_ current: ConversationBody, draft: CredentialRequestDraft) -> some View {
        @Bindable var draft = draft
        let replacement = CredentialRequestEntry.isReplacement(current)
        VStack(alignment: .leading, spacing: 12) {
            threadField("Key name") {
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
            if !draft.stale {
                if let fields = CredentialRequestEntry.requestedFields(current) {
                    ForEach(fields, id: \.name) { requested in
                        threadField(requested.name) {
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
                    threadField(replacement ? "New API key" : "API key") {
                        keyInput(replacement ? "Paste the new key" : "Paste the key", text: Binding(
                            get: { draft.secret }, set: { draft.secret = $0; draft.saveFailed = false }),
                            identifier: "credential-secret", draft: draft)
                        keyNote(CredentialRequestEntry.pastedKeyNote(draft.secret, bearer: current.authKind == "bearer"))
                    }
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
                    .buttonStyle(ThreadKeyButtonStyle()).disabled(draft.busy)
                    .accessibilityIdentifier("credential-review")
            }
            if draft.reviewed {
                Text("Current key, updated just now").conversationMetadata().foregroundStyle(RegularStaffTheme.Item.system)
            }
            let stacked = dynamicTypeSize.isAccessibilitySize
            let actions = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
            actions {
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
                if !stacked { Spacer(minLength: 0) }
                Button("Decline") { keyWrite(draft) { await draft.act(.reject, current, row: request, using: store.client) } }
                    .buttonStyle(ThreadKeyButtonStyle()).disabled(draft.busy)
                    .accessibilityIdentifier("credential-decline")
                if !draft.stale {
                    Button(draft.busy ? "Saving…" : draft.saveFailed ? "Retry" : replacement ? "Replace key" : "Save key") {
                        keyWrite(draft) { await draft.submit(current, row: request, using: store.client) }
                    }
                    .buttonStyle(ThreadKeyButtonStyle(primary: true))
                    .disabled(draft.busy || !CredentialRequestEntry.canSave(current, draft: draft))
                    .accessibilityIdentifier("credential-save")
                }
            }
        }
        .padding(.leading, 24).padding(.trailing, 16).padding(.top, 8).padding(.bottom, 16)
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item]) { result in
            guard let name = importTarget else { return }
            importTarget = nil
            choose(result, field: name, body: current, draft: draft)
        }
    }

    private func threadField<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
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
            .background(RegularStaffTheme.Item.keyWell, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Item.innerRadius))
    }
}

struct ThreadKeyButtonStyle: ButtonStyle {
    var primary = false
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .regularStaffScaledFont(size: RegularStaffTheme.Item.labelSize, relativeTo: .footnote, weight: .medium)
            .lineLimit(1)
            .padding(.horizontal, 14)
            .frame(minHeight: 32)
            .foregroundStyle(primary ? RegularStaffTheme.Item.primaryInk : RegularStaffTheme.Item.keyText)
            .background(primary ? RegularStaffTheme.Item.primaryFill : RegularStaffTheme.Item.control, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Item.innerRadius))
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.35)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
    }
}

private struct CredentialWell: ViewModifier {
    func body(content: Content) -> some View {
        content
            .padding(.horizontal, RegularStaffTheme.Space.md)
            .frame(minHeight: 44)
            .background(RegularStaffTheme.recessed, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.md))
            .overlay(RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.md).stroke(RegularStaffTheme.border))
    }
}
