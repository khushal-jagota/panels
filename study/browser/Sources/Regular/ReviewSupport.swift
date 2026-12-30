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

// These branches have no fixture. Keep each gap visible when reached.
typealias ExitHandler = ((()->Void)?)->Void
