import SwiftUI
import UIKit
import WebKit

// One WKWebView for every site. Every dot-y.co site shares its one persistent data store, so
// sign-in works as in Safari: sign in once at dot-y.co and each tool gets its own tokens through
// /handoff. Tokens stay in each site's localStorage, as on the web; the app never reads them.
struct WebView: UIViewRepresentable {
    let start: URL

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.applicationNameForUserAgent = "Mobile/15E148 Dot-y/1" // pages can tell they're in the app

        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = true
        web.isOpaque = false
        web.backgroundColor = UIColor(Color.paper)
        web.scrollView.backgroundColor = UIColor(Color.paper)
        #if DEBUG
        web.isInspectable = true // Safari ▸ Develop ▸ (simulator or phone)
        #endif

        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.pulled(_:)), for: .valueChanged)
        web.scrollView.refreshControl = refresh

        context.coordinator.webView = web
        web.load(URLRequest(url: start))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
        weak var webView: WKWebView?
        private var downloads: [WKDownload: URL] = [:]

        @objc func pulled(_ sender: UIRefreshControl) {
            if let web = webView, web.url == nil || web.url?.scheme == "about" { web.load(URLRequest(url: LinkPolicy.home)) }
            else { webView?.reload() }
            sender.endRefreshing()
        }

        // MARK: Navigation

        func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if action.shouldPerformDownload { return decisionHandler(.download) } // <a download>, CSV exports
            guard let url = action.request.url else { return decisionHandler(.allow) }
            let mainFrame = action.targetFrame?.isMainFrame ?? true
            switch LinkPolicy.decide(url, userTap: action.navigationType == .linkActivated, mainFrame: mainFrame) {
            case .inApp: decisionHandler(.allow)
            case .external: UIApplication.shared.open(url); decisionHandler(.cancel)
            }
        }

        func webView(_ web: WKWebView, decidePolicyFor response: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
            if !response.canShowMIMEType || disposition.lowercased().hasPrefix("attachment") {
                return decisionHandler(.download)
            }
            decisionHandler(.allow)
        }

        // target="_blank" and window.open: family pages open here, anything else in Safari.
        func webView(_ web: WKWebView, createWebViewWith config: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url {
                if LinkPolicy.isFamily(url) { web.load(action.request) } else { UIApplication.shared.open(url) }
            }
            return nil
        }

        func webView(_ web: WKWebView, didFailProvisionalNavigation nav: WKNavigation!, withError error: Error) {
            let e = error as NSError
            // Cancelled (a new navigation started) and "frame load interrupted" (became a download) aren't failures.
            if e.code == NSURLErrorCancelled || (e.domain == "WebKitErrorDomain" && e.code == 102) { return }
            let failed = (e.userInfo[NSURLErrorFailingURLErrorKey] as? URL) ?? LinkPolicy.home
            web.loadHTMLString(Self.offlinePage(retry: failed, message: e.localizedDescription), baseURL: nil)
        }

        func webViewWebContentProcessDidTerminate(_ web: WKWebView) { web.reload() }

        static func offlinePage(retry: URL, message: String) -> String {
            let esc = { (s: String) in s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: "\"", with: "&quot;") }
            return """
            <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
            <body style="font: 17px -apple-system, system-ui; background:#fbf9f3; color:#1e2a24; text-align:center; padding:96px 24px">
            <h1 style="font-size:22px">Can’t reach dot-y.co</h1>
            <p style="color:#5d6a62">\(esc(message))</p>
            <p><a href="\(esc(retry.absoluteString))" style="color:#2f9e5b; font-weight:600">Try again</a></p>
            </body>
            """
        }

        // MARK: Page dialogs (WKWebView shows none unless the app does)

        func webView(_ web: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
            let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
            present(a, or: completionHandler)
        }

        func webView(_ web: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
            a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
            present(a, or: { completionHandler(false) })
        }

        func webView(_ web: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
            let a = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            a.addTextField { $0.text = defaultText }
            a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
            a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(a.textFields?.first?.text) })
            present(a, or: { completionHandler(nil) })
        }

        // Camera for the family's own pages only.
        func webView(_ web: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                     decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            let url = URL(string: "\(origin.protocol)://\(origin.host)")
            decisionHandler(url.map(LinkPolicy.isFamily) == true ? .prompt : .deny)
        }

        // MARK: Downloads: save, then offer the share sheet (Files, AirDrop, Mail…)

        func webView(_ web: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
        func webView(_ web: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                      completionHandler: @escaping (URL?) -> Void) {
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("Downloads/\(UUID().uuidString)", isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let dest = dir.appendingPathComponent(suggestedFilename.isEmpty ? "download" : suggestedFilename)
                downloads[download] = dest
                completionHandler(dest)
            } catch { completionHandler(nil) }
        }

        func downloadDidFinish(_ download: WKDownload) {
            guard let file = downloads.removeValue(forKey: download) else { return }
            let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            share.popoverPresentationController?.sourceView = webView // iPad
            present(share, or: {})
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            downloads.removeValue(forKey: download)
            let a = UIAlertController(title: "Download failed", message: error.localizedDescription, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "OK", style: .default))
            present(a, or: {})
        }

        // MARK: -

        private func present(_ vc: UIViewController, or fallback: () -> Void) {
            guard var top = webView?.window?.rootViewController else { return fallback() }
            while let next = top.presentedViewController { top = next }
            top.present(vc, animated: true)
        }
    }
}
