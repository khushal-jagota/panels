import AuthenticationServices
import SwiftUI
import UIKit

/// Connects one account, one step at a time. The service's own page opens in the sign-in window of iOS.
struct ConnectSheet: View {
    let request: ConnectRequest
    let store: AppStore
    let onConnected: () -> Void
    /// What the page that asked does with the new account, above "Done".
    let ending: ((String) -> AnyView)?
    @State private var run: ConnectRun
    @State private var height: CGFloat = 320
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    init(_ request: ConnectRequest, store: AppStore, onConnected: @escaping () -> Void = {}, ending: ((String) -> AnyView)? = nil) {
        self.request = request; self.store = store; self.onConnected = onConnected; self.ending = ending
        _run = State(initialValue: ConnectRun(request, server: LocalStore.server(store.baseURL), home: .init(store.client) { [catalog = store.connectionCatalog, client = store.client] in try await catalog.ways($0, using: client) }))
    }

    private var busy: Bool { [.opening, .signingIn, .checking].contains(run.phase) }

    var body: some View {
        ScrollView {
            VStack(spacing: RegularStaffTheme.Space.md) {
                head.padding(.top, RegularStaffTheme.Space.xl).padding(.bottom, RegularStaffTheme.Space.sm)
                if let problem = run.problem {
                    Text(problem).font(.subheadline).foregroundStyle(RegularStaffTheme.error).multilineTextAlignment(.center)
                        .accessibilityIdentifier("connect.problem")
                }
                content
                if !request.isMessages, [.form, .code].contains(run.phase), let other = run.otherWay {
                    Button(run.otherWayTitle) { run.use(other) }.buttonStyle(ConnectionButtonStyle(kind: .quiet))
                }
            }
            .padding(.horizontal, 20).padding(.bottom, RegularStaffTheme.Space.md)
            .animation(reduceMotion ? nil : RegularStaffTiming.move.animation, value: run.phase)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .overlay(alignment: .topTrailing) {
            SheetCloseButton { dismiss() }.disabled(busy).padding(RegularStaffTheme.Space.sm)
        }
        .modifier(PaperSheet())
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.height(height + RegularStaffTheme.Space.lg)])
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(busy)
        .task(id: run.codeTurn) { if !request.isMessages { await run.load() } }
        .onChange(of: run.problem) { _, problem in
            if let problem { Haptics.play(.error); AccessibilityNotification.Announcement(problem).post() }
        }
        .onChange(of: run.phase) { _, phase in
            guard phase == .done else { return }
            Haptics.play(.success)
            if run.otherAccount == nil { onConnected() }
            let accounts = store.resources.handle(ConnectionResources.accounts)
            Task { await accounts.refreshNow() }
        }
    }

    @ViewBuilder private var head: some View {
        let done = run.phase == .done, again = request.account != nil
        let other = run.otherAccount.map { id in store.resources.handle(ConnectionResources.accounts).value?.accounts.first { $0.accountId == id }?.name }
        let title = other != nil ? ConnectRun.otherAccountTitle : done ? again ? "\(request.name) works again" : request.service == nil ? "It is connected" : "\(request.name) is connected"
            : again ? "Sign in to \(request.name) again" : request.service == nil ? request.title : "Connect \(request.name)"
        let line = other.map { ConnectRun.otherAccountLine(connected: $0, stopped: request.account?.name) } ?? (done ? "All your agents can use it." : again ? request.account?.name
            : request.service.map { Self.does[$0] ?? "For all your agents" } ?? "By its MCP address")
        if let service = request.service, request.isMessages {
            ConnectionHead(service: service, name: request.name, detail: "All your agents can read what you allow, also what other people wrote to you.", compact: true)
        } else if let service = request.service {
            ConnectionHead(service: service, iconName: request.name, name: title, detail: line, compact: true)
        } else {
            VStack(spacing: RegularStaffTheme.Space.xs) {
                Text(title).regularStaffScaledFont(size: 22, relativeTo: .title2, weight: .semibold)
                    .foregroundStyle(RegularStaffTheme.strong).accessibilityAddTraits(.isHeader)
                if let line { Text(line).font(.subheadline).foregroundStyle(RegularStaffTheme.faint) }
            }
        }
    }
    private static let does = [
        "gmail": "Read, write and send email", "googlecalendar": "Read and add events", "googledrive": "Read and save files",
        "notion": "Read and edit pages", "slack": "Read and send messages", "github": "Read and change your code",
        "posthog": "Read product numbers", "resend": "Send email", "stripe": "Read payments and customers",
    ]

    @ViewBuilder private var content: some View {
        if request.isMessages {
            MessagesSetup(request: request, store: store, onConnected: onConnected, ending: ending) { dismiss() }
        } else if run.phase == .done {
            if let ending, let account = run.connectedAccount { ending(account) }
            Button("Done") { dismiss() }.buttonStyle(ConnectionButtonStyle()).accessibilityIdentifier("connect.done")
        } else if run.phase == .loading {
            ReadPlaceholder(label: "Loading", error: run.setupFailure) { await run.load() }.frame(minHeight: 46)
        } else {
            switch run.way {
            case .signIn: signInButton("Sign in with \(request.name)")
            case .address:
                addressField
                signInButton("Continue")
            case .key: keyForm
            case .github: codeStep
            case .google where run.showsGoogleSteps: googleSteps
            case .google: savedSetups("Sign in with Google", another: "Use another Google account")
            case .ownSetup where run.savedSetups.isEmpty: ownSetup
            case .ownSetup: savedSetups("Sign in with \(request.name)", another: "Use another ID and secret")
            }
        }
    }

    // MARK: Sign-in

    private func signInButton(_ title: String, with saved: ConnectionSetup.Saved? = nil) -> some View {
        Button(busy ? "Signing in" : run.problem == nil ? title : "Try again") {
            Haptics.play(.press)
            Task { await run.signIn(with: saved, open: window) }
        }
        .buttonStyle(ConnectionButtonStyle()).disabled(busy || !run.canConfirm)
        .accessibilityIdentifier("connect.sign-in")
    }

    private func window(_ page: URL) async -> ConnectRun.WindowEnd {
        // The window ends at one scheme only, and the home chooses it by its level.
        if store.homeCompatibility.level == nil { try? await store.client.readHomeLevel(store.homeCompatibility, session: store.client.session) }
        do {
            _ = try await webAuthenticationSession.authenticate(using: page, callback: .customScheme(AppLink.signInReturn(homeLevel: store.homeCompatibility.level)), additionalHeaderFields: [:])
            return .returned
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin { return .closed }
        catch { return .failed }
    }

    @ViewBuilder private func savedSetups(_ title: String, another: String) -> some View {
        ForEach(run.savedSetups) { saved in
            signInButton(run.signsInWithOwnSetup ? title : saved.name.map { "Sign in as \($0)" } ?? title, with: saved)
        }
        Button(another) { run.makeNewSetup() }.buttonStyle(ConnectionButtonStyle(kind: .quiet)).disabled(busy)
    }

    // MARK: GitHub code

    @ViewBuilder private var codeStep: some View {
        if let code = run.code, run.phase == .code {
            Text("Type this code on GitHub").font(.subheadline).multilineTextAlignment(.center)
            HStack(spacing: RegularStaffTheme.Space.sm) {
                Text(code.text).font(.system(.title2, design: .monospaced)).tracking(2).foregroundStyle(RegularStaffTheme.strong)
                    .lineLimit(1).minimumScaleFactor(0.5).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    .speechSpellsOutCharacters().accessibilityIdentifier("connect.code")
                CopyKey(text: code.text, label: "Copy the code")
            }.modifier(ConnectWell())
            Button("Open GitHub") { Haptics.play(.press); Task { _ = await window(code.page) } }
                .buttonStyle(ConnectionButtonStyle()).accessibilityIdentifier("connect.open-github")
        } else {
            Button("Get a new code") { Haptics.play(.press); run.newCode() }
                .buttonStyle(ConnectionButtonStyle()).accessibilityIdentifier("connect.new-code")
        }
    }

    // MARK: Key

    private var addressField: some View {
        ConnectField(label: "MCP address", text: $run.address, keyboard: .URL).disabled(busy)
            .accessibilityIdentifier("connect.address-field")
    }

    @ViewBuilder private var keyForm: some View {
        if request.service == nil { addressField }
        if let page = run.keyWay?.keyPage {
            Button { openURL(page) } label: { OutsideLabel("Get a key from \(request.name)") }
                .buttonStyle(ConnectionButtonStyle(kind: .plain)).disabled(busy)
        }
        fields(run.keyFields, in: $run.key, only: "Paste the key")
        Button(run.phase == .checking ? "Checking" : "Connect") { Haptics.play(.press); Task { await run.saveKey() } }
            .buttonStyle(ConnectionButtonStyle()).disabled(!run.canConfirm)
            .accessibilityIdentifier("connect.save-key")
    }

    private func fields(_ fields: [ConnectionSetupField], in values: Binding<[String: String]>, only: String? = nil) -> some View {
        ForEach(fields) { field in
            ConnectField(label: fields.count == 1 ? only ?? field.label : field.label + (field.required ? "" : ", optional"),
                         text: Binding(get: { values.wrappedValue[field.key] ?? "" }, set: { values.wrappedValue[field.key] = $0 }),
                         secret: field.secret, multiline: field.inputType == "textarea" || field.inputType == "json", pastes: true)
                .disabled(busy).accessibilityIdentifier("connect.field.\(field.key)")
        }
    }

    // MARK: Setups

    @ViewBuilder private func setupStep(_ step: ConnectionSetup.Step) -> some View {
        words(step.text)
        if let page = step.page, let address = URL(string: page.address) {
            // The other steps stay on the page that this opens.
            Button { openURL(address) } label: { OutsideLabel(page.label) }
                .buttonStyle(ConnectionButtonStyle(kind: .plain)).disabled(busy)
                .accessibilityIdentifier("connect.open-page")
        }
        if let copy = step.copy {
            HStack(spacing: RegularStaffTheme.Space.sm) {
                Text(copy).font(.system(.footnote, design: .monospaced)).foregroundStyle(RegularStaffTheme.text)
                    .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                CopyKey(text: copy, label: "Copy the return address")
            }.modifier(ConnectWell())
        }
        if let after = step.afterCopy { words(after) }
        if step.fields { fields(run.setup?.clientFields ?? [], in: $run.client) }
        if let help = step.help {
            Text(help).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.faint).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func words(_ text: String) -> some View {
        Text((try? AttributedString(markdown: text)) ?? AttributedString(text)).font(.subheadline).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var ownSetup: some View {
        if let problem = run.setupProblem { words(problem) } else {
            ForEach(Array(run.steps.enumerated()), id: \.offset) { setupStep($0.element) }
            signInButton("Sign in with \(request.name)")
        }
    }

    @ViewBuilder private var googleSteps: some View {
        if let problem = run.setupProblem { words(problem) } else {
            HStack(spacing: 6) {
                ForEach(run.steps.indices, id: \.self) { step in
                    Circle().fill(step <= run.step ? RegularStaffTheme.accent : RegularStaffTheme.Item.control).frame(width: 7, height: 7)
                }
            }
            .animation(RegularStaffTiming.state.animation, value: run.step)
            .accessibilityElement().accessibilityLabel("Step \(run.step + 1) of \(run.steps.count)")
            VStack(spacing: 10) { setupStep(run.steps[run.step]) }.frame(minHeight: 204, alignment: .top)
            HStack(spacing: RegularStaffTheme.Space.sm) {
                if run.step == 0 {
                    Text("Once for each Google account").font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.faint).frame(maxWidth: .infinity)
                } else {
                    Button("Back") { run.move(to: run.step - 1) }.buttonStyle(ConnectionButtonStyle(kind: .quiet)).disabled(busy)
                }
                if run.step < run.steps.count - 1 {
                    Button("Next") { run.move(to: run.step + 1) }.buttonStyle(ConnectionButtonStyle()).disabled(!run.canMoveOn).accessibilityIdentifier("connect.next")
                } else { signInButton("Sign in with Google") }
            }
        }
    }
}

/// The words of a button that leaves the app.
struct OutsideLabel: View {
    let title: String
    init(_ title: String) { self.title = title }
    var body: some View {
        HStack(spacing: 6) { Text(title); Image(systemName: "arrow.up.right").font(.footnote.weight(.semibold)).accessibilityHidden(true) }
            .accessibilityElement(children: .combine).accessibilityHint("Opens Safari")
    }
}

struct CopyKey: View {
    let text: String
    let label: String
    @State private var copied = false
    var body: some View {
        Button(copied ? "Copied" : "Copy") { UIPasteboard.general.string = text; copied = true; Haptics.play(.tap) }
            .buttonStyle(ConnectionKeyStyle()).accessibilityLabel(copied ? "Copied" : label)
    }
}

struct ConnectWell: ViewModifier {
    func body(content: Content) -> some View {
        content.padding(.leading, RegularStaffTheme.Space.md).padding(.trailing, RegularStaffTheme.Space.sm).padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background(RegularStaffTheme.recessed, in: RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.lg))
            .overlay(RoundedRectangle(cornerRadius: RegularStaffTheme.Radius.lg).stroke(RegularStaffTheme.border))
    }
}

/// One value with the paste button of iOS, so iOS does not ask about the clipboard.
struct ConnectField: View {
    let label: String
    @Binding var text: String
    var secret = false
    var multiline = false
    var pastes = false
    var keyboard = UIKeyboardType.asciiCapable
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: RegularStaffTheme.Space.sm) {
            Group {
                // iOS removes the lines of a text that goes into a secure field.
                if secret, !text.contains(where: \.isNewline) {
                    SecureField(label, text: $text, prompt: .regularStaffPrompt(label))
                } else if multiline || secret {
                    TextField(label, text: $text, prompt: .regularStaffPrompt(label), axis: .vertical).lineLimit(1...3)
                } else {
                    TextField(label, text: $text, prompt: .regularStaffPrompt(label))
                }
            }
            // A one-time-code type keeps iOS from offering to save the value to Passwords.
            .textContentType(secret ? .oneTimeCode : nil).keyboardType(keyboard)
            .textInputAutocapitalization(.never).autocorrectionDisabled().privacySensitive(secret)
            .focused($focused).accessibilityLabel(label)
            .frame(maxWidth: .infinity, alignment: .leading)
            if pastes {
                PasteButton(payloadType: String.self) { values in
                    guard let value = values.first else { return }
                    Task { @MainActor in text = value.trimmingCharacters(in: .whitespacesAndNewlines) }
                }
                .labelStyle(.titleOnly).buttonBorderShape(.roundedRectangle(radius: RegularStaffTheme.Radius.md)).controlSize(.small)
                .tint(RegularStaffTheme.Item.control).foregroundStyle(RegularStaffTheme.text).fixedSize()
            }
        }
        .modifier(ConnectWell())
        .contentShape(Rectangle()).onTapGesture { focused = true }
    }
}
