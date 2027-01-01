import SwiftUI

/// The icons of web/src/components/memory/MacSourceIcon.svelte.
struct MemoryMacIcon: View {
    let source: MemoryMacSource
    var size: CGFloat = 22
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    var body: some View {
        let side = size * min(scale, 1.6)
        Image(systemName: source == .imessage ? "message.fill" : "person.text.rectangle.fill")
            .resizable().scaledToFit().foregroundStyle(.white).padding(side * 0.2)
            .frame(width: side, height: side)
            .background(source == .imessage ? Color(hex: 0x35c759) : Color(hex: 0x8d867a), in: RoundedRectangle(cornerRadius: side * 0.27))
            .accessibilityHidden(true)
    }
}

/// The middle of the connect sheet for iMessage. The person allows each access once, on the Mac. The same as web MessagesSetup.svelte.
struct MessagesSetup: View {
    let request: ConnectRequest
    let store: AppStore
    let onConnected: () -> Void
    let ending: ((String) -> AnyView)?
    let done: () -> Void
    @State private var macs: [MessagesMac]?
    @State private var mac: MessagesMac?
    @State private var access: MessagesAccess?
    @State private var linked: String?
    @State private var opened: MessagesRight?
    @State private var helper = "Regular Staff Messages Helper"
    /// The name of the other entry under Full Disk Access on the Mac, while it is on.
    @State private var turnOff: String?
    @State private var looksAgain = false
    @State private var getsHelper: String?
    @State private var action = SheetAction()
    @State private var loading = true
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.md) {
            if let error = action.error ?? failure { Text(error).font(.subheadline).foregroundStyle(RegularStaffTheme.error) }
            if let mac, let access {
                if let linked, let ending, request.right.isGranted(access) { ending(linked) }
                HStack {
                    Text(mac.name).foregroundStyle(RegularStaffTheme.strong)
                    Spacer()
                    if linked != nil { Text("Connected").font(.subheadline).foregroundStyle(RegularStaffTheme.muted) }
                }
                ForEach(MessagesRight.allCases) { right($0, on: mac, access) }
                if let turnOff {
                    say("iMessage no longer needs Full Disk Access for \"\(turnOff)\". Turn it off there. Only \"\(helper)\" needs it.")
                    wide("Open Full Disk Access", .plain) { act { try await check(mac, "full_disk_access"); looksAgain = true } }
                }
                if linked != nil { wide("Done", press: done) }
                else if access.disk || access.contacts { wide("Connect iMessage") { act { try await link(mac, sending: false) } } }
                if linked == nil, (macs?.count ?? 0) > 1 { wide("Choose another Mac", .quiet) { self.mac = nil; self.access = nil } }
            } else if action.busy || loading {
                HStack(spacing: RegularStaffTheme.Space.sm) { RingSpinner(size: .small); Text(getsHelper.map { "Getting \(helper) for \($0)…" } ?? "Checking the Mac").font(.subheadline) }
                    .frame(maxWidth: .infinity, minHeight: 46)
            } else {
                let macs = macs ?? []
                say(macs.isEmpty ? "Join a Mac or update Regular Staff on it first." : "Choose an awake Mac. You allow each access once, on the Mac.")
                ForEach(macs) { item in
                    wide(item.isAway ? "\(item.name), away" : item.name, .plain) { act { try await check(item, "status") } }.disabled(item.isAway)
                }
                if !macs.contains(where: { !$0.isAway }) { wide("Check again", .quiet) { Task { await load() } } }
            }
        }
        .task { await load() }
        // The line goes away by itself after the person turns the entry off on the Mac.
        .task(id: looksAgain) {
            while looksAgain, turnOff != nil, !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                if let mac, !action.busy, !Task.isCancelled { _ = try? await check(mac, "status") }
            }
            looksAgain = false
        }
    }

    private func right(_ right: MessagesRight, on mac: MessagesMac, _ access: MessagesAccess) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(right.title).foregroundStyle(RegularStaffTheme.text)
                Spacer()
                if right.isAllowed(access, on: mac) { Text("Allowed").font(.subheadline).foregroundStyle(RegularStaffTheme.muted) }
                else {
                    Button(opened == right ? "Check again" : right.key) {
                        act {
                            let now = try await check(mac, opened == right ? "status" : right.rawValue)
                            opened = right.isGranted(now) ? nil : right
                            if right.isGranted(now), linked == nil || right == .automation { try await link(mac, sending: right == .automation) }
                        }
                    }
                    .buttonStyle(ConnectionKeyStyle()).disabled(action.busy).accessibilityIdentifier("imessage.\(right.rawValue)")
                }
            }.frame(minHeight: 36)
            // The phone has a System Settings of its own, so this says where the window is.
            say(opened == right ? "The window opens on \(mac.name), not on this iPhone. \(right.help(helper))" : right.reason)
        }
    }
    private func say(_ words: String) -> some View {
        Text(words).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted).fixedSize(horizontal: false, vertical: true)
    }
    private func wide(_ title: String, _ kind: ConnectionButtonStyle.Kind = .primary, press: @escaping () -> Void) -> some View {
        Button(title, action: press).buttonStyle(ConnectionButtonStyle(kind: kind)).disabled(action.busy)
    }

    private func act(_ work: @escaping () async throws -> Void) { action.start(work, onSuccess: {}) }
    private func load() async {
        loading = true; failure = nil
        defer { loading = false }
        linked = request.account.flatMap { $0.isStopped ? nil : $0.accountId }
        do {
            let found = try await store.client.messagesMacs(of: linked)
            macs = found
            if found.count == 1, !found[0].isAway { try await check(found[0], "status") }
        } catch { failure = ServerActionFailure.readMessage(error) }
    }
    @discardableResult private func check(_ item: MessagesMac, _ step: String) async throws -> MessagesAccess {
        getsHelper = item.needsHelper == true ? item.name : nil
        defer { getsHelper = nil }
        let answer = try await store.client.messagesSetup(item.machineId, action: step)
        helper = answer.helper; mac = item; access = answer.access; turnOff = answer.turnOffFullDiskAccess
        return answer.access
    }
    private func link(_ item: MessagesMac, sending: Bool) async throws {
        let account = try await store.client.connectWithKey(.init(service: request.service, accountId: linked ?? request.account?.accountId, authType: "custom_credential",
                                                                  fields: ["machine_id": item.machineId].merging(sending ? ["sending": "true"] : [:]) { $1 }))
        linked = account.accountId
        if sending { mac?.sending = true }
        onConnected()
        let accounts = store.resources.handle(ConnectionResources.accounts)
        await accounts.refreshNow()
    }
}
