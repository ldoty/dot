import Foundation

// Where a navigation goes. The app is a window onto dot-y.co: the family's sites (and the sign-in
// at auth.dot-y.co) stay in it, so they share one sign-in; a link someone taps to anywhere else
// opens in Safari, so the app never turns into a general browser holding family tokens beside it.
enum LinkPolicy {
    enum Decision: Equatable { case inApp, external }

    static let home = URL(string: "https://dot-y.co/")!

    static func isFamily(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "https", let host = url.host?.lowercased() else { return false }
        return host == "dot-y.co" || host.hasSuffix(".dot-y.co")
    }

    // userTap: the person tapped a link (not a page's own redirect, like the Archive sending a
    // download to its S3 link). mainFrame: false for embedded frames (maps and the like).
    static func decide(_ url: URL, userTap: Bool, mainFrame: Bool) -> Decision {
        switch url.scheme?.lowercased() {
        case "https"?, "http"?:
            if isFamily(url) || !mainFrame || !userTap { return .inApp }
            return .external
        case "about"?, "blob"?, "data"?:
            return .inApp
        default:
            // tel:, sms:, mailto:, maps: … belong to the phone's own apps.
            return .external
        }
    }
}
