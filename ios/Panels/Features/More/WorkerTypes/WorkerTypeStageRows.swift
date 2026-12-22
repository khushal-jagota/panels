import SwiftUI

/// The stages of a Worker type on two cards. A hold on a stage opens its menu, and a move of the
/// finger takes the row along.
struct WorkerTypeStageRows: View {
    let workerType: String
    let editor: WorkerTypeEditor
    let record: WorkerTypeRecord
    let open: (String?) -> Void

    private enum Row: Identifiable {
        case stage(WorkerTypeRecord.Stage), removed(WorkerTypeEditor.Removed)
        var id: String { switch self { case .stage(let stage): stage.id; case .removed(let item): "removed-" + item.id } }
    }
    private var rows: [Row] {
        var rows = record.stages.filter { !editor.isUnnamed($0.id) }.map(Row.stage)
        if let item = editor.removed {
            rows.insert(.removed(item), at: rows.firstIndex { $0.id == item.after }.map { $0 + 1 } ?? 0)
        }
        return rows
    }

    var body: some View {
        Section {
            StageRow(name: "Across the workflow", stage: nil, hasProblem: editor.hasProblem(stage: nil)) { open(nil) }
        }.listRowBackground(PanelsTheme.raised)
        Section {
            ForEach(rows) { row in
                switch row {
                case .stage(let stage):
                    StageRow(name: stage.name, stage: stage, hasProblem: editor.hasProblem(stage: stage.id)) { open(stage.id) }
                        .modifier(StageMenu(moves: moves(stage), run: { run($0, stage.id) }))
                        .moveDisabled(!stage.canMove)
                case .removed(let item): removedRow(item).moveDisabled(true)
                }
            }.onMove(perform: drop)
            Button { if let id = editor.add() { open(id) } } label: {
                Label("Add stage", systemImage: "plus").foregroundStyle(PanelsTheme.muted)
            }.accessibilityIdentifier("worker-type-add-stage")
        } footer: {
            if let notice = editor.notices.last { WorkerTypeProblemLine(words: notice.words) }
        }.listRowBackground(PanelsTheme.raised)
    }

    private func removedRow(_ item: WorkerTypeEditor.Removed) -> some View {
        HStack(spacing: PanelsTheme.Space.md) {
            Text(item.name).strikethrough().foregroundStyle(PanelsTheme.faint).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(item.name + ", removed")
            Button("Undo") { Haptics.play(.tap); editor.undoRemove() }.buttonStyle(.borderless).foregroundStyle(PanelsTheme.text)
                .accessibilityLabel("Undo: put \(item.name) back").accessibilityIdentifier("worker-type-undo")
        }
    }

    /// Nil for Brief and Done, which keep their places.
    private func moves(_ stage: WorkerTypeRecord.Stage) -> StageMenu.Moves? {
        guard stage.canMove, let at = record.stages.firstIndex(where: { $0.id == stage.id }) else { return nil }
        return .init(up: at > 0 && record.stages[at - 1].canMove, down: at + 1 < record.stages.count && record.stages[at + 1].canMove)
    }

    private func run(_ action: StageMenu.Action, _ id: String) {
        guard let at = record.stages.firstIndex(where: { $0.id == id }) else { return }
        switch action {
        case .up: editor.move(id, to: at - 1); Haptics.play(.snap)
        case .down: editor.move(id, to: at + 2); Haptics.play(.snap)
        case .remove: editor.remove(id)
        }
    }

    private func drop(_ from: IndexSet, _ to: Int) {
        let rows = rows
        guard let from = from.first, case .stage(let stage) = rows[from] else { return }
        // The row with Undo is not a stage.
        let place = rows[..<to].count { if case .stage = $0 { true } else { false } }
        editor.move(stage.id, to: place)
    }
}

private struct StageRow: View {
    let name: String
    let stage: WorkerTypeRecord.Stage?
    let hasProblem: Bool
    let open: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Button(action: open) {
            HStack(spacing: PanelsTheme.Space.md) {
                if typeSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) { title; ending }.frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    title.frame(maxWidth: .infinity, alignment: .leading)
                    ending
                }
                SettingsChevron()
            }.contentShape(Rectangle())
        }.foregroundStyle(PanelsTheme.text).accessibilityElement(children: .ignore).accessibilityLabel(spoken).accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("worker-type-stage-" + (stage?.id ?? "across"))
    }

    private var title: some View { Text(name).multilineTextAlignment(.leading) }
    private var ending: some View {
        HStack(spacing: PanelsTheme.Space.sm) {
            if hasProblem { WorkerTypeProblemDot() }
            if let mode { Text(mode) }
            if let count = stage?.questions.count, count > 0 {
                HStack(spacing: PanelsTheme.Space.xs) { Image(systemName: "text.bubble").imageScale(.small); Text("\(count)").monospacedDigit() }
            }
        }.font(.subheadline).foregroundStyle(PanelsTheme.faint)
    }
    private var mode: String? { stage?.isPaired == true ? "Paired" : stage?.isCommand == true ? "Command" : nil }
    private var spoken: String {
        let count = stage?.questions.count ?? 0
        return [name, hasProblem ? "Not saved" : nil, mode, count > 0 ? "\(count) review question\(count == 1 ? "" : "s")" : nil]
            .compactMap { $0 }.joined(separator: ", ")
    }
}

/// The long-press menu of a stage. VoiceOver has the same actions without a hold.
private struct StageMenu: ViewModifier {
    enum Action { case up, down, remove }
    struct Moves: Equatable { let up: Bool, down: Bool }
    let moves: Moves?
    let run: (Action) -> Void

    func body(content: Content) -> some View {
        if let moves {
            content
                .contextMenu {
                    Button("Move up", systemImage: "arrow.up") { run(.up) }.disabled(!moves.up)
                    Button("Move down", systemImage: "arrow.down") { run(.down) }.disabled(!moves.down)
                    Button("Remove", systemImage: "trash", role: .destructive) { run(.remove) }
                }
                .menuOrder(.fixed)
                .accessibilityActions {
                    if moves.up { Button("Move up") { run(.up) } }
                    if moves.down { Button("Move down") { run(.down) } }
                    Button("Remove") { run(.remove) }
                }
        } else { content }
    }
}

/// The one red dot of a text that did not save.
struct WorkerTypeProblemDot: View {
    var body: some View { Circle().fill(PanelsTheme.Item.failure).frame(width: 6, height: 6).accessibilityLabel("Not saved") }
}

/// Why something did not save, with what the person can do.
struct WorkerTypeProblemLine: View {
    struct Choice { let title: String, run: () -> Void }
    let words: String
    var choices: [Choice] = []

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: PanelsTheme.Space.md) { line.fixedSize(); Spacer(minLength: 0); buttons }
            VStack(alignment: .leading, spacing: 0) { line; HStack(spacing: PanelsTheme.Space.xl) { buttons } }
        }.font(PanelsTheme.TypeScale.small).frame(maxWidth: .infinity, alignment: .leading)
            .onAppear { Haptics.play(.error) }
            .onChange(of: words) { _, _ in Haptics.play(.error) }
    }
    private var line: some View { Text(words).foregroundStyle(PanelsTheme.error).textSelection(.enabled) }
    private var buttons: some View {
        ForEach(choices, id: \.title) { choice in
            Button(choice.title, action: choice.run).buttonStyle(.borderless).foregroundStyle(PanelsTheme.text).fixedSize().frame(minHeight: 44)
        }
    }
}

/// The line under one text that did not save.
struct WorkerTypeTextProblem: View {
    let editor: WorkerTypeEditor
    let part: WorkerTypePart
    var body: some View {
        if let problem = editor.problem(part) { WorkerTypeProblemLine(words: problem.words, choices: choices(problem)) }
    }
    private func choices(_ problem: WorkerTypeEditor.Problem) -> [WorkerTypeProblemLine.Choice] {
        let showSaved = WorkerTypeProblemLine.Choice(title: "Show saved") { editor.showSaved(part) }
        return switch problem {
        case .failed: [.init(title: "Try again") { editor.tryAgain(part) }]
        case .changed: (editor.showsSaved(part) ? [] : [showSaved]) + [.init(title: "Save mine") { editor.saveMine(part) }]
        case .removed: [showSaved]
        }
    }
}
