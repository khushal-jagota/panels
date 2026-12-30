import UIKit
import SwiftUI
import Foundation

func AfterSidebarClose<C:View>(room:CGFloat,@ViewBuilder _ content:()->C)->C {content()}
enum UIResponder {case keyboardWillShowNotification,keyboardWillHideNotification}
extension NotificationCenter {func publisher(for event:UIResponder)->UIResponder{event}}
extension View {func onReceive(_ event:UIResponder,perform:(UIResponder)->Void)->Self{self}}
enum SampleChat {
    static let lines=[
        "Make a poster for the lake.",
        "I have two ideas. One shows a boat at dawn. The other shows the shore in the evening.",
        "Make it a morning scene.",
        "The sun will be just above the trees. A small boat will make the lake look wide.",
        "Leave out the birds.",
        "I kept the sky clear. Do you want the boat in red or white?",
        "White, with a red stripe.",
        "I tried both views with that stripe. The morning light gives the boat a longer shadow.",
        "Use the boat. Keep the sky pale.",
        "I put the boat on the left and left room for the title on the right.",
        "What size is the print?",
        "The print is 30 × 40 cm. It has a white border.",
        "Add a date under the title.",
        "I used 12 June. The small letters line up with the start of the title.",
        "Try a little more blue in the water.",
        "I kept the reflection light and made the far bank darker.",
        "Can I see the new version?",
        "The new lake poster is ready in Review."
    ]
    static func snapshot(transcript:Bool) throws -> String {
        let items=(transcript ? lines : []).enumerated().map { n,text -> ConversationItem in
            let kind=n%2==0 ? "prompt":"agent_message"
            let piece=ConversationBody.Piece(piece:"text",text:text,fileName:nil)
            let body=ConversationBody(kind:kind,content:[piece],title:nil,detail:nil,state:nil,ending:nil,errorSummary:nil,refusalDetail:nil,reason:nil,questions:nil)
            return ConversationItem(kind:kind,key:"lake-\(n)",senderMessageId:nil,turnKey:nil,sourceSequence:n+1,
                body:.init(kind:"inline",value:body,reference:nil),rowKind:kind)
        }
        let rest=ConversationStatus.Rest(latestHappened:nil,latestOwnerMessageSequence:lines.count-1,latestTool:nil,permissionTitleExcerpt:nil,planProgress:.init(currentTextExcerpt:nil))
        let status=ConversationStatus(authority:"current",turnRunning:false,liveOutput:nil,rest:rest,activity:.idle)
        let model=ConversationSnapshot(page:.init(items:items,older:nil),status:status,coverage:.init(throughSequence:lines.count))
        let encoder=JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        return String(decoding:try encoder.encode(model),as:UTF8.self)
    }
}
extension ArrivingReply {var hasPage:Bool {MessagePageLink.isIn(words)}}
extension ConversationTypography {static var metadataFont:UIFont{.preferredFont(forTextStyle:.footnote)}}

@Observable final class FiledProposalDecisions {}
@MainActor func FiledProposalDecisionHosts(model:ConversationModel,openedRows:ConversationOpenedRows,decisions:FiledProposalDecisions)->some View {
    Group {if model.rows.contains(where: { $0.body?.kind == "proposal_filed" }) {Unsupported("Filed proposal actions")}}
}
func ConversationFiledProposal(filed:FiledProposal)->some View {Unsupported("Filed proposal")}
func ConversationFileTile(piece:ConversationBody.Piece,conversationID:String?)->some View {Unsupported(piece.fileName ?? "File")}
extension EnvironmentValues {
}
