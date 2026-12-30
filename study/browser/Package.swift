// swift-tools-version: 6.4
import PackageDescription

let web: Target.Dependency = .product(name: "SwiftUIWeb", package: "swiftuiweb")
let settings: [SwiftSetting] = [
    .swiftLanguageMode(.v5),
    .unsafeFlags(["-enable-bare-slash-regex", "-module-alias", "Charts=SwiftUIWebCharts", "-module-alias", "UserNotifications=SwiftUIWebUserNotifications", "-module-alias", "AVKit=SwiftUIWebAVKit", "-module-alias", "SwiftUI=SwiftUIWeb", "-module-alias", "Foundation=WebFoundation", "-module-alias", "UniformTypeIdentifiers=SwiftUIWebUniformTypeIdentifiers"])
]
let package = Package(
    name: "Regular",
    products: [.executable(name: "Regular", targets: ["Regular"])],
    dependencies: [.package(path: "../swiftuiweb")],
    targets: [
        .target(name: "CPreviewDigest"),
        .target(name: "WebKit", dependencies: [web, .product(name: "SwiftUIWebWeb", package: "swiftuiweb")], swiftSettings: settings),
        .target(name: "CoreGraphics", dependencies: [web], swiftSettings: settings),
        .target(name: "ImageIO", dependencies: [web], swiftSettings: settings),
        .target(name: "AuthenticationServices", swiftSettings: settings),
        .target(name: "QuickLook", swiftSettings: settings),
        .target(name: "PDFKit", swiftSettings: settings),
        .target(name: "ActivityKit", dependencies: [web], swiftSettings: settings),
        .target(name: "UIKit", dependencies: [web], swiftSettings: settings),
        .executableTarget(name: "Regular", dependencies: [
            "CPreviewDigest", web, .product(name:"SwiftUIWebUserNotifications", package:"swiftuiweb"), .product(name:"SwiftUIWebCharts", package:"swiftuiweb"), .product(name:"SwiftUIWebAVKit", package:"swiftuiweb"), "UIKit", "QuickLook", "PDFKit", "AuthenticationServices", "ActivityKit", "WebKit", "CoreGraphics", "ImageIO", .product(name: "SwiftUIWebUniformTypeIdentifiers", package: "swiftuiweb"), .product(name: "SwiftUIWebWeb", package: "swiftuiweb"), .product(name: "SwiftUIWebBrowser", package: "swiftuiweb")
        ], swiftSettings: settings)
    ]
)
