@_exported import SwiftUI
public typealias CFString = String
public let kCGImagePropertyPixelWidth = "width"
public let kCGImagePropertyPixelHeight = "height"
public let kCGImagePropertyOrientation = "orientation"
public struct CGImageSource {
    public var width, height: Double
    public var orientation: Int
}
public func CGImageSourceCopyPropertiesAtIndex(_ source: CGImageSource, _ index: Int, _ options: [String:String]?) -> Any? {
    guard index == 0 else { return nil }
    return ["width":source.width,"height":source.height,"orientation":source.orientation] as [String:Any]
}
