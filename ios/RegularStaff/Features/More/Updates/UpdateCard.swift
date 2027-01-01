import SwiftUI

struct UpdatesView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        List {
            if let status = store.updateStatus {
                let copy = status.copy
                if status.isOffered {
                    let behind = status.phoneIsBehind(Int(NativeBuildGate.build))
                    Section {
                        summary(status.offerTitle, lead: behind ? copy.phone.behind : copy.confirm.lead)
                        if behind {
                            Link(copy.phone.testflight, destination: URL(string: "itms-beta://")!)
                                .accessibilityIdentifier("updates.testflight")
                        }
                        else { HomeInstallButton(store: store, status: status) }
                    }.listRowBackground(RegularStaffTheme.raised)
                    if behind {
                        Section { HomeInstallButton(store: store, status: status) }.listRowBackground(RegularStaffTheme.raised)
                    }
                } else if status.state == "failed" {
                    Section {
                        summary(copy.failed.title, lead: status.card?.experience?.failure?.previousVersionAvailable == true ? copy.failed.restored : "")
                        if status.canRetryServer {
                            updateAction(copy.failed.retry, id: "updates.retry-server", action: .retryServer, status: status)
                        }
                    }.listRowBackground(RegularStaffTheme.raised)
                } else if status.machineFailure == nil {
                    Section {
                        if status.state == "updating" {
                            summary(copy.updating.title, lead: "")
                        } else if status.state == "check_unavailable" || status.state == "not_checked" {
                            summary(status.title, lead: status.card?.detail ?? "")
                        } else {
                            summary(copy.current, lead: "")
                        }
                    }.listRowBackground(RegularStaffTheme.raised)
                }
                ForEach(status.agentPrograms ?? [], id: \.machineId) { computer in
                    Section(computer.name) {
                        if let note = computer.note { Text(note).foregroundStyle(RegularStaffTheme.faint) }
                        ForEach(computer.programs, id: \.name) { program in
                            VStack(alignment: .leading) {
                                LabeledContent(program.name, value: program.result)
                                if let step = program.step { Text(step).font(.footnote) }
                                if let id = program.retryId {
                                    updateAction(copy.failed.retry, id: "updates.retry-program", action: .retryProgram(id), status: status)
                                }
                            }
                        }
                    }.listRowBackground(RegularStaffTheme.raised)
                }
                if let failure = status.machineFailure {
                    Section {
                        summary(failure.phoneTitle, lead: failure.phoneLead)
                        if failure.canRetry {
                            updateAction(copy.failed.retry, id: "updates.retry-machines", action: .retryMachines, status: status)
                        }
                    }.listRowBackground(RegularStaffTheme.raised)
                }
            } else {
                Section {
                    summary(store.updateFailure == nil ? "Connecting to Regular Staff" : "Update status unavailable", lead: "")
                    Button("Try now") { Task { await store.updateResource.refreshNow() } }
                }.listRowBackground(RegularStaffTheme.raised)
            }
            if let error = store.updateActions.error {
                MoreSelectableText(error, style: .footnote, color: RegularStaffTheme.error)
                    .accessibilityIdentifier("updates.error")
            }
        }
        .accessibilityIdentifier("updates.card")
        .regularStaffNavigationTitle("Updates").regularStaffScreen()
    }

    private func summary(_ title: String, lead: String) -> some View {
        VStack(spacing: RegularStaffTheme.Space.xs) {
            UpdateAppIcon(size: 60)
                .padding(.bottom, RegularStaffTheme.Space.sm)
            Text(title).font(.headline).foregroundStyle(RegularStaffTheme.strong)
            if !lead.isEmpty {
                Text(lead).font(.footnote).foregroundStyle(RegularStaffTheme.faint)
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.vertical, RegularStaffTheme.Space.lg)
    }

    private func updateAction(_ title: String, id: String, action: RegularStaffUpdateAction, status: RegularStaffUpdateStatus) -> some View {
        Button(title) { store.runUpdate(action, status: status) }
            .accessibilityIdentifier(id)
            .disabled(!store.updateConnected || store.updateActions.busy(status))
    }
}

struct HomeInstallButton<Label: View>: View {
    let label: Label
    let identifier: String
    init(store: AppStore, status: RegularStaffUpdateStatus, identifier: String, @ViewBuilder label: () -> Label) {
        self.identifier = identifier
        self.store = store
        self.status = status
        self.label = label()
    }

    let store: AppStore
    let status: RegularStaffUpdateStatus
    @State private var offer: RegularStaffUpdateStatus?

    var body: some View {
        Button { offer = status } label: { label }
            .accessibilityIdentifier(identifier)
            .disabled(!store.updateConnected || store.updateActions.busy(status))
            .alert(offer?.copy.confirm.title ?? "", isPresented: Binding(
                get: { offer != nil }, set: { if !$0 { offer = nil } }
            ), presenting: offer) { status in
                Button(status.copy.confirm.cancel, role: .cancel) { offer = nil }
                Button(status.copy.confirm.action) { store.runUpdate(.install, status: status) }
            } message: { status in
                if let message = status.confirmationMessage { Text(message) }
            }
    }
}

extension HomeInstallButton where Label == Text {
    init(store: AppStore, status: RegularStaffUpdateStatus) {
        self.init(store: store, status: status, identifier: "updates.install") { Text(status.copy.phone.update) }
    }
}

struct UpdateAppIcon: View {
    let size: CGFloat

    var body: some View {
        Image("update-app-icon")
            .resizable()
            .frame(width: size, height: size)
            .clipShape(.rect(cornerRadius: size * 0.23))
            .accessibilityHidden(true)
    }
}

struct NativeUpdateCover: View {
    let store: AppStore
    let update: RegularStaffUpdateCover
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: RegularStaffTheme.Space.xs) {
            UpdateAppIcon(size: 64)
                .padding(.bottom, RegularStaffTheme.Space.lg)
            Text(update.title)
                .font(.title2.weight(.semibold))
                .foregroundStyle(RegularStaffTheme.strong)
                .contentTransition(.opacity)
                .animation(reduceMotion ? nil : RegularStaffTiming.state.animation, value: update.title)
                .accessibilityAddTraits(.isHeader)
            if !update.lead.isEmpty {
                Text(update.lead).foregroundStyle(RegularStaffTheme.faint).contentTransition(.opacity)
                    .animation(reduceMotion ? nil : RegularStaffTiming.state.animation, value: update.lead)
            }
            if let detail = update.detail, !detail.isEmpty {
                Text(detail).font(.footnote).foregroundStyle(RegularStaffTheme.faint).textSelection(.enabled)
            }
            if update.phase == .failed {
                if let proceed = update.proceed {
                    Button(proceed) { store.updateActions.proceed(store.updateStatus) }
                        .buttonStyle(.borderedProminent).foregroundStyle(RegularStaffTheme.ink)
                        .buttonBorderShape(.capsule)
                        .padding(.top, RegularStaffTheme.Space.lg)
                        .accessibilityIdentifier("updates.continue")
                }
                if let retry = update.retry, let status = store.updateStatus {
                    Button(retry) { store.runUpdate(.retryServer, status: status) }
                        .buttonStyle(.borderless)
                        .padding(.top, RegularStaffTheme.Space.sm)
                        .accessibilityIdentifier("updates.cover.retry")
                }
                if let error = store.updateActions.error {
                    Text(error).font(.footnote).foregroundStyle(RegularStaffTheme.error)
                }
            } else {
                progress
                    .padding(.top, RegularStaffTheme.Space.lg)
            }
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, RegularStaffTheme.Space.xl)
    }

    private var progress: some View {
        TimelineView(.animation(paused: reduceMotion)) { context in
            GeometryReader { geometry in
                let width = geometry.size.width
                let elapsed = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.6) / 1.6
                Capsule().fill(RegularStaffTheme.faint).frame(width: width * 0.3)
                    .offset(x: width * (reduceMotion ? 0.0 : elapsed * 1.3 - 0.3))
            }
        }
        .frame(width: 180, height: 4)
        .background(RegularStaffTheme.progressTrack, in: Capsule())
        .clipShape(Capsule())
        .accessibilityHidden(true)
    }
}

extension AppStore {
    func runUpdate(_ action: RegularStaffUpdateAction, status: RegularStaffUpdateStatus) {
        let api = client
        let resource = updateResource
        guard !updateActions.busy(status) else { return }
        Haptics.play(.press); Haptics.prepare(.success)
        let shown = updateActions.error
        Task {
            guard api.baseURL == baseURL else { return }
            await updateActions.perform(action, status: status, api: api) { await resource.refreshNow() }
            if updateActions.error == nil { Haptics.play(.success) } else { Haptics.playError(shown: shown, now: updateActions.error) }
        }
    }
}
