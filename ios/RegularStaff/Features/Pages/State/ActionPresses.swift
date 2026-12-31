import Foundation
import Observation

/// The presses on one set of buttons, as `ActionButtons.svelte` has them on the web.
@MainActor @Observable final class ActionPresses {
    enum Place: Equatable {
        case typical
        /// The place of a button that HTML drew, in its web view.
        case drawn(CGRect)
        var isDrawn: Bool { self != .typical }
    }
    enum Step: Equatable { case asks, runs, done(PressAnswer), failed(String, said: String)
        /// The button is another one now, so this box cannot press it.
        case changed(String, said: String)
    }
    /// The box at a button.
    struct Box: Equatable {
        let action: SavedButton
        let place: Place
        /// A person surely pressed this button.
        let sure: Bool
        /// The button is in the page of an agent that asks first, so the box shows all that it sends.
        var isClosed = false
        var pressID = UUID().uuidString
        var step = Step.asks
    }

    private(set) var box: Box?
    private(set) var running: SavedButton?
    private(set) var done: (action: SavedButton, answer: PressAnswer)?
    @ObservationIgnored var actions: [SavedButton] = []
    @ObservationIgnored var isPressable = false
    @ObservationIgnored var send: ((SavedButton, PressBody) async throws -> PressAnswer)?
    @ObservationIgnored var openChat: (() -> Void)?
    @ObservationIgnored private var forgetting: Task<Void, Never>?
    @ObservationIgnored private let doneTime: Duration

    init(doneTime: Duration = .milliseconds(2400)) { self.doneTime = doneTime }

    func press(_ act: SealedPage.Act) {
        if let action = SavedButton.pressed(act, in: actions) { press(action, at: .drawn(act.place), sure: act.isDirect, isClosed: act.isClosed) }
    }

    /// `sure` is false when HTML can have pressed with a focus that it moved. Then the app asks first.
    func press(_ action: SavedButton, at place: Place = .typical, sure: Bool = true, isClosed: Bool = false) {
        // The second of two quick presses finds the first one running, done or asking.
        guard isPressable, running == nil, done?.action != action, box?.action != action else { return }
        forgetting?.cancel()
        done = nil
        let next = Box(action: action, place: place, sure: sure, isClosed: isClosed)
        if action.ask != nil || action.confirm != nil || !sure { box = next } else { box = nil; run(next, "") }
    }

    /// The button in the box.
    func go(_ answer: String) {
        guard let box else { return }
        switch box.step {
        case .asks:
            let said = answer.trimmingCharacters(in: .whitespacesAndNewlines)
            if box.action.ask == nil || !said.isEmpty { run(box, said) }
        case .failed(_, let said): run(box, said)
        case .runs, .done, .changed: break
        }
    }

    func close() { if running == nil { box = nil } }

    private func run(_ pressed: Box, _ answer: String) {
        guard let send, running == nil else { return }
        running = pressed.action
        var next = pressed
        next.step = .runs
        // A typical button shows itself that it works.
        if box != nil || pressed.place.isDrawn { box = next }
        Task {
            defer { running = nil }
            do {
                let said = try await send(pressed.action, PressBody(pressId: pressed.pressID, answer: answer, action: pressed.action.saved))
                done = (pressed.action, said)
                next.step = .done(said)
                box = pressed.place.isDrawn && said.opensChat != true ? next : nil
                if said.opensChat == true { openChat?() }
                forgetting = Task { [doneTime] in
                    do { try await Task.sleep(for: doneTime) } catch { return }
                    if case .done = box?.step { box = nil }
                    done = nil
                }
            } catch {
                // The home keeps its answer to a press ID, so only a press without an answer uses it again.
                if !ServerReadFailure(error).cannotReach && !ServerActionFailure.mayBeDone(error) { next.pressID = UUID().uuidString }
                let reason = ServerActionFailure.message(error)
                next.step = (error as? APIError)?.isChangedButton == true ? .changed(reason, said: answer) : .failed(reason, said: answer)
                box = next
            }
        }
    }
}
