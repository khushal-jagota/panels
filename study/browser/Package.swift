// swift-tools-version: 6.4
import PackageDescription

let web: Target.Dependency = .product(name: "SwiftUIWeb", package: "swiftuiweb")
let settings: [SwiftSetting] = [
    .swiftLanguageMode(.v5),
    .unsafeFlags(["-module-alias", "SwiftUI=SwiftUIWeb", "-module-alias", "Foundation=WebFoundation"])
]
let package = Package(
    name: "Regular",
    products: [.executable(name: "Regular", targets: ["Regular"])],
    dependencies: [.package(path: "../swiftuiweb")],
    targets: [
        .target(name: "ActivityKit", dependencies: [web], swiftSettings: settings),
        .target(name: "UIKit", dependencies: [web], swiftSettings: settings),
        .executableTarget(name: "Regular", dependencies: [
            web, "UIKit", "ActivityKit", .product(name: "SwiftUIWebWeb", package: "swiftuiweb"), .product(name: "SwiftUIWebBrowser", package: "swiftuiweb")
        ], swiftSettings: settings)
    ]
)
