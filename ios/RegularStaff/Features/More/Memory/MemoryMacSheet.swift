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

/// Connects one source of a Mac, and follows it until the person allowed it there. The home watches the Mac, so the person can close
/// the sheet and go on at the Mac.
struct MemoryMacSheet: View {
    let source: MemoryMacSource
    /// False until the person read what the source gives and pressed Continue.
    @State private var follows: Bool
    @State private var picked: String?
    /// The person opened the settings of the Mac from this sheet.
    @State private var opened = false
    @State private var action = SheetAction()
    @State private var height: CGFloat = 320
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    init(source: MemoryMacSource, isChosen: Bool) { self.source = source; _follows = State(initialValue: isChosen) }

    private var view: MemoryView? { store.memory.view }
    private var macs: [MemoryMac] { view?.macs ?? [] }
    private var chosen: MemoryMacSources.Chosen? { view?.macSources?[source] }
    private var machineID: String {
        picked ?? (follows ? chosen?.machineId : nil) ?? (macs.first { !$0.isAway } ?? macs.first)?.machineId ?? ""
    }
    private var mac: String { macs.first { $0.machineId == machineID }?.name ?? chosen?.machineName ?? "the Mac" }

    var body: some View {
        ScrollView {
            VStack(spacing: RegularStaffTheme.Space.md) { step }
                .multilineTextAlignment(.center).padding(.horizontal, 20).padding(.top, RegularStaffTheme.Space.xl).padding(.bottom, RegularStaffTheme.Space.md)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        // With large text a step is longer than the sheet. The next one starts at its top.
        .id("\(follows) \(opened) \(chosen?.state.kind ?? "")")
        .scrollBounceBehavior(.basedOnSize)
        .overlay(alignment: .topTrailing) { SheetCloseButton { dismiss() }.padding(RegularStaffTheme.Space.sm) }
        .modifier(PaperSheet())
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.height(height + RegularStaffTheme.Space.lg)])
        .presentationDragIndicator(.visible)
        .resourceDemand(store.memory.page)
    }

    @ViewBuilder private var step: some View {
        let kind = chosen?.state.kind
        if macs.isEmpty {
            head("\(source.name) needs a Mac", "No Mac here has GBrain Helper yet")
            say("It is the small app that reads for your staff. Add a Mac, or update the one that you have. You find your Macs in Settings, under Machines.")
            wide("Done") { dismiss() }
        } else if !follows {
            if source == .imessage {
                head("Connect iMessage", "Read your messages")
                say("**All your agents can read your messages**, also what other people wrote to you.")
                say("It starts with the last 30 days. It never sends.")
            } else {
                head("Connect Apple Contacts", "Read names, numbers and email addresses")
                say("**All your agents can read your contacts.**")
                say("macOS asks next, on \(mac). Its text says “read and update”. Regular Staff only reads. An agent that works on \(mac) can turn updates on.")
            }
            HStack {
                Text("Mac").foregroundStyle(RegularStaffTheme.muted)
                Spacer()
                Picker("Mac", selection: Binding(get: { machineID }, set: { picked = $0 })) {
                    ForEach(macs) { Text($0.isAway ? "\($0.name), away" : $0.name).tag($0.machineId) }
                }.tint(RegularStaffTheme.text)
            }.modifier(ConnectWell())
            if source == .imessage { say("Messages come from one Mac only.") }
            wide("Continue", press: connect)
        } else if kind == "ready" {
            head("\(source.name) is connected", "All your agents can read it.")
            say(view?.choices?.enabled == true ? "Self-improving staff now learns from it." : "Self-improving staff will learn from it after you turn it on.")
            wide("Done") { dismiss() }
        } else if kind == "away" {
            head("Open \(mac)", "It is away")
            wait("Goes on when the Mac is back.")
        } else if kind == "failed" {
            head("\(source.name) is not connected", mac)
            Text(chosen?.state.reason ?? "").font(.subheadline).foregroundStyle(RegularStaffTheme.error).textSelection(.enabled)
            wide("Try again", press: connect)
        } else if kind == "not_asked" {
            head("Connect Apple Contacts", "macOS asks for it")
            opensOnTheMac
            wait("Answer on \(mac).")
            wide("Ask again", .plain, press: allow)
        } else if kind == "no_access", opened {
            head("Allow it on \(mac)", "Goes on when GBrain Helper is on")
            opensOnTheMac
            wait("Turn on GBrain Helper.")
            wide("Open System Settings again", .plain, press: allow)
        } else if kind == "no_access" {
            if source == .imessage {
                head("Allow it on \(mac)", "macOS keeps your messages locked")
                say("Turn on **GBrain Helper** under Full Disk Access. It is the small app that reads for your staff.")
                say("macOS has no smaller access for messages. GBrain Helper uses it only for your messages. An agent that works on \(mac) can also ask it for all of them.")
            } else {
                head("Apple Contacts has no access", "macOS asks only once")
                say("On \(mac), turn on **GBrain Helper** in System Settings, under Contacts.")
            }
            opensOnTheMac
            wide("Open System Settings", press: allow)
            if source == .contacts { wide("Not now", .quiet) { dismiss() } }
        } else {
            head("Connect \(source.name)", mac)
            wait("Starting GBrain Helper on the Mac.")
        }
        if let error = action.error { Text(error).font(.subheadline).foregroundStyle(RegularStaffTheme.error) }
    }

    /// The phone has a System Settings of its own, so the sheet says where the window is.
    private var opensOnTheMac: some View { say("The window opens on \(mac), not on this iPhone.") }
    private func head(_ title: String, _ line: String) -> some View {
        VStack(spacing: RegularStaffTheme.Space.xs) {
            MemoryMacIcon(source: source, size: 48).padding(.bottom, RegularStaffTheme.Space.sm)
            Text(title).regularStaffScaledFont(size: 22, relativeTo: .title2, weight: .semibold).foregroundStyle(RegularStaffTheme.strong)
            Text(line).font(.subheadline).foregroundStyle(RegularStaffTheme.faint)
        }.accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
    }
    private func say(_ words: String) -> some View {
        Text(LocalizedStringKey(words)).font(.subheadline).foregroundStyle(RegularStaffTheme.muted).fixedSize(horizontal: false, vertical: true)
    }
    private func wait(_ words: String) -> some View {
        HStack(spacing: RegularStaffTheme.Space.sm) { RingSpinner(size: .small); Text(words).font(.subheadline).foregroundStyle(RegularStaffTheme.text) }.frame(minHeight: 30)
    }
    private func wide(_ title: String, _ kind: ConnectionButtonStyle.Kind = .primary, press: @escaping () -> Void) -> some View {
        Button(title) { Haptics.play(.press); press() }.buttonStyle(ConnectionButtonStyle(kind: kind)).disabled(action.busy)
    }
    private func connect() {
        let machine = machineID
        picked = machine
        action.start({ try await store.memory.change(.mac(source, machineID: machine)) }, onSuccess: { follows = true; opened = false })
    }
    private func allow() {
        action.start({ try await store.memory.change(.allowOnMac(source)) }, onSuccess: { opened = true })
    }
}
