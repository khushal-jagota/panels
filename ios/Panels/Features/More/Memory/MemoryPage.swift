import SwiftUI

/// The settings of self-improving staff, in the order of the web.
struct MemoryPage: View {
    @Environment(AppStore.self) private var store
    @State private var sheets = MemorySourceSheets()
    @State private var changesKey = false
    private var memory: StaffMemory { store.memory }

    var body: some View {
        List {
            if let view = memory.view { content(view) }
        }
        .panelsNavigationTitle(MemoryWords.name).panelsScreen()
        .scrollDismissesKeyboard(.immediately)
        .screenLoadState(MemoryWords.name.lowercased(), hasContent: memory.view != nil, error: memory.page.error) { await memory.refresh() }
        .panelsRefreshable { await memory.refresh() }
        .resourceDemand(memory.page)
        .resourceDemand(memory.tokens, active: memory.view?.activity == "on")
        .resourceDemand(memory.lessonsNotUsed)
        .memorySourceSheets(sheets)
        .sheet(isPresented: $changesKey) { MemoryKeySheet(saved: memory.view?.searchService.flatMap(MemorySearchService.init)) }
    }

    @ViewBuilder private func content(_ view: MemoryView) -> some View {
        if !view.available {
            note("This installation does not have the programs for this.")
        } else if view.agents.isEmpty, view.choices == nil {
            Section {
                NavigationLink(value: AppRoute.settingsPage(.backends)) {
                    Text("The machine that runs Regular Staff has no agent for this. Add one there under Backends.").foregroundStyle(PanelsTheme.muted)
                }
            }.listRowBackground(PanelsTheme.raised)
        } else if let choices = view.choices, view.setupState == .done || view.setupState == .starting {
            problems(view)
            work(view, choices)
            Section { MemorySourceRows(sheets: sheets) } header: {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                    SettingsHeading("Learn from these accounts")
                    Text(MemoryWords.whatItLearns).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
                }.textCase(nil)
            }.listRowBackground(PanelsTheme.raised)
            Section {
                MemorySwitchRow(title: "At the start", description: "When a conversation starts, and after it is compacted.",
                                isOn: choices.bringsAtStart, identifier: "memory.start") { .choices(.init(bringsAtStart: $0)) }
                MemorySwitchRow(title: "With each message", description: "Up to three pages that fit the message. Each page comes once.",
                                isOn: choices.bringsWithMessages, identifier: "memory.messages") { .choices(.init(bringsWithMessages: $0)) }
            } header: { SettingsHeading("What your staff gets without a search") }.listRowBackground(PanelsTheme.raised)
            models(view, choices)
            tokens(view, choices)
        } else {
            Section { MemorySetupOffer(view: view) }.listRowBackground(PanelsTheme.raised)
        }
    }

    private func note(_ text: String) -> some View {
        Section { Text(text).foregroundStyle(PanelsTheme.muted) }.listRowBackground(PanelsTheme.raised)
    }

    @ViewBuilder private func problems(_ view: MemoryView) -> some View {
        if let problem = view.problem, problem.showsOnPage {
            let title = problem.title ?? "Learning has stopped."
            Section {
                if problem.offersTryAgain {
                    MemoryActionRow(title: title, text: problem.text, isProblem: true, button: "Try again", failed: "Could not try again.", change: .tryAgain)
                } else {
                    SettingsRow(title: title, detail: problem.text, titleColor: PanelsTheme.error, lead: { EmptyView() }, ending: { EmptyView() })
                }
            }.listRowBackground(PanelsTheme.raised).accessibilityIdentifier("memory.problem")
        }
        if view.learning.setAside > 0 || view.learning.firstRemoval != nil {
            Section {
                if view.learning.setAside > 0 {
                    MemoryActionRow(title: view.learning.setAside == 1 ? "One piece of learning failed" : "\(view.learning.setAside) pieces of learning failed",
                                    text: "Regular Staff tried five times. Nothing is lost.", button: "Try again", failed: "Could not try again.", change: .readNotesAgain)
                }
                if let removal = view.learning.firstRemoval {
                    MemoryActionRow(title: "Remove weak ideas",
                                    text: "Once a month, your staff removes ideas that say nothing. This list is a test on a few of them. Your yes counts for all weak ideas, also in later months.",
                                    button: "Yes, remove", failed: "Could not start this. Nothing is removed.", change: .allowRemoval)
                    Text(removal).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted).textSelection(.enabled)
                }
            }.listRowBackground(PanelsTheme.raised)
        }
    }

    private func work(_ view: MemoryView, _ choices: MemoryChoices) -> some View {
        Section {
            if view.setupState == .starting || view.activity == "starting" {
                SettingsRow(view.setupState == .starting ? "Turning on" : "Starting") { RingSpinner(size: .small) }
            }
            MemorySwitchRow(title: "Learn from my work", description: "Off stops the whole memory. Your staff then cannot search it. What it has stays.",
                            isOn: choices.enabled, identifier: "memory.on") { .choices(.init(enabled: $0)) }
            MemorySwitchRow(title: "Only my taste", description: "Makes no lessons about jobs and does not change the guidance. It still keeps notes of finished work.",
                            isOn: choices.onlyMyTaste, identifier: "memory.taste") { .choices(.init(onlyMyTaste: $0)) }
        }.listRowBackground(PanelsTheme.raised)
    }

    private func models(_ view: MemoryView, _ choices: MemoryChoices) -> some View {
        Section {
            ForEach(MemoryModelUse.allCases) { MemoryModelRow(use: $0, view: view) }
            VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                Button { changesKey = true } label: {
                    SettingsRow("Key for better search") {
                        HStack(spacing: PanelsTheme.Space.sm) {
                            Text(view.searchService == nil ? "Add key" : "Change key").font(.subheadline).foregroundStyle(PanelsTheme.muted)
                            SettingsChevron()
                        }
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityIdentifier("memory.key-row")
                if view.searchKeyRefused, let service = view.searchService {
                    Text("\(MemorySearchService(rawValue: service)?.name ?? "The service") refused the last search. The key can be wrong, or the account has no credit. Until it works again, your staff searches by exact words.")
                        .font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.error)
                }
            }
            MemoryIntervalRow(days: choices.daysBetweenNights)
            MemorySwitchRow(title: "Suggest claims",
                            description: "After each night it lists who believes what, and how sure they are. A claim counts only after you accept it in Review. Accept claims on the web. Uses more tokens.",
                            isOn: choices.suggestsClaims, identifier: "memory.claims") { .choices(.init(suggestsClaims: $0)) }
            MemoryLessonsRow()
        }.listRowBackground(PanelsTheme.raised)
    }

    private func tokens(_ view: MemoryView, _ choices: MemoryChoices) -> some View {
        Section {
            MemoryTokensRow(counts: view.activity == "on" ? memory.tokens.value?.tokens : nil,
                            note: view.activity == "on" ? "Not part of your normal usage. Failed calls and search are not counted."
                                : choices.enabled ? "The count shows when it has started." : "The count shows when it is on.")
        } header: { SettingsHeading("Tokens") }.listRowBackground(PanelsTheme.raised)
    }
}

/// Before the setup is finished, the page has only the way into it.
private struct MemorySetupOffer: View {
    let view: MemoryView
    @Environment(AppStore.self) private var store
    var body: some View {
        let (title, text, button) = switch view.setupState {
        case .failed: ("It did not turn on", view.problem?.setupText ?? MemorySetup.couldNotStart, "Open")
        case .unfinished: ("Setup is not finished", "Nothing is read yet.", "Continue")
        default: ("Give your staff a memory", "It remembers what you like, so you do not have to say it twice.", "Set up")
        }
        VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
            SettingsRow(title, detail: text) { EmptyView() }
            Button(button) { Haptics.play(.press); store.memory.setupIsOpen = true }.buttonStyle(ConnectionButtonStyle())
                .accessibilityIdentifier("memory.set-up")
        }.padding(.vertical, PanelsTheme.Space.xs)
    }
}

private struct MemoryIntervalRow: View {
    let days: Int
    @Environment(AppStore.self) private var store
    @State private var failure: String?
    private static let names = [(1, "Every night"), (2, "Every second night"), (7, "Once a week")]
    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
            SettingsRow("How often the night runs", detail: "Regular Staff picks a quiet time. Your staff still learns from finished work each day.") {
                Menu {
                    Picker("How often the night runs", selection: Binding(get: { days }, set: save)) { ForEach(Self.names, id: \.0) { Text($0.1).tag($0.0) } }
                } label: {
                    HStack(spacing: PanelsTheme.Space.xs) {
                        Text(Self.names.first { $0.0 == days }?.1 ?? "").font(.subheadline)
                        Image(systemName: "chevron.up.chevron.down").font(.footnote)
                    }.foregroundStyle(PanelsTheme.muted).frame(minHeight: 44)
                }.accessibilityIdentifier("memory.interval")
            }
            if let failure { Text(failure).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.error) }
        }
    }
    private func save(_ days: Int) {
        failure = nil; Haptics.play(.selection)
        Task {
            do { try await store.memory.change(.choices(.init(daysBetweenNights: days))) }
            catch { failure = ServerActionFailure.unsaved(ServerActionFailure.message(error)); Haptics.play(.error) }
        }
    }
}

private struct MemoryTokensRow: View {
    let counts: MemoryTokens.Counts?
    let note: String
    @State private var period = \MemoryTokens.Counts.week
    private static let periods = [("24h", \MemoryTokens.Counts.day), ("7d", \.week), ("30d", \.month), ("90d", \.quarter)]
    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
            Picker("Token period", selection: $period) { ForEach(Self.periods, id: \.0) { Text($0.0).tag($0.1) } }.accessibleSegmentedPicker().labelsHidden()
            VStack(alignment: .leading, spacing: 2) {
                if let counts {
                    Text(counts[keyPath: period].formatted(.number.notation(.compactName).precision(.significantDigits(1...3))))
                        .font(PanelsTheme.TypeScale.heading).monospacedDigit().foregroundStyle(PanelsTheme.strong).accessibilityIdentifier("memory.tokens")
                }
                Text(note).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
            }
        }.padding(.vertical, PanelsTheme.Space.xs)
    }
}

/// Lessons that a second check stopped. The row asks for nothing, so it has no number.
private struct MemoryLessonsRow: View {
    @Environment(AppStore.self) private var store
    @State private var shows = false
    var body: some View {
        if let lessons = store.memory.lessonsNotUsed.value?.lessons, !lessons.isEmpty {
            SettingsRow("Lessons not used", detail: "Your staff was not sure that these say what you mean.") {
                Button("Show") { shows = true }.buttonStyle(ConnectionKeyStyle()).accessibilityLabel("Show lessons not used").accessibilityIdentifier("memory.lessons")
            }
            .sheet(isPresented: $shows) {
                SheetForm(title: "Lessons not used", cancelTitle: "Done", isFullHeight: true, action: SheetAction()) {
                    Section {
                        Text("A second check stopped these, because they possibly do not say what you mean. Nobody works with them. If one is right, say it again in your next task.")
                            .foregroundStyle(PanelsTheme.muted)
                    }
                    ForEach(Array(lessons.enumerated()), id: \.offset) { Section { MemoryLessonView(lesson: $0.element) } }
                }
            }
        }
    }
}
private struct MemoryLessonView: View {
    let lesson: MemoryLessonsNotUsed.Lesson
    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
            ForEach(Array(lesson.said.enumerated()), id: \.offset) { _, said in
                if let answered = said.answered { Text("You answered: “\(answered)”").lineLimit(2).foregroundStyle(PanelsTheme.faint) }
                Text("You said: “\(said.words)”")
            }
            Text(lesson.title).fontWeight(.semibold).foregroundStyle(PanelsTheme.strong)
            Text(lesson.text)
            Text("Stopped on \(Date(timeIntervalSince1970: lesson.stoppedAt).formatted(.dateTime.day().month(.wide)))")
                .font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.faint)
        }.font(.subheadline).textSelection(.enabled)
    }
}
