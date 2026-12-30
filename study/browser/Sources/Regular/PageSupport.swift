import SwiftUI
import Foundation

// Network messages never enter the offline frame. It has only the local answer port.
enum PageAnswers {
    struct Press: Equatable { let name: String, value: String, words: String }
    struct Message: Equatable { init?(_ data: Any) { return nil } }
}
func escapedHTML(_ text: String) -> String {
    text.replacingOccurrences(of:"&",with:"&amp;").replacingOccurrences(of:"<",with:"&lt;")
        .replacingOccurrences(of:">",with:"&gt;").replacingOccurrences(of:"\"",with:"&quot;")
        .replacingOccurrences(of:"'",with:"&#39;")
}
struct FiledHTML {
    let text = """
    <h3>Lake color</h3>
    <form data-answers><button name="Lake color" value="Blue">Blue</button> <button name="Lake color" value="Green">Green</button></form>
    <details><summary>Show color notes</summary><p>Blue repeats the color of the sky. Green brings out the pine trees on the far bank.</p><p>Check the draft before sending it.</p></details>
    """
}
enum AgentsAskFirst: Hashable {}
extension PageAccess {
    func heard(_ key:String)->AgentsAskFirst?{nil}
}
enum CardDesignSource {struct StandardLook: Error {}}
extension RegularStaffTheme.Web { static let inputHeight:CGFloat = 44 }
extension AnswersScope: Equatable {
    static func ==(a: Self, b: Self) -> Bool { a.server == b.server && a.ticketID == b.ticketID }
}
extension PageReply: View {
    var body: some View { Unsupported("Reply below the card in the conversation") }
}
