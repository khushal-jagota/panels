import SwiftUI

/// One stage of a Worker type, or the text across the workflow.
struct WorkerTypeStageView: View {
    let workerType: String
    let stageID: String?
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    /// The page keeps its words while it closes.
    @State private var last: WorkerTypeRecord?
    @State private var isClosing = false

    private func holds(_ record: WorkerTypeRecord?) -> Bool { record.map { record in stageID.map { record.stage($0) != nil } ?? true } ?? false }

    var body: some View {
        let editor = store.workerTypeEditor(workerType), shown = editor.shown
        Group {
            if let record = holds(shown) ? shown : last {
                WorkerTypeStageForm(editor: editor, record: record, stage: stageID.flatMap(record.stage))
            } else { Color.clear }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity).regularStaffScreen()
        .modifier(WorkerTypeReading(workerType: workerType))
        // The stage went away, here or at the home.
        .onChange(of: shown, initial: true) { _, record in
            if holds(record) { last = record } else if record != nil, !isClosing { isClosing = true; dismiss() }
        }
    }
}

struct WorkerTypeStageForm: View {
    let editor: WorkerTypeEditor
    let record: WorkerTypeRecord
    let stage: WorkerTypeRecord.Stage?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var titleIsVisible = true
    @State private var isEditingGuidance = false
    @FocusState private var isNaming: Bool

    private var name: String { stage?.name ?? "Across the workflow" }
    private var isUnnamed: Bool { stage.map { editor.isUnnamed($0.id) } ?? false }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                head
                if stage?.isDone == true {
                    Text("The work ends here.").font(.subheadline).foregroundStyle(RegularStaffTheme.faint)
                } else {
                    if let command = stage?.raw["command"], stage?.isCommand == true { commandPart(command) }
                    guidance
                    if let stage { WorkerTypeQuestions(editor: editor, stage: stage, begins: nameIfNew) }
                }
            }.padding(.horizontal, RegularStaffTheme.Space.lg).padding(.bottom, 64)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(RegularStaffTheme.surface)
        .animation(reduceMotion ? nil : RegularStaffTiming.move.animation, value: problems)
        .navigationTitle(name).navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text(name).font(.headline.weight(.medium)).lineLimit(1).opacity(titleIsVisible ? 0 : 1)
                    .animation(reduceMotion ? nil : RegularStaffTiming.state.animation, value: titleIsVisible).accessibilityHidden(titleIsVisible)
            }
            if let stage, stage.canMove, !isUnnamed {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("Remove", systemImage: "trash", role: .destructive) { editor.remove(stage.id) }
                    } label: { BarIcon("More", systemImage: "ellipsis") }.tint(RegularStaffTheme.text).accessibilityLabel("More")
                }
            }
        }
        .onAppear { if isUnnamed { isNaming = true } }
        .onDisappear {
            editor.leave(stage: stage?.id)
            guard let stage else { return }
            editor.commit(.name(stage.id))
            editor.dropUnnamed(stage.id)
        }
    }

    /// The lines on this page, so that a new one opens its space.
    private var problems: [String] {
        let parts: [WorkerTypePart] = stage.map { [.guidance($0.id), .questions($0.id), .stage($0.id)] } ?? [.guidance(nil)]
        return parts.compactMap { editor.problem($0)?.words } + [headNotice].compactMap { $0 }
    }
    private var headNotice: String? { stage.flatMap { stage in editor.notices.last { $0.stage == stage.id }?.words } }

    // MARK: The name and who works on it

    private var head: some View {
        VStack(alignment: .leading, spacing: 0) {
            Group {
                if let stage {
                    TextField("Stage name", text: Binding(get: { stage.name }, set: { write($0, of: stage.id) }), axis: .vertical)
                        .focused($isNaming).submitLabel(.done).tint(RegularStaffTheme.accent)
                        .accessibilityLabel("Stage name").accessibilityIdentifier("worker-type-stage-name")
                        .padding(.bottom, 2)
                        .overlay(alignment: .bottom) { if isNaming { Rectangle().fill(RegularStaffTheme.border).frame(height: 1) } }
                        .onChange(of: isNaming) { _, isNaming in if !isNaming { named(stage.id) } }
                } else { Text(name).accessibilityAddTraits(.isHeader) }
            }
            .font(.largeTitle.weight(.semibold)).foregroundStyle(RegularStaffTheme.strong)
            .onScrollVisibilityChange(threshold: 0.2) { titleIsVisible = $0 }
            if let stage, !stage.isDone { ownership(stage) }
            if let stage { WorkerTypeTextProblem(editor: editor, part: .stage(stage.id)) }
            if let headNotice { WorkerTypeProblemLine(words: headNotice) }
        }
    }

    @ViewBuilder private func ownership(_ stage: WorkerTypeRecord.Stage) -> some View {
        let words = stage.isCommand ? "Command" : stage.isPaired ? WorkerGroup.yours.title : WorkerGroup.agent.title
        Group {
            if stage.isCommand { Text(words).frame(minHeight: 44) } else {
                Menu {
                    Picker("Stage ownership", selection: Binding(get: { stage.ownership }, set: { choose($0, stage.id) })) {
                        Text(WorkerGroup.agent.title).tag("worker")
                        Text(WorkerGroup.yours.title).tag(stage.isPaired ? stage.ownership : "user")
                    }
                } label: { Text(words).frame(minHeight: 44).contentShape(Rectangle()) }
                    .accessibilityLabel("Stage ownership: " + words).accessibilityIdentifier("worker-type-ownership")
            }
        }.font(.subheadline).foregroundStyle(RegularStaffTheme.muted)
    }

    private func choose(_ ownership: String, _ id: String) {
        guard ownership != stage?.ownership else { return }
        Haptics.play(.selection)
        editor.choose(ownership: ownership, of: id)
    }

    private func write(_ text: String, of id: String) {
        // Return ends the name.
        if text.contains(where: \.isNewline) { isNaming = false }
        editor.type(.name(id), .string(text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).joined(separator: " ")))
    }

    private func named(_ id: String) {
        editor.commit(.name(id))
        guard editor.isUnnamed(id) else { return }
        // The next text gets the keyboard a moment later, and then the stage stays.
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(300))
            if !isNaming, editor.isUnnamed(id) { editor.dropUnnamed(id) }
        }
    }

    /// A person can write the text of a new stage before its name.
    private func nameIfNew() {
        guard let stage, isUnnamed, stage.name.allSatisfy(\.isWhitespace) else { return }
        editor.type(.name(stage.id), .string(WorkerTypeEditor.newName))
        editor.commit(.name(stage.id))
    }

    // MARK: Its text

    private var guidance: some View {
        let part = WorkerTypePart.guidance(stage?.id)
        return WorkerTypePartFrame(title: "Guidance") {
            FormattedTextEditor(source: Binding(get: { stage?.guidance ?? record.guidance }, set: { editor.type(part, .string($0)) }),
                                label: "Guidance", placeholder: stage == nil ? "Instructions that apply to every stage" : "What must this stage produce?") { isEditing in
                isEditingGuidance = isEditing
                if isEditing { nameIfNew() } else { editor.commit(part) }
            }
            .background(RegularStaffTheme.well, in: .rect(cornerRadius: RegularStaffTheme.wellRadius))
            .overlay { if isEditingGuidance { RoundedRectangle(cornerRadius: RegularStaffTheme.wellRadius).strokeBorder(RegularStaffTheme.border) } }
            WorkerTypeTextProblem(editor: editor, part: part).padding(.horizontal, RegularStaffTheme.Space.lg)
        }
    }

    private func commandPart(_ command: PageJSON) -> some View {
        WorkerTypePartFrame(title: "Command") {
            Text(command["text"].text).font(.callout.monospaced()).foregroundStyle(RegularStaffTheme.muted).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading).padding(RegularStaffTheme.Space.lg)
                .background(RegularStaffTheme.well, in: .rect(cornerRadius: RegularStaffTheme.wellRadius))
        }
    }
}

/// The small title of a part, with the part under it.
struct WorkerTypePartFrame<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title).font(.footnote.weight(.medium)).foregroundStyle(RegularStaffTheme.faint).padding(.leading, RegularStaffTheme.Space.lg).accessibilityAddTraits(.isHeader)
            content
        }
    }
}

/// The review questions of a stage, with an open row at the end.
struct WorkerTypeQuestions: View {
    let editor: WorkerTypeEditor
    let stage: WorkerTypeRecord.Stage
    /// A question gets the keyboard.
    let begins: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var rows: [Row] = []
    @State private var next = ""
    @FocusState private var focus: Place?

    private struct Row: Identifiable, Equatable { let id = UUID(); var text: String; var isRemoved = false }
    private enum Place: Hashable { case question(UUID), next }
    private var part: WorkerTypePart { .questions(stage.id) }
    private var texts: [String] { rows.filter { !$0.isRemoved }.map(\.text) }

    var body: some View {
        WorkerTypePartFrame(title: "Review questions") {
            VStack(spacing: 0) {
                ForEach($rows) { $row in
                    if row.isRemoved { removedRow(row) } else { questionRow($row) }
                    Rectangle().fill(RegularStaffTheme.border).frame(height: 1).padding(.leading, 38).padding(.trailing, RegularStaffTheme.Space.lg)
                }
                HStack(alignment: .top, spacing: RegularStaffTheme.Space.md) {
                    FirstLine { Image(systemName: "plus").font(.footnote).foregroundStyle(RegularStaffTheme.faint) }.frame(minWidth: 12).accessibilityHidden(true)
                    TextField("Add a question", text: Binding(get: { next }, set: { text in
                        next = text
                        if text.contains(where: \.isNewline) { ask() }
                    }), prompt: Text("Add a question").foregroundStyle(RegularStaffTheme.faint), axis: .vertical)
                        .focused($focus, equals: .next).submitLabel(.next).accessibilityIdentifier("worker-type-add-question")
                }.modifier(QuestionSpace()).onTapGesture { focus = .next }
            }
            .regularStaffScaledFont(size: 16).foregroundStyle(RegularStaffTheme.text).tint(RegularStaffTheme.accent)
            .background(RegularStaffTheme.raised, in: .rect(cornerRadius: RegularStaffTheme.wellRadius))
            WorkerTypeTextProblem(editor: editor, part: part).padding(.horizontal, RegularStaffTheme.Space.lg)
        }
        .onChange(of: stage.questions, initial: true) { _, questions in
            // The record has no spaces around a question. New rows would take the keyboard away.
            let same = texts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            if questions != texts, questions != same { rows = questions.map { Row(text: $0) } }
        }
        .onChange(of: focus) { old, new in
            if new != nil { begins() }
            leave(old)
        }
        .onChange(of: scenePhase) { _, phase in if phase == .background { leave(focus) } }
        .onDisappear { leave(focus); ask() }
    }

    private func questionRow(_ row: Binding<Row>) -> some View {
        let id = row.wrappedValue.id, number = (rows.filter { !$0.isRemoved }.firstIndex { $0.id == id } ?? 0) + 1, isHere = focus == .question(id)
        return HStack(alignment: .top, spacing: RegularStaffTheme.Space.md) {
            FirstLine { Text("\(number)").font(.footnote.monospacedDigit()).foregroundStyle(RegularStaffTheme.faint).fixedSize() }.frame(minWidth: 12).accessibilityHidden(true)
            TextField("Question", text: Binding(get: { row.wrappedValue.text }, set: { write($0, id) }), axis: .vertical)
                .focused($focus, equals: .question(id)).submitLabel(.next).accessibilityLabel("Review question \(number)")
            FirstLine { Button { remove(id) } label: { Image(systemName: "xmark").font(.footnote).foregroundStyle(RegularStaffTheme.muted).frame(width: 44, height: 44) }.buttonStyle(.plain) }
                .frame(width: 20)
                .opacity(isHere ? 1 : 0).allowsHitTesting(isHere).accessibilityLabel("Remove question \(number)")
                .animation(reduceMotion ? nil : RegularStaffTiming.state.animation, value: isHere)
        }.modifier(QuestionSpace())
    }

    private func removedRow(_ row: Row) -> some View {
        HStack(spacing: RegularStaffTheme.Space.md) {
            Text("Question removed").foregroundStyle(RegularStaffTheme.faint).frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 24)
            Button("Undo") { Haptics.play(.tap); put(row.id, back: true) }.buttonStyle(.plain).padding(.vertical, -10).frame(minHeight: 44).padding(.vertical, -10)
        }.modifier(QuestionSpace()).transition(.opacity)
    }

    private func write(_ text: String, _ id: UUID) {
        guard let at = rows.firstIndex(where: { $0.id == id }) else { return }
        let lines = text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).map(String.init)
        rows[at].text = lines.first ?? ""
        if lines.count > 1 {
            // Each pasted line is one question. Return alone goes to the next one.
            let new = lines.dropFirst().filter { !$0.allSatisfy(\.isWhitespace) }.map { Row(text: $0) }
            rows.insert(contentsOf: new, at: at + 1)
            focus = rows[(at + 1 + new.count)...].first { !$0.isRemoved }.map { .question($0.id) } ?? .next
        }
        editor.type(part, .array(texts.map(PageJSON.string)))
    }

    private func ask() {
        let new = next.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        next = ""
        guard !new.isEmpty else { return }
        withAnimation(reduceMotion ? nil : RegularStaffTiming.move.animation) { rows += new.map { Row(text: $0) } }
        save()
    }

    /// The keyboard left a question. An empty one goes away.
    private func leave(_ place: Place?) {
        switch place {
        case .next: ask()
        case .question(let id):
            if let row = rows.first(where: { $0.id == id }), !row.isRemoved, row.text.allSatisfy(\.isWhitespace) {
                withAnimation(reduceMotion ? nil : RegularStaffTiming.move.animation) { rows.removeAll { $0.id == id } }
            }
            save()
        case nil: break
        }
    }

    private func remove(_ id: UUID) {
        focus = nil
        put(id, back: false)
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(WorkerTypeEditor.undoSeconds))
            withAnimation(reduceMotion ? nil : RegularStaffTiming.move.animation) { rows.removeAll { $0.id == id && $0.isRemoved } }
        }
    }

    private func put(_ id: UUID, back: Bool) {
        guard let at = rows.firstIndex(where: { $0.id == id }) else { return }
        withAnimation(reduceMotion ? nil : RegularStaffTiming.state.animation) { rows[at].isRemoved = !back }
        save()
    }

    private func save() {
        editor.type(part, .array(texts.map(PageJSON.string)))
        editor.commit(part)
    }
}

/// Something beside the first line of a text field. An empty field of more than one line gives a wrong baseline.
private struct FirstLine<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View { Text(verbatim: "0").hidden().overlay { content } }
}

private struct QuestionSpace: ViewModifier {
    func body(content: Content) -> some View {
        content.padding(.horizontal, RegularStaffTheme.Space.lg).padding(.vertical, 14).frame(minHeight: 52).contentShape(Rectangle())
    }
}
