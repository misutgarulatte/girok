import AppKit
import SwiftUI
import WebKit

// Native Edit > Select All can arrive as a responder action rather than keydown.
// Keep URL-dialog fields on their normal text selection behavior.
@MainActor
final class NoteWebView: WKWebView {
    override func selectAll(_ sender: Any?) {
        evaluateJavaScript("Boolean(document.activeElement?.closest('.ProseMirror'))") { [weak self] result, _ in
            guard let self else { return }
            if result as? Bool == true {
                self.evaluateJavaScript("window.girokEditor?.execute('selectProgressively')", completionHandler: nil)
            } else {
                self.selectAllNormally(sender)
            }
        }
    }

    private func selectAllNormally(_ sender: Any?) {
        super.selectAll(sender)
    }
}

private final class EditorMessages: NSObject, WKScriptMessageHandler {
    var receive: (([String: Any]) -> Void)?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              message.frameInfo.request.url?.standardizedFileURL == EditorHost.pageURL.standardizedFileURL,
              let body = message.body as? [String: Any] else { return }
        receive?(body)
    }
}

@MainActor
final class EditorHost: NSObject, WKNavigationDelegate, WKUIDelegate {
    nonisolated static let pageURL: URL = {
        guard let page = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "dist") else {
            fatalError("Bundled editor is missing. Run pnpm build --mode macos before building the macOS app.")
        }
        return page
    }()
    let webView = NoteWebView(frame: .zero)
    private let messages = EditorMessages()
    var onReady: (() -> Void)?
    var onFailure: ((Error) -> Void)?
    var onEdit: (([String: Any]) -> Void)? {
        get { messages.receive }
        set { messages.receive = newValue }
    }

    override init() {
        super.init()
        webView.configuration.userContentController.add(messages, name: "editor")
        webView.navigationDelegate = self
        webView.uiDelegate = self
    }

    func load() {
        webView.loadFileURL(Self.pageURL, allowingReadAccessTo: Self.pageURL.deletingLastPathComponent())
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let colors = [
            "--tag-active-bg": cssColor(.activeTagBackground),
            "--math-source-bg": cssColor(.blue.opacity(0.10)),
        ]
        call("""
            for (const [name, color] of Object.entries(colors)) {
                document.documentElement.style.setProperty(name, color)
            }
            return typeof window.girokEditor?.open === 'function'
            """, arguments: ["colors": colors]) { [weak self] result in
            switch result {
            case .success(let value) where value as? Bool == true:
                self?.onReady?()
            case .failure(let error):
                self?.onFailure?(error)
            default:
                self?.onFailure?(CocoaError(.fileReadCorruptFile))
            }
        }
    }

    private func cssColor(_ value: Color) -> String {
        guard let color = NSColor(value).usingColorSpace(.sRGB) else { return "" }
        return "color(srgb \(color.redComponent) \(color.greenComponent) \(color.blueComponent) / \(color.alphaComponent))"
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        onFailure?(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        onFailure?(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        onFailure?(CocoaError(.fileReadUnknown))
    }

    private func openExternal(_ url: URL?) {
        guard let url, let scheme = url.scheme?.lowercased(),
              ["http", "https", "mailto"].contains(scheme) else { return }
        NSWorkspace.shared.open(url)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        openExternal(navigationAction.request.url)
        return nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        if navigationAction.targetFrame?.isMainFrame == true, url?.standardizedFileURL == Self.pageURL.standardizedFileURL {
            decisionHandler(.allow)
            return
        }
        openExternal(url)
        decisionHandler(.cancel)
    }

    func call(_ script: String, arguments: [String: Any] = [:],
              completion: (@MainActor @Sendable (Result<Any, Error>) -> Void)? = nil) {
        webView.callAsyncJavaScript(script, arguments: arguments, in: nil, in: .page, completionHandler: completion)
    }

    func execute(_ command: String) {
        call("return window.girokEditor.execute(command)", arguments: ["command": command])
    }
}

struct EditorWebView: NSViewRepresentable {
    let host: EditorHost

    func makeNSView(context: Context) -> WKWebView {
        host.webView
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {
        // SwiftUI updates must not reload the page and discard the editor state.
    }
}
