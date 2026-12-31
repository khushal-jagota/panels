import SwiftUI

/// The first setup, over the whole app. The home keeps the step and the choices, so the person can leave and come back.
struct MemorySetup: View {
    static let couldNotStart = "The memory could not start. Nothing was read."
    let goToReview: () -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var sheets = MemorySourceSheets()
    @State private var saving = false
    @State private var problem: String?
    /// From the last step a person changes one thing, and comes back.
    @State private var changing = false
    @State private var service = MemorySearchService.voyage
    @State private var key = ""
    @State private var signIn: BackendSignInRequest?
    @State private var begun = false
    private var memory: StaffMemory { store.memory }

    private enum Shown: Equatable { case step(MemorySetupStep), failed, done }

    var body: some View {
        ZStack {
            MemorySetupLook.wall.ignoresSafeArea()
            if let view = memory.view, view.available, !view.agents.isEmpty || view.choices != nil {
                let shown = shown(view)
                MemorySetupScene(scene: scene(shown), isLit: shown == .done)
                step(shown, view)
            } else {
                Group {
                    if memory.view != nil { Text("This installation cannot set this up now.").foregroundStyle(MemorySetupLook.soft) }
                    else { ReadPlaceholder(label: "Loading…", error: memory.page.error) { await memory.refresh() } }
                }.padding(RegularStaffTheme.Space.xl)
            }
        }
        .foregroundStyle(RegularStaffTheme.text)
        .overlay(alignment: .topTrailing) {
            Button { dismiss() } label: {
                Image(systemName: "xmark").font(.system(size: 15, weight: .semibold)).foregroundStyle(MemorySetupLook.ink)
                    .frame(width: 44, height: 44).background(MemorySetupLook.card.opacity(0.6), in: Circle())
            }.buttonStyle(.plain).padding(.trailing, RegularStaffTheme.Space.md).padding(.top, RegularStaffTheme.Space.xs)
                .accessibilityLabel("Close").accessibilityIdentifier("memory-setup.close")
        }
        .resourceDemand(memory.page)
        .memorySourceSheets(sheets, isSetup: true)
        .sheet(item: $signIn) { request in
            BackendSignInSheet(request: request, requests: .live(store.client, row: request.row)) { _ in await memory.refresh() }
        }
        .onChange(of: memory.view?.setupState, initial: true) { old, state in
            // An open setup counts as started, so the page and the card say how to go on.
            if state == .new, !begun, memory.view?.available == true { begun = true; save(MemoryPatch(setupStep: .memory)) }
            if state == .done, old == .starting { Haptics.play(.success) }
        }
        .onChange(of: problem) { _, problem in
            if let problem { Haptics.play(.error); AccessibilityNotification.Announcement(problem).post() }
        }
    }

    private func shown(_ view: MemoryView) -> Shown {
        switch view.setupState {
        case .done: .done
        case .failed where view.choices?.setupStep == .on: .failed
        default: .step(view.choices?.setupStep ?? .memory)
        }
    }
    /// The accounts, the key and the largest text need the room of the picture.
    private func scene(_ shown: Shown) -> String? {
        if typeSize.isAccessibilitySize { return nil }
        return switch shown {
        case .step(.accounts), .step(.search): nil
        case .step(.on), .failed, .done: "off"
        case .step(let step): step.rawValue
        }
    }

    // MARK: Steps

    @ViewBuilder private func step(_ shown: Shown, _ view: MemoryView) -> some View {
        Group {
            switch shown {
            case .done:
                page("Your staff is learning.", "Work as usual. It learns from each task that you finish.") {} buttons: { button("Go to Review", goToReview) }
            case .failed:
                page("It did not turn on.", view.problem?.setupText ?? Self.couldNotStart) {} buttons: {
                    button("Try again", turnOn)
                    button("Choose other models", isMain: false) { change(.models) }
                }
            case .step(.memory):
                page("Give your staff a memory.", "Your staff remembers what you like and what you do not like, so you do not have to say it twice.") {} buttons: { button("Set up", next) }
            case .step(.learn):
                page("Choose what it learns.", "You can change it later.") { learnCards(onlyTaste: view.choices?.onlyMyTaste == true) } buttons: { button("Continue", next) }
            case .step(.models): models(view)
            case .step(.accounts):
                let learns = view.learnsFrom(memory.sources) != nil
                page("Learn from your accounts.", MemoryWords.whatItLearns) { MemorySetupCard { MemorySourceRows(isSetup: true, sheets: sheets) } }
                    buttons: { button(learns ? "Continue" : "Skip", isMain: learns, next) }
            case .step(.search): search
            case .step(.on): last(view)
            }
        }
        .id(shownID(shown))
        .transition(reduceMotion ? .opacity : .asymmetric(insertion: .offset(x: 24).combined(with: .opacity), removal: .opacity))
        .animation(RegularStaffTiming.move.animation, value: shown)
    }
    private func shownID(_ shown: Shown) -> String { "\(shown)" }

    private func page(_ title: String, _ lead: String, @ViewBuilder content: () -> some View, @ViewBuilder buttons: () -> some View) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text(title).regularStaffScaledFont(size: 30, relativeTo: .largeTitle, weight: .semibold).tracking(-0.6).foregroundStyle(MemorySetupLook.ink)
                    .padding(.trailing, 44).accessibilityAddTraits(.isHeader)
                Text(lead).regularStaffScaledFont(size: 16, relativeTo: .callout).foregroundStyle(MemorySetupLook.soft).lineSpacing(2)
                    .padding(.top, RegularStaffTheme.Space.sm).padding(.bottom, 20)
                content()
            }
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 20).padding(.top, 56).padding(.bottom, 20)
        }
        .scrollBounceBehavior(.basedOnSize).scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: RegularStaffTheme.Space.sm) {
                if let problem {
                    Text(problem).font(.subheadline).foregroundStyle(MemorySetupLook.error).frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("memory-setup.problem")
                }
                buttons()
            }
            .padding(.horizontal, 20).padding(.vertical, 10)
            // Words that scroll must not show behind the button.
            .background { if typeSize.isAccessibilitySize || [.accounts, .search].contains(memory.view?.choices?.setupStep) { MemorySetupLook.wall.ignoresSafeArea() } }
        }
    }
    private func button(_ title: String, isMain: Bool = true, isBusy: Bool = false, isOff: Bool = false, _ press: @escaping () -> Void) -> some View {
        Button { Haptics.play(.press); press() } label: {
            HStack(spacing: 9) { if isBusy { RingSpinner(size: .compact, color: MemorySetupLook.buttonInk) }; Text(title).multilineTextAlignment(.center) }
                .regularStaffScaledFont(size: 17, relativeTo: .body, weight: .semibold)
                .foregroundStyle(isMain ? MemorySetupLook.buttonInk : MemorySetupLook.secondInk)
                .padding(.horizontal, RegularStaffTheme.Space.md).frame(maxWidth: .infinity, minHeight: 50)
                .background(isMain ? MemorySetupLook.button : MemorySetupLook.second, in: RoundedRectangle(cornerRadius: 14))
        }
        .buttonStyle(.plain).disabled(saving || isBusy || isOff).opacity(isOff ? 0.4 : 1)
        .accessibilityIdentifier("memory-setup.\(title)")
    }

    private func learnCards(onlyTaste: Bool) -> some View {
        MemoryLearnCards(onlyTaste: onlyTaste) { save(MemoryPatch(onlyMyTaste: $0), waits: false) }
    }

    @ViewBuilder private func models(_ view: MemoryView) -> some View {
        let signedOut = view.signedOutAgents
        let complete = MemoryModelUse.allCases.allSatisfy { view.modelID($0) != nil }
        page("Choose two models.", "One takes notes, and one keeps the memory. They run in the background on your own agents, and use their tokens.") {
            MemorySetupCard { ForEach(MemoryModelUse.allCases) { MemoryModelRow(use: $0, view: view) } }
            ForEach(signedOut) { agent in
                VStack(alignment: .leading, spacing: 0) {
                    Text("\(agent.label) is not signed in on the home machine.")
                    Button("Sign in") { openSignIn(agent) }.buttonStyle(.plain).underline().frame(minHeight: 44).contentShape(Rectangle())
                        .accessibilityLabel("Sign in to \(agent.label)")
                }.font(.subheadline).foregroundStyle(MemorySetupLook.error).padding(.top, RegularStaffTheme.Space.md)
            }
        } buttons: {
            // The agents of the two models stand in the choices from here on. A later new agent does not change them.
            button("Continue", isOff: !signedOut.isEmpty || !complete) {
                save(MemoryPatch(notesModel: view.chosenModel(.notes), memoryModel: view.chosenModel(.memory), setupStep: following(.models)))
            }
        }
    }

    private var search: some View {
        let typed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        return page("Help your staff find things.", "Your staff searches its memory by exact words. With a key from one of these services, it also finds things that mean the same. With Voyage, the first 200 million tokens are free.") {
            MemorySearchServices(service: $service, fill: MemorySetupLook.card, ring: MemorySetupLook.ink).padding(.bottom, RegularStaffTheme.Space.md)
            MemorySetupCard { MemoryKeySteps(service: service, key: $key) }
        } buttons: {
            button(typed.isEmpty ? "Skip" : saving ? "Checking" : "Continue", isMain: !typed.isEmpty, isBusy: saving && !typed.isEmpty) {
                save(MemoryPatch(setupStep: following(.search), searchKey: typed.isEmpty ? nil : .save(service, typed))) { key = "" }
            }
        }
        .onChange(of: service) { _, _ in key = ""; problem = nil }
        .onChange(of: key) { _, _ in problem = nil }
    }

    private func last(_ view: MemoryView) -> some View {
        let starting = view.setupState == .starting
        let rows: [(String, String, MemorySetupStep)] = [
            ("Learns", view.choices?.onlyMyTaste == true ? "Only your taste" : "Your taste and your work", .learn),
            ("Models", "\(view.modelName(.notes) ?? "No model") and \(view.modelName(.memory) ?? "No model")", .models),
            ("Accounts", view.learnsFrom(memory.sources) ?? "None", .accounts),
            ("Search", view.searchService.map { "By meaning, with \(MemorySearchService(rawValue: $0)?.name ?? $0)" } ?? "By exact words", .search),
        ]
        return page("Turn it on.", "Nothing is read before this.") {
            MemorySetupCard {
                ForEach(rows, id: \.0) { row in
                    SettingsRow(row.0, detail: row.1) {
                        Button("Change") { change(row.2) }.buttonStyle(ConnectionKeyStyle()).disabled(starting || saving).accessibilityLabel("Change \(row.0)")
                    }
                }
            }
        } buttons: { button(starting ? "Turning on" : "Turn on", isBusy: starting, turnOn) }
    }

    // MARK: Saves

    private func following(_ step: MemorySetupStep) -> MemorySetupStep {
        let all = MemorySetupStep.allCases
        return changing ? .on : all[min(all.count - 1, all.firstIndex(of: step)! + 1)]
    }
    private func next() { save(MemoryPatch(setupStep: following(memory.view?.choices?.setupStep ?? .memory))) }
    private func change(_ step: MemorySetupStep) { save(MemoryPatch(setupStep: step)) { changing = true } }
    private func turnOn() { save(MemoryPatch(enabled: true, setupStep: .on)) }

    /// A choice on a step shows at once, so the person does not wait for it.
    private func save(_ patch: MemoryPatch, waits: Bool = true, then: @escaping () -> Void = {}) {
        problem = nil
        if waits { saving = true }
        Task {
            do {
                try await memory.change(.choices(patch))
                if waits { changing = false }
                then()
            } catch { problem = ServerActionFailure.message(error) }
            if waits { saving = false }
        }
    }

    private func openSignIn(_ agent: MemoryAgent) {
        Task {
            do {
                let home = ModelResources.homeMachineID
                guard let card = try await store.client.backendCards(machineID: home, refresh: false).first(where: { $0.backendKey == agent.backendKey }) else { return }
                let name = store.machines.first { $0.machineId == home }?.name ?? "The home machine"
                signIn = .init(row: BackendRow(backend: agent.backendKey, label: agent.label, checksForUpdates: false), action: .signIn,
                               machines: [.init(machineID: home, name: name, available: true, card: card)], ticked: [home])
            } catch { problem = ServerActionFailure.readMessage(error) }
        }
    }
}

/// The colors of the pictures, from web/src/components/office.
enum MemorySetupLook {
    static let wall = Color(dark: 0x08090d, light: 0xcca38a)
    static let ink = Color(dark: 0xececec, light: 0x201a13)
    static let soft = Color(dark: 0xa7a7a7, light: 0x45331f)
    static let error = Color(dark: 0xe08d87, light: 0x6b170c)
    static let card = Color(dark: 0x121212, light: 0xfffefd)
    static let button = Color(dark: 0xededed, light: 0x1a1611)
    static let buttonInk = Color(dark: 0x141414, light: 0xfbf8f3)
    static let second = Color(dark: 0x2a2a2a, light: 0xfffefd)
    static let secondInk = Color(dark: 0xececec, light: 0x201a13)
}

/// The rows of a list on one card.
private struct MemorySetupCard<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        VStack(spacing: 0) {
            Group(subviews: content) { rows in
                ForEach(rows) { row in
                    if row.id != rows.first?.id { Divider().overlay(RegularStaffTheme.border) }
                    row.padding(.vertical, RegularStaffTheme.Space.xs).frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                }
            }
        }
        .padding(.horizontal, RegularStaffTheme.Space.lg).padding(.vertical, RegularStaffTheme.Space.xs)
        .background(MemorySetupLook.card, in: RoundedRectangle(cornerRadius: 22))
    }
}

/// The room behind the words. The last one has the lamps off, and they go on when the memory is on.
private struct MemorySetupScene: View {
    let scene: String?
    let isLit: Bool
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        // An overlay keeps the size of the screen. The picture itself is wider, and would push the words out.
        Color.clear.overlay(alignment: .bottomTrailing) {
            ZStack {
                if let scene {
                    ZStack {
                        picture(scene)
                        if scene == "off" { picture("on").opacity(isLit ? 1 : 0) }
                    }
                    .id(scene).transition(.opacity)
                }
            }
            .frame(width: 738, height: 415)
            .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.22), .init(color: .black, location: 0.84), .init(color: .clear, location: 1)],
                                 startPoint: .top, endPoint: .bottom))
            .mask(LinearGradient(stops: [.init(color: .clear, location: 0.44), .init(color: .black, location: 0.6)], startPoint: .leading, endPoint: .trailing))
            .offset(x: 8, y: -28)
        }
        .clipped().allowsHitTesting(false).accessibilityHidden(true)
        .animation(reduceMotion ? nil : RegularStaffTiming.colour.animation, value: scene)
        .animation(reduceMotion ? nil : RegularStaffTiming.colour.animation, value: isLit)
        .ignoresSafeArea(.keyboard)
    }
    @ViewBuilder private func picture(_ name: String) -> some View {
        if let path = Bundle.main.path(forResource: "\(name)-\(scheme == .dark ? "night" : "day")", ofType: "webp", inDirectory: "memory-setup"),
           let image = UIImage(contentsOfFile: path) { Image(uiImage: image).resizable() }
    }
}

private struct MemoryLearnCards: View {
    let onlyTaste: Bool
    let choose: (Bool) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
        layout {
            card(false, ["heart", "checklist"], "Your taste and your work", "What you like, and how you want each job done.")
            card(true, ["heart"], "Only your taste", "What you like. It makes no lessons about jobs.")
        }.fixedSize(horizontal: false, vertical: true)
            .accessibilityElement(children: .contain).accessibilityLabel("What it learns")
    }
    private func card(_ taste: Bool, _ symbols: [String], _ title: String, _ line: String) -> some View {
        let isOn = taste == onlyTaste
        return Button { Haptics.play(.selection); if !isOn { choose(taste) } } label: {
            VStack(alignment: .leading, spacing: RegularStaffTheme.Space.xs) {
                HStack(spacing: 7) { ForEach(symbols, id: \.self) { Image(systemName: $0) } }.font(.system(size: 22, weight: .light)).foregroundStyle(RegularStaffTheme.muted)
                    .accessibilityHidden(true)
                Spacer(minLength: RegularStaffTheme.Space.lg)
                Text(title).font(.body.weight(.semibold)).foregroundStyle(RegularStaffTheme.strong)
                Text(line).font(.subheadline).foregroundStyle(RegularStaffTheme.muted)
            }
            .multilineTextAlignment(.leading).padding(RegularStaffTheme.Space.lg)
            .frame(maxWidth: .infinity, minHeight: 172, maxHeight: .infinity, alignment: .topLeading)
            .background(MemorySetupLook.card, in: RoundedRectangle(cornerRadius: 18))
            .overlay { if isOn { RoundedRectangle(cornerRadius: 18).strokeBorder(MemorySetupLook.ink, lineWidth: 2) } }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

/// Where the person gets a key for search by meaning, and the place to paste it.
private struct MemoryKeySteps: View {
    let service: MemorySearchService
    @Binding var key: String
    @Environment(\.openURL) private var openURL
    var body: some View {
        numbered(1, "Make an account at \(service.name)") {
            Button { openURL(service.page) } label: { OutsideLabel("Open \(service.name)") }.buttonStyle(ConnectionKeyStyle())
        }
        numbered(2, service.payment.title, service.payment.line) {}
        numbered(3, "Open API keys, and create a key") {}
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
            numbered(4, "Paste the key here") {}
            ConnectField(label: "\(service.name) key", text: $key, secret: true, pastes: true).accessibilityIdentifier("memory-setup.key")
        }.padding(.bottom, RegularStaffTheme.Space.sm)
    }
    private func numbered(_ number: Int, _ title: String, _ line: String? = nil, @ViewBuilder ending: () -> some View) -> some View {
        SettingsRow(title: title, detail: line, lead: {
            Text("\(number)").font(.caption.weight(.semibold)).foregroundStyle(RegularStaffTheme.text).frame(minWidth: 22, minHeight: 22)
                .background(RegularStaffTheme.Item.control, in: Circle())
        }, ending: ending)
    }
}
