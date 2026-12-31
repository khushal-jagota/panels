import SwiftUI
import UIKit

struct BackendSignInRequest: Identifiable {
    let id = UUID()
    let row: BackendRow
    let action: BackendSignInAction
    let machines: [BackendMachine]
    let ticked: Set<String>?
    /// The person can keep both logins with "Add account".
    var offersAddAccount = false
    var providerCanListLogin = false
    var stillListed: String { providerCanListLogin ? " The provider can still list the login." : "" }
    var signOutWarning: String? = nil
    var beforeSignOut: String { stillListed + (signOutWarning.map { " " + $0 } ?? "") }
    var label: String { row.fullLabel }
}

struct BackendSignInSheet: View {
    let request: BackendSignInRequest
    let requests: BackendSignInRequests
    let reload: (String) async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var ticked: Set<String>
    @State private var run: BackendSignInRun?
    @State private var action = SheetAction()

    init(request: BackendSignInRequest, requests: BackendSignInRequests, reload: @escaping (String) async -> Void) {
        self.request = request; self.requests = requests; self.reload = reload
        let available = Set(request.machines.filter(\.available).map(\.machineID))
        _ticked = State(initialValue: request.ticked.map(available.intersection) ?? available)
    }

    private var title: String {
        switch request.action {
        case .signIn: "Sign in to \(request.row.title)"
        case .signOut: "Sign out of \(request.row.title)"
        case .switchAccount: "Another account"
        }
    }

    private var notInstalled: Set<String> { Set((run?.steps ?? []).filter(\.installFailed).map(\.id)) }

    var body: some View {
        SheetForm(title: title, confirmTitle: run == nil ? "Start" : run?.finished != true ? nil : notInstalled.isEmpty ? "Done" : "Try again", canConfirm: run != nil || !ticked.isEmpty,
                  cancelTitle: run == nil ? "Cancel" : "Close", action: action, confirm: confirm) {
            if let run { progress(run) } else { choice }
        }
        .presentationDetents([.medium, .large])
        .onDisappear { run?.leave() }
    }

    private var choice: some View {
        Section {
            ForEach(request.machines) { machine in
                CheckRow(label: machine.name + (!machine.available ? " away" : machine.card.installed ? "" : " not installed"), selected: ticked.contains(machine.machineID)) {
                    if ticked.remove(machine.machineID) == nil { ticked.insert(machine.machineID) }
                }
                .disabled(!machine.available).foregroundStyle(machine.available ? RegularStaffTheme.text : RegularStaffTheme.faint)
                .accessibilityIdentifier("sign-in.machine.\(machine.machineID)")
            }
        } header: {
            Text(explanation).font(.subheadline).foregroundStyle(RegularStaffTheme.muted).textCase(nil).padding(.bottom, RegularStaffTheme.Space.sm)
        }
    }

    private var installs: Bool { request.action == .signIn && request.machines.contains { !$0.card.installed } }
    private var explanation: String {
        switch request.action {
        case .signOut: "Signs out on each ticked machine." + request.beforeSignOut
        case .switchAccount: "Signs out of \(request.label), then signs in again on each ticked machine. Choose the new account on the sign-in page." + request.beforeSignOut
            + (request.offersAddAccount ? " Old conversations of this login can stop working. To keep both logins, use Add account." : "")
        case .signIn: request.machines.count == 1 ? "\(installs ? "Installs \(request.label) and signs in" : "Signs in") on \(request.machines[0].name)."
            : "Each machine keeps its own login, so Regular Staff signs in on each ticked machine in turn." + (installs ? " Where \(request.label) is missing, it installs it first." : "")
        }
    }

    @ViewBuilder private func progress(_ run: BackendSignInRun) -> some View {
        ForEach(Array(run.steps.enumerated()), id: \.element.id) { index, step in
            Section {
                VStack(alignment: .leading, spacing: 2) {
                    Text(step.name + (run.steps.count > 1 ? " (\(index + 1) of \(run.steps.count))" : "")).fontWeight(.medium).foregroundStyle(RegularStaffTheme.strong)
                    HStack(spacing: RegularStaffTheme.Space.sm) {
                        if [.installing, .signingOut].contains(step.status) || (step.status == .signingIn && run.signIn == nil) { RingSpinner(size: .compact) }
                        Text(line(step, started: run.signIn != nil)).font(RegularStaffTheme.TypeScale.small)
                            .foregroundStyle(step.status == .failed ? RegularStaffTheme.error : RegularStaffTheme.muted).textSelection(.enabled)
                    }
                }.accessibilityIdentifier("sign-in.step.\(step.id)")
                if run.current == index, let signIn = run.signIn, signIn.isPending {
                    // A new sign-in starts with an empty field, never with an old code.
                    BackendSignInFields(signIn: signIn, run: run).id(signIn.sessionId)
                }
            }
        }
    }

    private func line(_ step: BackendSignInRun.Step, started: Bool) -> String {
        switch step.status {
        case .queued: "Waiting"
        case .installing: "Installing… This can take a few minutes. You can close this. The install goes on, and you sign in later."
        case .signingOut: "Signing out…"
        case .signingIn: started ? "Signing in" : "Starting on \(step.name)…"
        case .done: (step.detail ?? "Done.") + (request.action == .signOut ? request.stillListed : "")
        case .failed: step.detail ?? "Did not finish."
        }
    }

    private func confirm() {
        let chosen = run == nil ? ticked : notInstalled
        guard !chosen.isEmpty else { return dismiss() }
        let next = BackendSignInRun(backend: request.row.id, action: request.action, machines: request.machines.filter { chosen.contains($0.machineID) },
                                    requests: requests, reload: reload)
        run = next
        Task { await next.run() }
    }
}

/// A code and a return address stay in this view: nothing stores them or writes them to a log.
private struct BackendSignInFields: View {
    let signIn: BackendSignIn
    let run: BackendSignInRun
    @Environment(\.openURL) private var openURL
    @State private var pasted = ""
    @State private var copied = false

    private var pastesCode: Bool { signIn.paste == "code" }
    private var answer: String { pasted.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        if signIn.state == "pending" {
            Text(signIn.userCode == nil ? "Open the sign-in page and approve this machine." : "Open the sign-in page and enter this code.")
            if let code = signIn.userCode {
                HStack {
                    Text(code).font(.title3.monospaced().weight(.semibold)).textSelection(.enabled).privacySensitive()
                    Spacer()
                    Button(copied ? "Copied" : "Copy") { UIPasteboard.general.string = code; copied = true }.buttonStyle(.borderless)
                }
            }
            openPage
        } else {
            Text(pastesCode ? "Open the sign-in page and sign in. If the page shows a code, paste it here."
                : "Open the sign-in page and sign in. The browser ends on an address Regular Staff needs: paste it here.")
            openPage
            TextField(pastesCode ? "Code" : "Return address", text: $pasted)
                .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(pastesCode ? .asciiCapable : .URL)
                .privacySensitive().submitLabel(.send).onSubmit(submit)
                .accessibilityIdentifier("sign-in.answer")
            Button("Submit", action: submit).disabled(run.busy || answer.isEmpty)
        }
        Button("Cancel this sign-in", role: .destructive) { run.cancel() }.disabled(run.busy)
        if let error = run.error { MoreSelectableText(error, style: .footnote, color: RegularStaffTheme.error) }
    }

    @ViewBuilder private var openPage: some View {
        if let page = signIn.verificationUrl.flatMap(URL.init(string:)) {
            Button { openURL(page) } label: { Label("Open sign-in page", systemImage: "arrow.up.right.square") }
        }
    }

    private func submit() {
        guard !answer.isEmpty else { return }
        run.submit(answer)
    }
}
