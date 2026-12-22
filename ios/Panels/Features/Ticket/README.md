# Ticket page

The Ticket page reads its full detail and saved workflow. Older records use the
worker-type manifest. The workflow supplies stage names, completion states,
and the next stage. The parent name precedes the read-only title.
The recap shows three lines, with Show more and Show less. The action menu includes
recap, backlog/resume, Move machine, Starting branch, Recheck Worker cleanup, Copy link
and Delete ticket. Completed Tickets keep all except the first three. A long press on a
Ticket row has the same actions, without the recap. The sheet stays open to show the cleanup result. An empty starting branch selects the Project default.

Move machine shows the same five steps as the web. The server runs the move and keeps its
record, so the User can close the sheet. The page shows one line while a move runs or needs
attention. A running move also shows after a relaunch and on other devices.

Each Ticket under "Blocked by" has a × that removes it at once, as on the web. A refused removal shows
its reason under the list.

The deletion alert uses a fresh server preview. It names the Ticket and any
Tickets that lose a block. It warns about permanent loss of artifacts and
unpushed work. A new Worker or a changed preview requires fresh consent.
Only **Stop and delete** permits a stop. Deletion never enters the Outbox.
After a lost reply, the phone checks the result without another delete request.
A confirmed deletion closes the sheet and returns to the previous screen.

Each result has one row in the saved workflow. The current row opens first.
A press lights the stage gray. The separate Reviewer key turns cobalt until its sheet closes.
A reviewer change, proposal revision or Send back keeps the same row.
Approval closes the old stage and opens the new one. Done leaves all results available.

The status mark stays on the left. A completed row shows its approval label when open.
Each row opens its Markdown on demand. Edit on a completed result submits the new text and the exact old text.
A conflict keeps the draft. If the draft differs from the original, a swipe cannot close the sheet.
Cancel asks before it discards the edit. A successful change clears the old approval.
Each unfinished row shows its Reviewer on the right, even when closed.
A choice changes only that stage. A pending proposal requires a Reviewer.
A waiting review opens the move sheet with a note. [Review](../../../Review.md) opens the same sheet from the same header.
None leaves Paired work and requests for User permission unchanged.

A proposal and its note appear inside the stage. The [Review card](../../../Review.md) shares the note and decisions.
A reviewer-only handoff preserves the unsent note, words and files, for identical content. It waits while a recording or a decision still holds the note. Each saved operation keeps its original proposal number.
A file from the proposal opens with its note and decisions. Replacement or approval removes those controls.
Other files keep their usual conversation controls.

Approve keeps all later choices. Review at a later stage skips earlier reviews and sets that stage’s Reviewer.
The last proposal takes one tap, and its button says Finish.
Reviewer edits and approvals carry the original plan so that the server can refuse stale changes.
One tap also approves when the current plan has no later Reviewer. A plan that is not current opens the sheet.
Settings require a connection. The protected Outbox preserves decisions and checks their receipts.
A saved decision takes the place of the note and its buttons: the note as a quote, Approved or Sent back, and Undo until its first submit starts.
If the decision comes back while a proposal waits, the note box returns with the note, its files and the reason. See [Offline](../../../Offline.md).

## Focused checks

Ticket and Review decision tests use the existing fixtures and URLProtocol stubs.
They cover stage order, reviewer transfers, stale operations, file-only decisions and edit conflicts.
The one-off Simulator review checks layout and touch behavior.
