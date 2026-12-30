import SwiftUI

extension EnvironmentValues {
    @Entry var inReviewCard = false
}
struct ReviewView: View {
    let savedWork: ReviewSavedWork
    let session: ReviewSession
    var body: some View { Unsupported("ReviewView.swift failed to compile") }
}
// A Review swipe region has no effect outside Review.
struct ReviewStrip: ViewModifier {
    var always = false
    func body(content: Content) -> some View { content }
}
