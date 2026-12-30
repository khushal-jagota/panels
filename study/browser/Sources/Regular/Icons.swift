import SwiftUI
import Foundation

extension UIImage {
    func preparingForDisplay()->Self? {self}
    var cgImage:CGImage? {.init(name:name)}
    init(cgImage:CGImage){self.init(local:cgImage.name)}
}
