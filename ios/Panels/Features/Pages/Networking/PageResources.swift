import Foundation

enum PageResources {
    static let headlines = ResourceRegistration<HeadlinesResponse>(key: "/api/headlines", nextRefreshAt: { $0.nextRefreshAt })
    static func holder(_ holder: PageHolder) -> ResourceRegistration<HolderPage> {
        .init(key: holder.pagePath, versioned: holder.kind == .chief, signalRefreshInterval: ResourceLimits.fallbackSeconds)
    }
    static func holderReadings(_ holder: PageHolder, part: Int) -> ResourceRegistration<PageReadings> {
        .init(key: holder.pagePath + "/readings?part=\(part)&chart_ranges=%7B%7D", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds, nextRefreshAt: { $0.nextRefreshAt })
    }
}
