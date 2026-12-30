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
struct UnsentAttempt { enum Status {case failed}; var state:Status }
extension Haptics {
    static func prepare(_ value:Self) {}
    static func playError(shown:String?,now:String?) {}
}
extension APIClient {
}

@MainActor extension ResourceOwner {
    func handle(_ key:ResourceRegistration<ReviewQueueResponse>)->ResourceHandle<ReviewQueueResponse> {
        let wire=#"{"available":true,"counts":{"new_entries":1,"skipped_entries":0,"new_cards":1,"skipped_cards":0},"entries":[{"kind":"message","owner_kind":"chief","owner_id":"chief","recap":"","cards":[{"kind":"message","waiting_since":1,"conversation_id":"demo","skipped":false,"identity":"lake","skip_mark":{"messages":{"demo":1}},"sequence":1}]}]}"#
        return .init(value:try? ReviewQueueResponse.decode(Data(wire.utf8)),resourceKey:key.key)
    }
    func handle(_ key:ResourceRegistration<DriverCatalog>)->ResourceHandle<DriverCatalog> {
        let list=DriverCatalog(drivers:["Birch","Cedar"].map {
            DriverPresentation(workerOnly:false,driverKind:$0,label:$0,accentColor:"#4761a0")
        },defaultBackendInstanceId:"Birch")
        return .init(value:list,resourceKey:key.key)
    }
    func handle(_ key:ResourceRegistration<RegularStaffUpdateStatus>)->ResourceHandle<RegularStaffUpdateStatus> {
        .init(value:.init(state:"up_to_date",allowedActions:[],available:nil,attempt:nil,appSha:"",deadlineAt:nil,writesAdmitted:true,writePauseReason:nil,interruption:nil,machines:[],card:nil),resourceKey:key.key)
    }
    func handle(_ key:ResourceRegistration<ChiefDetail>)->ResourceHandle<ChiefDetail> {
        let data=StaffData.shared
        return .init(value:.init(employeeId:"chief",label:"The Boss",recap:"",skill:data.skills[0],launchDefaults:data.models[.boss] ?? .sample("Birch")),resourceKey:key.key)
    }
    func handle(_ key:ResourceRegistration<TicketBackendCatalog>)->ResourceHandle<TicketBackendCatalog> {
        .init(value:.init(),resourceKey:key.key)
    }
}
