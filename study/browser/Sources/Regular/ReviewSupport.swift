import SwiftUI
import Foundation

extension EnvironmentValues {
    @Entry var reviewSession: ReviewSession? = nil
    @Entry var pageFrame: PageFrame? = nil
}
extension Environment where Value == ReviewSession? {
    init(_ type: ReviewSession.Type) { self.init(_embedded: { $0.reviewSession }) }
}
extension Environment where Value == PageFrame? {
    init(_ type: PageFrame.Type) { self.init(_embedded: { $0.pageFrame }) }
}
struct ScreenTextEntryScope<Content:View>:View {
    @ViewBuilder let content:(ScreenTextEntryContext)->Content
    @State private var active:UUID?
    var body: some View {
        let entry=ScreenTextEntryContext(focus:$active)
        content(entry).environment(\.screenTextEntry,entry)
    }
}
extension View {
}
extension ConversationKeyboard { var up:Bool{false} }
extension ScreenTextEntryContext {func endEditingBeforeNavigation(_ act:()->Void){endEditing();act()}}

// These branches have no fixture. Keep each gap visible when reached.
func ConversationMediaViewer(name:String,opening:FileOpening,page:URL?,load:(@escaping DownloadArrival.Report) async throws->ConversationMediaFile)->some View { Unsupported(name) }
typealias ExitHandler = ((()->Void)?)->Void
func ProposalCardView(card:ProposalCard,home:URL,files:CardFiles,bleed:CGFloat)->some View { Unsupported("Proposal content") }
