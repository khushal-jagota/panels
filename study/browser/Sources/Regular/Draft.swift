@_spi(Renderer) import SwiftUI
import Foundation
import UIKit
import UniformTypeIdentifiers

extension NSItemProvider {
    var registeredContentTypes: [UTType] { [.image] }
    func loadDataRepresentation(for type: UTType, _ result: @escaping (Data?,Error?) -> Void) -> Task<Void,Never> {
        Task { do { result(try await loadData(),nil) } catch { result(nil,error) } }
    }
}
extension UIImage { func byPreparingThumbnail(ofSize: CGSize) async -> UIImage? { nil } }
extension View {
    func pasteDestination<T>(for type:T.Type, action: ([T])->Void, validator: ([T])->[T]) -> Self { self }
}
