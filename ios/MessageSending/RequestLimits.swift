import Foundation

enum RequestLimits {
    static let linkMetadata: TimeInterval = 4
    static let homeCheck: TimeInterval = 8
    static let short: TimeInterval = 10
    static let standard: TimeInterval = 25
    static let sendOrPreview: TimeInterval = 30
    /// The upload timeout counts only the time in which nothing moves.
    static let upload: TimeInterval = 60
    static let ticketMaintenance: TimeInterval = 60
    static let backendOperation: TimeInterval = 100
    static let extended: TimeInterval = 120
    static let transfer: TimeInterval = 300
    static let backendUpdate: TimeInterval = 660
}
