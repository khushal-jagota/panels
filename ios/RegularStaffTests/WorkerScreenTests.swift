import XCTest
@testable import RegularStaff

final class WorkerScreenTests: XCTestCase {
    func testWorkerErrorNamesTheDeciderAndWarnsOnlyForUncertainDelivery() throws {
        let feedback = try APIClient.decoder().decode([TicketDetail.DecisionFeedback].self, from: Data(#"""
        [{"status":"refused","decision":"approve","field_label":"Brief","decided_by":{"kind":"chief","id":"chief"},"decided_by_label":"Chief"}]
        """#.utf8))
        let stopped = WorkerErrorPresentation(reason: "could not start (backend_did_not_start)", feedback: feedback, machine: "Home")
        XCTAssertEqual(stopped.line, "This task couldn’t start.")
        XCTAssertEqual(stopped.explanation, "Home did not start the task. The Boss’s approval of Brief did not reach it.")
        XCTAssertFalse(stopped.uncertain)
        let lost = WorkerErrorPresentation(reason: "delivery uncertain", feedback: feedback, machine: "Home")
        XCTAssertEqual(lost.line, "The Boss’s approval of Brief may not have reached the task.")
        XCTAssertTrue(lost.uncertain)
        let limit = "Codex is at its usage limit. It resets on 26 December at 14:00 UTC."
        XCTAssertEqual(WorkerErrorPresentation(reason: "the turn failed: " + limit, feedback: [], machine: "Home").explanation,
                       limit + " Press Restart and retry after the limit resets. Another Codex model does not help, but a backend that does not use this account can, in a new conversation.")
        let turn = ConversationItemPresentation.turnFailure(limit)
        XCTAssertEqual(turn.reason + ".", limit)
        XCTAssertFalse(turn.offersAnotherModel)
        XCTAssertNotNil(turn.next)
        let named = limit.replacingOccurrences(of: "Codex is", with: "Codex account \"Work 2\" is")
        XCTAssertEqual(ConversationItemPresentation.turnFailure(named).reason + ".", named)
        XCTAssertEqual(ConversationItemPresentation.turnFailure(named).next,
                       "Send a message after the limit resets. Another Codex model does not help, but another account, or a backend that does not use this account, can, in a new conversation.")
        XCTAssertEqual(WorkerErrorPresentation(reason: "the turn failed: " + named, feedback: [], machine: "Home").explanation,
                       named + " Press Restart and retry after the limit resets, or choose another account. Another Codex model does not help, but a backend that does not use this account can, in a new conversation.")
        let namedForModel = "Claude account \"Work\" is at its usage limit for this model. It resets on 26 December at 14:00 UTC."
        let modelTurn = ConversationItemPresentation.turnFailure(namedForModel)
        XCTAssertEqual(modelTurn.reason + ".", namedForModel)
        XCTAssertTrue(modelTurn.offersAnotherModel)
        XCTAssertEqual(modelTurn.next, "Choose another model, use another account in a new conversation, or send a message after the limit resets.")
        XCTAssertEqual(WorkerErrorPresentation(reason: "the turn failed: " + namedForModel, feedback: [], machine: "Home").explanation,
                       namedForModel + " Choose another model in the conversation or another account here, or press Restart and retry after the limit resets.")
        XCTAssertEqual(ConversationItemPresentation.turnFailure("Claude account \"Work\" is at its usage limit.").reason, "Claude account \"Work\" is at its usage limit")
        let removed = WorkerErrorPresentation(reason: "could not start (account_removed): The account \"Work\" was removed.", feedback: [], machine: "Home")
        XCTAssertEqual(removed.line, "The account \"Work\" was removed.")
        XCTAssertEqual(removed.explanation, "Choose another account, then press Restart and retry.")
        let signedOut = "The account \"Work\" is not signed in on Mac 1."
        let out = WorkerErrorPresentation(reason: "could not start (account_not_signed_in): " + signedOut, feedback: [], machine: "Mac 1")
        XCTAssertEqual(out.line, signedOut)
        XCTAssertEqual(out.explanation, "This task couldn’t start.")
        let cloud = WorkerErrorPresentation(reason: #"could not start (account_not_in_cloud): A cloud computer cannot use the account "Work". Choose the account "Personal" (--account "Personal")."#, feedback: [], machine: "Cloud")
        XCTAssertEqual(cloud.line, #"A cloud computer cannot use the account "Work"."#)
        XCTAssertEqual(cloud.explanation, #"Choose the account "Personal" here, then press Restart and retry."#)
        let forModel = ConversationItemPresentation.turnFailure("Claude is at its usage limit for this model.")
        XCTAssertEqual(forModel.reason, "Claude is at its usage limit for this model")
        XCTAssertTrue(forModel.offersAnotherModel)
        XCTAssertNil(forModel.next)
    }

    private func accounts(_ names: [(id: String, name: String)], standard: String = "claude", removed: String = "") throws -> AgentAccounts {
        let list = names.map { #"{"account_id":"\#($0.id)","program":"claude","name":"\#($0.name)","is_default":\#($0.id == standard)}"# }.joined(separator: ",")
        return try APIClient.decoder().decode(AgentAccounts.self, from: Data(#"{"accounts":[\#(list)],"removed_accounts":[\#(removed)]}"#.utf8))
    }
    private let studio = #"{"account_id":"acc_s","program":"claude","name":"Studio"}"#

    /// Risk: a person with one account sees account names, or a removed account loses its name.
    func testAccountNamesShowOnlyWhileAProgramHasSeveral() throws {
        let one = try accounts([("claude", "Personal")], removed: studio)
        XCTAssertNil(one.shownName(nil, of: "claude"))
        XCTAssertNil(one.shownName("claude", of: "claude"))
        XCTAssertEqual(one.shownName("acc_s", of: "claude"), "Studio")
        let two = try accounts([("claude", "Personal"), ("acc_w", "Work")], standard: "acc_w")
        XCTAssertEqual(two.shownName(nil, of: "claude"), "Work")
        XCTAssertEqual(two.shownName("claude", of: "claude"), "Personal")
        XCTAssertNil(two.shownName(nil, of: "codex"))
        XCTAssertTrue(two.isTaken(" work ", in: "claude"))
        XCTAssertFalse(two.isTaken("Work", in: "claude", except: "acc_w"))
        XCTAssertEqual(AgentAccounts.typed("Work_2/@ a-" + String(repeating: "x", count: 30)), "Work2 a-" + String(repeating: "x", count: 16))
    }

    /// Risk: a save moves an agent to another account that nobody chose, or keeps a removed one.
    func testAPickerRowKeepsOrMovesTheSavedAccount() throws {
        let part = #""readiness":{"selectable":SELECTABLE,"reason":null,"login":{"state":"STATE","last_good_at":null,"stale":false,"reason":null},"models":{"last_good_at":null,"stale":false,"reason":null}}"#
        let yes = part.replacingOccurrences(of: "SELECTABLE", with: "true").replacingOccurrences(of: "STATE", with: "signed_in")
        let no = part.replacingOccurrences(of: "SELECTABLE", with: "false").replacingOccurrences(of: "STATE", with: "signed_out")
        func catalog(_ parts: String) throws -> TicketBackendCatalog {
            let json = #"{"backends":[{"backend_key":"claude","installed":true,"default_model_id":"opus","reasoning_effort_options":["low","high"],"available_models":[{"model_id":"opus","enabled":true}],"# + yes + parts + "}]}"
            return try APIClient.decoder().decode(TicketBackendCatalog.self, from: Data(json.utf8))
        }
        let several = try catalog(#","accounts":[{"account_id":"claude","name":"Personal","is_default":false,"# + no + #"},{"account_id":"acc_w","name":"Work","is_default":true,"# + yes + "}]")
        let two = try accounts([("claude", "Personal"), ("acc_w", "Work")], standard: "acc_w", removed: studio)
        let cards = try XCTUnwrap(several.backends.first).accountCards
        XCTAssertEqual(cards.map(\.id), ["claude@claude", "claude@acc_w"])
        XCTAssertEqual(cards.map(\.backendKey), ["claude", "claude"])
        XCTAssertEqual(cards.map { $0.accountRefusal(machine: "Mac 1") }, ["Not signed in on Mac 1", nil])
        XCTAssertEqual(several.row("claude", account: nil, in: two), "claude@acc_w")
        XCTAssertFalse(cards.contains { $0.id == several.row("claude", account: "acc_s", in: two) })
        XCTAssertNil(cards[1].accountToSave(replacing: nil, of: "claude", in: two), "The default keeps running")
        XCTAssertEqual(cards[0].accountToSave(replacing: nil, of: "claude", in: two), "claude")
        XCTAssertEqual(cards[1].accountToSave(replacing: "claude", of: "claude", in: two), "acc_w")
        var picks = ModelChoice(backend: "claude@claude", model: "opus", effort: "high")
        picks.selectBackend("claude@acc_w", in: cards)
        XCTAssertEqual([picks.backend, picks.model, picks.effort], ["claude@acc_w", "opus", "high"])
        var open = ModelChoice(backend: "claude@claude", model: "unlisted", effort: "medium")
        open.selectBackend("claude@acc_w", in: cards, keepingModel: true)
        XCTAssertEqual([open.backend, open.model, open.effort], ["claude@acc_w", "unlisted", "medium"])
        XCTAssertTrue(open.usable(in: cards[1]))

        let single = try catalog(""), one = try accounts([("claude", "Personal")], removed: studio)
        let card = try XCTUnwrap(single.backends.first)
        XCTAssertEqual(card.accountCards.map(\.id), ["claude"])
        XCTAssertEqual(single.row("claude", account: "claude", in: one), "claude")
        XCTAssertEqual(single.row("claude", account: "acc_s", in: one), "claude@acc_s")
        XCTAssertEqual(card.accountToSave(replacing: "acc_s", of: "claude", in: one), "claude")
        XCTAssertNil(card.accountToSave(replacing: nil, of: "claude", in: nil), "An older home gets no account")
        // A pick of only the model names no account, so the choice still follows the default.
        XCTAssertNil(cards[1].accountToSend(replacing: nil, of: "claude", in: two))
        XCTAssertEqual(cards[0].accountToSend(replacing: nil, of: "claude", in: two), "claude")
        XCTAssertEqual(card.accountToSend(replacing: "acc_s", of: "claude", in: one), "claude")
        XCTAssertNil(card.accountToSend(replacing: "acc_w", of: "claude", in: two), "A cloud computer has only the first account")
        // The open conversation lost its account, and one is left: no row is the present one.
        XCTAssertNil(single.card("claude", account: "acc_s", in: one))
        XCTAssertEqual(single.card("claude", account: "claude", in: one)?.id, "claude")
        // The model sheet stays on the saved account, also when it is removed or not signed in.
        func start(_ list: TicketBackendCatalog, _ saved: String?, _ known: AgentAccounts) -> ModelChoice {
            list.newConversationStart(chosen: nil, saved: .init(employeeBackend: "claude", employeeLaunchModel: "opus", employeeLaunchReasoningEffort: "low", employeeAccountId: saved),
                                      standard: "claude", known: known, cards: list.backends.flatMap(\.accountCards))
        }
        XCTAssertEqual(start(several, "acc_s", two), ModelChoice(backend: "claude@acc_s", model: "opus", effort: "low"))
        XCTAssertEqual(start(several, "claude", two).backend, "claude@claude")
        XCTAssertEqual(start(single, "acc_s", one).backend, "claude@acc_s")
        XCTAssertEqual(start(several, nil, two).backend, "claude@acc_w")
        // A stopped task: nothing is selected while its account cannot run there, and a pick is always sent.
        func restart(_ list: TicketBackendCatalog, _ saved: String?, _ known: AgentAccounts, _ reason: String = "the turn failed") -> RestartAccount {
            RestartAccount(program: "claude", saved: saved, reason: reason, catalog: list, known: known)
        }
        for lost in [restart(single, "acc_w", two), restart(single, "acc_s", one), restart(single, nil, one, "could not start (account_removed): The account \"Studio\" was removed.")] {
            XCTAssertNil(lost.card(nil))
            XCTAssertNil(lost.choice(nil, model: "opus", effort: nil))
            XCTAssertEqual(lost.choice("claude", model: "opus", effort: nil)?.employeeAccountId, "claude")
        }
        let limit = restart(several, "acc_w", two)
        XCTAssertEqual(limit.card(nil)?.id, "claude@acc_w")
        XCTAssertNil(limit.choice(nil, model: "opus", effort: nil), "The saved choice starts again")
        XCTAssertEqual(limit.choice("claude@claude", model: "opus", effort: nil)?.employeeAccountId, "claude")
        XCTAssertFalse(restart(single, nil, one).mustChoose)
        let reviewer = Principal.agent(backend: "claude@acc_w", model: "a/b", effort: "high")
        XCTAssertEqual(reviewer.agentAccount, "acc_w")
        XCTAssertEqual(reviewer.agentRun?.backend, "claude")
    }

    /// Risk: the removal hides an agent that stops, or offers no new default where a person must choose.
    func testRemovalSaysWhatItDoes() throws {
        func use(_ json: String) throws -> AccountUse { try APIClient.decoder().decode(AccountUse.self, from: Data(json.utf8)) }
        // The examples of the removal contract.
        let one = try use(#"{"running_agents":[{"title":"Fix the invoice export"}],"managers":[{"title":"Research"}],"open_ticket_count":3,"reviewing_agent_count":1,"new_default_choices":[{"account_id":"claude","name":"Personal"}]}"#)
        XCTAssertEqual(one.stops?.bold, "Its running agent stops at once:")
        XCTAssertEqual(one.lines.first, "Research, 3 tasks and 1 reviewing agent use this account and cannot start until you choose another.")
        XCTAssertEqual(one.lines.last, "Its login and settings are deleted.")
        let codex = try use(#"{"running_agents":[],"managers":[],"open_ticket_count":0,"reviewing_agent_count":0,"new_default_choices":[],"can_sign_out":true,"sign_out_warning":"This can also sign you out of Codex on your other computers."}"#)
        XCTAssertEqual(codex.lines.last, "Its login and settings are deleted. This can also sign you out of Codex on your other computers.")
        XCTAssertFalse(one.needsChoice, "The only account left becomes the default")
        let notices = try APIClient.decoder().decode(AgentAccounts.self, from: Data(#"{"accounts":[],"removal_notices":[{"notice_id":"n1","program":"claude","account_name":"Work","machine_name":"Mac 1","text":"The sign-out failed."},{"notice_id":"n2","program":"claude","account_name":"Work","machine_name":"Gone Mac","text":"The sign-out failed."}]}"#.utf8))
        XCTAssertEqual(notices.removalNotices?.first.map { [$0.noticeId, $0.machineName, $0.text] }, ["n1", "Mac 1", "The sign-out failed."])
        // A removed machine has no page, so its notice shows on the page of each other machine.
        XCTAssertEqual(notices.notices(on: "Mac 1", machines: ["Mac 1", "VPS 1"]).map(\.noticeId), ["n1", "n2"])
        XCTAssertEqual(notices.notices(on: "VPS 1", machines: ["Mac 1", "VPS 1"]).map(\.noticeId), ["n2"])
        let busy = try use(#"{"running_agents":[{"title":"Fix login"},{"title":"Write docs"}],"managers":[{"title":"Website"}],"open_ticket_count":3,"reviewing_agent_count":1,"new_default_choices":[{"account_id":"claude","name":"Personal"},{"account_id":"acc_s","name":"Studio"}],"can_sign_out":false,"schedule_count":1}"#)
        XCTAssertEqual(busy.stops?.bold, "Its 2 running agents stop at once:")
        XCTAssertEqual(busy.stops?.names, "Fix login and Write docs.")
        XCTAssertEqual(busy.lines.first, "Website, 3 tasks, 1 schedule and 1 reviewing agent use this account and cannot start until you choose another.")
        XCTAssertEqual(busy.lines.last, "Its login and settings are deleted. The provider can still list the login.")
        XCTAssertTrue(busy.needsChoice)
        let idle = try use(#"{"running_agents":[],"managers":[],"open_ticket_count":0,"reviewing_agent_count":0,"new_default_choices":[]}"#)
        XCTAssertNil(idle.stops)
        XCTAssertEqual(idle.lines.count, 2)
        XCTAssertFalse(idle.needsChoice)
    }

    /// Risk: the page says that an open conversation changes its account.
    func testTheLineAboveTheMessageBoxNamesTheNextAccount() throws {
        let two = try accounts([("claude", "Personal"), ("acc_w", "Work")], removed: studio)
        func note(_ owner: ConversationOwner = .chief, open: Bool = true, program: String = "claude", present: String?, saved: String?) -> SavedAccountNote? {
            SavedAccountNote(accounts: two, owner: owner, program: program, hasConversation: open, present: present,
                             saved: .init(employeeBackend: "claude", employeeLaunchModel: "opus", employeeLaunchReasoningEffort: nil, employeeAccountId: saved), chosen: false)
        }
        XCTAssertEqual(note(present: "claude", saved: "acc_w")?.text, "This conversation stays on Personal. The next one uses Work.")
        XCTAssertEqual(note(present: "claude", saved: "acc_w")?.hasNext, true)
        XCTAssertNil(note(present: "claude", saved: "claude"))
        XCTAssertNil(note(present: "claude", saved: nil))
        XCTAssertNil(note(.ticket("t"), present: "claude", saved: "acc_w"))
        XCTAssertNil(note(program: "codex", present: "codex", saved: "acc_w"), "The saved choice is for another program")
        // Undo follows the default again, and keeps any other account.
        XCTAssertEqual(["claude", "acc_w", "acc_s"].map(two.accountToRestore), [nil, "acc_w", nil])
        XCTAssertEqual(note(present: "acc_s", saved: "acc_s")?.text, "The account \"Studio\" was removed. Choose another one in the model menu.")
        XCTAssertEqual(note(present: "acc_s", saved: "acc_w")?.text, "The next one uses Work.")
        XCTAssertEqual(note(open: false, present: nil, saved: "acc_s")?.hasNext, false)
    }

    /// Risk: a failed command hides its log, or a reason in a form the app does not know.
    func testCommandErrorShowsTheLogAndLinksItsFile() {
        let path = "/files/tickets/t_1/artifacts/command-runs/2/"
        let logged = CommandErrorPresentation(reason: "the command exited with status 3. Its log ends:\nsum.test.js: expected 3, got 4\n3 checks fail\nLog: \(path)log.txt")
        XCTAssertEqual(logged.line, "The command failed.")
        XCTAssertEqual(logged.explanation, "The command exited with status 3.")
        XCTAssertEqual(logged.ends, "sum.test.js: expected 3, got 4\n3 checks fail")
        XCTAssertEqual(logged.file, .init(label: "Log", href: path + "log.txt"))
        let bare = CommandErrorPresentation(reason: "the command ran past its time limit. Run record: \(path)run.json")
        XCTAssertEqual(bare.explanation, "The command ran past its time limit.")
        XCTAssertNil(bare.ends)
        XCTAssertEqual(bare.file, .init(label: "Run record", href: path + "run.json"))
        let other = CommandErrorPresentation(reason: "the machine went away. It said:\nno space left")
        XCTAssertEqual(other.explanation, "The machine went away. It said:\nno space left.")
        XCTAssertNil(other.file)
    }

    /// The server names phases, not steps. A wrong step would tell the User to fix the wrong thing.
    func testMoveMarksTheStepThatFailedAndTheStepThatWaitsAtTheDestination() throws {
        func progress(_ item: String, finished: String) throws -> WorkMoveProgress {
            let body = Data(#"{"operations":[{"operation_id":"old","machine_id":"m1","everything":false,"started_at_ms":1,"finished_at_ms":2,"items":[{"conversation_id":null,"owner":{"kind":"chief"},"title":"","phase":"complete","phases":[],"result":{"moved":true,"error":null}}]},{"operation_id":"new","machine_id":"m2","everything":false,"started_at_ms":1000,"finished_at_ms":\#(finished),"items":[{"owner":{"kind":"chief"},"title":"",\#(item)}]}]}"#.utf8)
            let moves = try APIClient.decoder().decode(WorkMoveOperations.self, from: body).operations
            let progress = try XCTUnwrap(WorkMoveProgress(moves, owner: WorkMoveOwner(Principal(kind: "chief", id: "chief"))))
            XCTAssertEqual(progress.operation.operationId, "new")
            return progress
        }
        let failed = try progress(#""conversation_id":"c1","phase":"failed","phases":[{"phase":"queued","started_at_ms":1000,"finished_at_ms":1200},{"phase":"stopping","started_at_ms":1200,"finished_at_ms":2200},{"phase":"verifying","started_at_ms":2200,"finished_at_ms":6000},{"phase":"failed","started_at_ms":6000,"finished_at_ms":6000}],"result":{"moved":false,"error":"The branch is not pushed."}"#, finished: "6000")
        XCTAssertEqual(failed.steps(now: 9000).map(\.state), [.done, .failed, .skipped, .skipped, .skipped])
        XCTAssertEqual(failed.steps(now: 9000).map(\.ms), [1200, 3800, nil, nil, nil])
        XCTAssertTrue(failed.canRetry)
        XCTAssertFalse(failed.active)

        let waiting = try progress(#""conversation_id":"c1","phase":"queued","phases":[{"phase":"queued","started_at_ms":1000,"finished_at_ms":1200},{"phase":"recovering","started_at_ms":1200,"finished_at_ms":2200},{"phase":"queued","started_at_ms":2200,"finished_at_ms":null}],"result":null"#, finished: "null")
        XCTAssertEqual(waiting.steps(now: 20_000).map(\.state), [.done, .done, .done, .done, .active])
        XCTAssertEqual(waiting.steps(now: 20_000).map(\.slow), [false, false, false, false, true])
        XCTAssertEqual(waiting.steps(now: nil).map(\.ms), [200, nil, nil, 1000, nil], "No running time before the home confirms the move")
        XCTAssertTrue(waiting.active)
    }

    private func worker(_ changes: [String: Any] = [:]) throws -> ManagerTicket {
#if SWIFT_PACKAGE
        let url = try XCTUnwrap(Bundle.module.url(forResource: "manager", withExtension: "json", subdirectory: "Fixtures"))
#else
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "manager", withExtension: "json"))
#endif
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let tickets = try XCTUnwrap(root["tickets"] as? [[String: Any]])
        var row = try XCTUnwrap(tickets.first)
        row.merge(changes) { _, new in new }
        return try APIClient.decoder().decode(ManagerTicket.self, from: JSONSerialization.data(withJSONObject: row))
    }

    func testPageSectionsAndAttentionPriorityMatchWeb() throws {
        XCTAssertEqual(try worker(["machine_id": "mac-exact"]).machineId, "mac-exact", "Manager rows preserve the machine ID for the shared label")
        let named: [(String, WorkerGroup)] = [
            ("awaiting_approval", .approval), ("awaiting_answer", .answer), ("assigned", .yours),
            ("errored", .errored), ("status_awaiting_approval", .agentApproval), ("agent", .agent),
            ("empty", .empty), ("blocked", .blocked), ("backlog", .backlogged), ("done", .done)
        ]
        XCTAssertEqual(WorkerGroup.allCases, named.map { $0.1 })
        for (group, expected) in named {
            XCTAssertEqual(WorkerGroup.classify(try worker(["group": group, "awaiting_approval": true])), expected, group)
        }
    }

    // Risk: the iPhone says Agent owned while the sidebar says Awaiting an agent's approval.
    func testAgentProposalDuringATurnReadsAsAwaitingTheAgent() throws {
        let parked = try worker(["group": "status_awaiting_approval", "ticket_status": "awaiting_approval", "agent_state": "working",
                                 "awaiting_agent_approval": true])
        XCTAssertEqual(WorkerGroup.classify(parked), .agentApproval)
    }

    func testRowMarkResolvesCompetingSignalsWithoutChangingTheGroup() throws {
        var row = try worker(["group": "assigned", "locale": "vps", "awaiting_approval": true,
                              "conversation_signal": ["working": true, "message_for_owner": true]])
        func mark() -> TicketRowMark? { TicketRowMark.visible(for: row, health: nil) }
        XCTAssertEqual(mark(), .message)
        row.conversationSignal = ConversationSignal(activity: .working, messageForOwner: false)
        XCTAssertEqual(mark(), .review)
        XCTAssertEqual(TicketRowMark.visible(for: row, health: nil, decided: true), .paired, "A decision saved here asks for nothing")
        row.awaitingApproval = false
        XCTAssertEqual(mark(), .paired)
        row.group = "status_awaiting_approval"
        row.awaitingAgentApproval = true
        XCTAssertEqual(mark(), .working)
        row.locale = "external"
        XCTAssertNil(mark())
        row.conversationSignal = nil
        XCTAssertEqual(mark(), .agentReview)
        row.awaitingAgentApproval = false
        row.agentState = "setting_up"
        XCTAssertNil(mark())
        row.locale = "vps"
        XCTAssertEqual(mark(), .settingUp)
        row.agentState = "running_command"
        XCTAssertEqual(mark(), .runningCommand)
        XCTAssertEqual(mark()?.spokenLabel, "Running command")
        row.agentState = "a_state_from_a_newer_home"
        XCTAssertNil(mark())
        row.agentState = "running_command"
        row.group = "done"
        XCTAssertNil(mark())

        row.group = "awaiting_answer"
        XCTAssertEqual(mark(), .answer)
        XCTAssertEqual(mark()?.spokenLabel, UserAttentionLabel.answer)
        let permissionDisplay = ViewTicketValue.StageDisplay(label: "Needs User permission", mark: "current-waiting")
        XCTAssertEqual(TicketRowMark.visible(for: row, health: nil, stageDisplay: permissionDisplay), .permission)
        XCTAssertEqual(TicketRowMark.visible(for: row, health: nil, stageDisplay: permissionDisplay)?.spokenLabel, UserAttentionLabel.permission)
        XCTAssertEqual(WorkerGroup.agent.title, "With staff")
    }

    func testWaitingWordsShowNewestOpenAskOrGeneralInputLabel() {
        let rest = ConversationStatus.Rest(latestHappened: nil, latestOwnerMessageSequence: nil, latestTool: nil,
                                           permissionTitleExcerpt: nil, planProgress: .init(currentTextExcerpt: nil))
        let olderQuestion = ConversationStatus.RequestIdentity(kind: "user_input", requestId: "q1", rowKey: "r1", sourceSequence: 10)
        let newerPermission = ConversationStatus.RequestIdentity(kind: "permission", requestId: "p1", rowKey: "r2", sourceSequence: 12)
        let newerQuestion = ConversationStatus.RequestIdentity(kind: "user_input", requestId: "q2", rowKey: "r3", sourceSequence: 15)

        let permissionNewest = ConversationStatus(authority: "current", turnRunning: true, liveOutput: nil, rest: rest,
                                                  pendingPermission: newerPermission, pendingUserInput: olderQuestion, activity: .waitingForYou)
        XCTAssertEqual(permissionNewest.waitingWords, UserAttentionLabel.permission)

        let questionNewest = ConversationStatus(authority: "current", turnRunning: true, liveOutput: nil, rest: rest,
                                                pendingPermission: newerPermission, pendingUserInput: newerQuestion, activity: .waitingForYou)
        XCTAssertEqual(questionNewest.waitingWords, UserAttentionLabel.answer)

        let neither = ConversationStatus(authority: "current", turnRunning: true, liveOutput: nil, rest: rest, activity: .waitingForYou)
        XCTAssertEqual(neither.waitingWords, UserAttentionLabel.input)
    }

    func testWorkerOrderUsesActivityBeforeTitleAndPreservesSignal() throws {
        let older = try worker(["id": "older", "title": "A", "activity_at": 1])
        let newer = try worker(["id": "newer", "title": "Z", "activity_at": 2, "conversation_signal": ["working": true, "message_for_owner": true]])
        XCTAssertEqual(WorkerGroup.ordered([older, newer]).map(\.id), ["newer", "older"])
        XCTAssertTrue(try XCTUnwrap(newer.conversationSignal).messageForOwner)
        XCTAssertEqual(newer.conversationSignal?.activity, .working)
        let waiting = try worker(["conversation_signal": ["working": true, "message_for_owner": false], "conversation_activity": "waiting_for_you"])
        XCTAssertEqual(waiting.conversationSignal?.activity, .waitingForYou)
        XCTAssertEqual(waiting.conversationSignal?.working, true)
    }

    func testRecapWaitEndsAfterTenMinutesAndRequiresARequest() throws {
        let content = try APIClient.decoder().decode(ManagerDocumentContent.self,
            from: Data(#"{"recap":"","recap_requested_at":100}"#.utf8))
        let now = Date(timeIntervalSince1970: 699)
        XCTAssertEqual(RecapWait.label(requestedAt: content.recapRequestedAt, now: now), "Writing a new recap")
        XCTAssertNil(RecapWait.label(requestedAt: content.recapRequestedAt, now: now.addingTimeInterval(1)))
        XCTAssertNil(RecapWait.label(requestedAt: nil, now: now))
    }

    func testRecapRequestContractAndNonDeliveryAreNotSuccess() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CurrentHomeStub.self, WorkerScreenMockProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let api = APIClient(baseURL: URL(string: "https://panels.invalid")!, session: session)
        let accepted = try await api.requestRecap(target: Principal(kind: "chief", id: "chief"))
        XCTAssertTrue(accepted.accepted)
        XCTAssertNil(accepted.recapNote)
        let refused = try await api.requestRecap(target: Principal(kind: "manager", id: "refused"))
        XCTAssertFalse(refused.accepted)
        XCTAssertEqual(refused.recapNote, "Not delivered. The backend did not start")
        let uncertain = try await api.requestRecap(target: Principal(kind: "manager", id: "uncertain"))
        XCTAssertFalse(uncertain.accepted)
        XCTAssertNil(uncertain.recapNote, "An uncertain delivery shows no connection note")
    }

    func testApprovedPageActionsUseExistingWriteContracts() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CurrentHomeStub.self, WorkerScreenMockProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let api = APIClient(baseURL: URL(string: "https://panels.invalid")!, session: session)
        try await api.setManagerSettled("manager", settled: true)
        // The other account of a Manager waits for its next conversation.
        try await api.saveNextConversation(.init(employeeBackend: "claude", employeeLaunchModel: "opus", employeeLaunchReasoningEffort: nil, employeeAccountId: "acc_w"), for: "manager")
        // Undo to the default account sends null, because a missing field keeps the saved one.
        try await api.saveNextConversation(.init(employeeBackend: "claude", employeeLaunchModel: "opus", employeeLaunchReasoningEffort: nil), for: "boss")
        // Risk: a removal names a new default that nobody chose, or closes another notice.
        try await api.removeAccount("acc_w", newDefault: nil)
        try await api.removeAccount("acc_d", newDefault: "claude")
        try await api.closeRemovalNotice("n1")
        let use = try await api.accountUse("acc_w")
        XCTAssertEqual(use.openTicketCount, 0)
    }

}

private final class WorkerScreenMockProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    private func bodyObject() throws -> [String: Any] {
        let body: Data
        if let value = request.httpBody { body = value }
        else if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var collected = Data(); var bytes = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable {
                let count = stream.read(&bytes, maxLength: bytes.count)
                guard count >= 0 else { throw URLError(.cannotDecodeRawData) }
                if count == 0 { break }
                collected.append(contentsOf: bytes.prefix(count))
            }
            body = collected
        } else { throw URLError(.badServerResponse) }
        return try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
    }
    override func startLoading() {
        do {
            guard let url = request.url, url.host == "panels.invalid" else { throw URLError(.badURL) }
            let data: Data
            if url.path == "/api/recap-requests" {
                guard request.httpMethod == "POST", request.value(forHTTPHeaderField: "Content-Type") == "application/json" else { throw URLError(.badServerResponse) }
                let object = try bodyObject()
                let target = try XCTUnwrap(object["target"] as? [String: String])
                guard Set(object.keys) == ["target"], Set(target.keys) == ["kind", "id"] else { throw URLError(.badServerResponse) }
                switch (target["kind"], target["id"]) {
                case ("chief", "chief"): data = Data(#"{"fate":"queued","queue_position":1}"#.utf8)
                case ("manager", "refused"): data = Data(#"{"fate":"refused","refusal_reason":"backend_did_not_start"}"#.utf8)
                case ("manager", "uncertain"): data = Data(#"{"fate":"uncertain"}"#.utf8)
                default: throw URLError(.badServerResponse)
                }
            } else if url.path.hasPrefix("/api/managers/") {
                let object = try XCTUnwrap(try bodyObject() as? [String: AnyHashable])
                let valid: Bool
                switch (url.path, request.httpMethod) {
                case ("/api/managers/manager/settled", "PATCH"): valid = object == ["settled": true]
                case ("/api/managers/manager/launch-defaults", "PUT"):
                    valid = object == ["employee_backend": "claude", "employee_launch_model": "opus", "employee_launch_reasoning_effort": NSNull(), "employee_account_id": "acc_w"]
                case ("/api/managers/boss/launch-defaults", "PUT"):
                    valid = object == ["employee_backend": "claude", "employee_launch_model": "opus", "employee_launch_reasoning_effort": NSNull(), "employee_account_id": NSNull()]
                default: valid = false
                }
                guard valid, request.value(forHTTPHeaderField: "Content-Type") == "application/json" else { throw URLError(.badServerResponse) }
                data = Data("{}".utf8)
            } else if url.path == "/api/agent-accounts/acc_w/use" {
                data = Data(#"{"running_agents":[],"managers":[],"open_ticket_count":0,"reviewing_agent_count":0,"new_default_choices":[]}"#.utf8)
            } else if url.path.hasPrefix("/api/agent-accounts/") {
                let object = try XCTUnwrap(try bodyObject() as? [String: String])
                let expected = ["/api/agent-accounts/acc_w/remove": [:], "/api/agent-accounts/acc_d/remove": ["new_default": "claude"],
                                "/api/agent-accounts/removal-notices/n1/close": [:]] as [String: [String: String]]
                guard request.httpMethod == "POST", object == expected[url.path] else { throw URLError(.badServerResponse) }
                data = Data("{}".utf8)
            } else { throw URLError(.badURL) }
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
}
