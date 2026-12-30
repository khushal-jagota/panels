import SwiftUI
import Foundation

struct ReviewStudy: View {
    @Environment(AppStore.self) private var store
    @State private var session = ReviewSession()
    @State private var work = ReviewSavedWork()
    @State private var ready = false
    private var receipt:String? {
        let server=LocalStore.server(store.baseURL)
        if let latest=Outbox.shared.entries(server).last {
            if latest.kind == .message, let message=latest.message {
                let text=message.content.compactMap(\.text).joined(separator:" ")
                return "Reply saved locally • "+text
            }
            if latest.kind == .markRead {return "Marked read locally"}
        }
        return session.summary.skippedCount>0 ? "Skipped" : nil
    }
    var body: some View {
        Group {
            if ready {
                ReviewView(savedWork:work,session:session)
                    .environment(\.reviewSession, session)
                    .overlay(alignment:.bottom) {
                        if let receipt { Text(receipt).font(.footnote).padding().background(.regularMaterial) }
                    }
            } else {
                ProgressView().task {
                    work.refresh(LocalStore.server(store.baseURL))
                    session.update(review:store.review,store:store,savedWork:work,connected:false)
                    session.startPass(.new)
                    await session.messageDecisions.load(session.page,savedWork:work,api:store.client)
                    ready=true
                }
            }
        }
    }
}
func sampleReviewRun() throws -> Data {
    let words="The lake poster is ready. Does the sky need more color?"
    let pictures=[["piece":"image","fileName":"Lake poster","storedFileId":"lake","mediaType":"image/svg+xml"]]
    let content=[["piece":"text","text":words]]+pictures
    return try JSONSerialization.data(withJSONObject:["ownerReadThroughSequence":0,"messages":[["sequence":1,"content":content] as [String:Any]]] as [String:Any])
}
private func sampleReviewMessage() -> ReviewItem {
    var item = ReviewItem(reviewItemType:"message",ticketId:"demo",title:"Lake poster",waitingSince:1,
                          conversationId:"demo",ownerKind:"chief")
    item.cardIdentity = "lake"
    item.latestOwnerMessageSequence = 1
    return item
}
struct UnsentAttempt { enum Status {case failed}; var state:Status }
extension AppStore {
    struct LoadError { let note:String }
    var reviewQueueResource:ResourceHandle<ReviewQueueResponse> { .init(value:.init(available:true,installationId:nil,scope:nil,counts:nil,entries:[])) }
    var errors:[String:LoadError] { [:] }
    var view:ViewSnapshot? {nil}
    var viewFreshAt:Date { Date() }
    var runningWorkerCount:Int? { 0 }
    var presentation:NavigationPresentation? { nil }
    var contentCovered:Bool { false }
    var review:ReviewResponse? { .init(items:[sampleReviewMessage()],current:true,entryTotal:1) }
    func currentConversationID(_ owner:ConversationOwner)->String? { "demo" }
    func refresh() async {}
    func pull() async {}
}
enum PageReply { case chat(ConversationModel);case review(ReviewItem,Bool,ReviewMessageDecision,ReviewMessageActions,ReviewMessageActions.Resolution) }
enum ArtifactDock { case ticketProposal(ticketID:String,source:TicketProposal),reviewProposal(itemID:String);case conversation(ConversationOwner), reviewMessage(itemID:String) }
extension Haptics {
    static func prepare(_ value:Self) {}
    static func playError(shown:String?,now:String?) {}
}
extension APIClient {
    var cardFiles:[String] { [] }
    func conversationFileURL(_ id:String, storedFileID:String) throws ->URL { baseURL }
    func downloadConversationFile(_ id:String,storedFileID:String,fileName:String,media:Bool,arriving:()->Void) async throws ->URL { throw APIError(status:404) }
}
