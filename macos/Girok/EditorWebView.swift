import SwiftUI
import WebKit

#if os(macOS)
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
#else
@MainActor
final class NoteWebView: WKWebView {
    var onWindow: (() -> Void)?

    // The formatting bar takes the place of the form buttons above the keyboard, and its panels that of the keyboard.
    var bar: UIView? { didSet { if bar !== oldValue { reloadKeyboard() } } }
    var panel: UIView? { didSet { if panel !== oldValue { reloadKeyboard() } } }
    override var inputAccessoryView: UIView? { bar }
    override var inputView: UIView? { panel ?? super.inputView }

    private func reloadKeyboard() { responder(in: self)?.reloadInputViews() }

    private func responder(in view: UIView) -> UIView? {
        view.isFirstResponder ? view : view.subviews.lazy.compactMap { self.responder(in: $0) }.first
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { onWindow?() }
    }
}
#endif

private final class EditorMessages: NSObject, WKScriptMessageHandler {
    var receive: (([String: Any]) -> Void)?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              EditorHost.isPage(message.frameInfo.request.url),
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
    // On an iPhone, the bundle's address may or may not start with /private.
    nonisolated static func isPage(_ url: URL?) -> Bool {
        url?.isFileURL == true && url?.resolvingSymlinksInPath().path == pageURL.resolvingSymlinksInPath().path
    }
    let webView = NoteWebView(frame: .zero)
    private let messages = EditorMessages()
    var onReady: (() -> Void)?
    var onFailure: ((Error) -> Void)?
    var onRestart: (() -> Void)?
    var onEdit: (([String: Any]) -> Void)?

    override init() {
        super.init()
        messages.receive = { [weak self] message in
            #if os(iOS)
            if self?.format.receive(message) == true { return }
            #endif
            self?.onEdit?(message)
        }
        webView.configuration.userContentController.add(messages, name: "editor")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        #if os(iOS)
        format.attach(to: self)
        for name in [UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardDidChangeFrameNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(keyboardMoved), name: name, object: nil)
        }
        // The page scrolls the note itself.
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.onWindow = { [weak self] in
            guard let self, wantsFocus else { return }
            focus()
        }
        #endif
    }

    #if os(iOS)
    let format = FormatModel()
    var wantsFocus = false
    private var lastRestart = Date.distantPast
    private var keyboardFrame = CGRect.null
    private var covered: CGFloat = 0

    // A new note is opened before its screen appears, and only a view on screen can raise the keyboard.
    func focus() {
        wantsFocus = webView.window == nil
        guard !wantsFocus else { return }
        webView.becomeFirstResponder()
        call("window.girokEditor.focus()")
    }

    @objc private func keyboardMoved(_ notification: Notification) {
        guard let end = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        keyboardFrame = end
        reportCovered()
        // By then a keyboard on its way out has taken the bar with it.
        DispatchQueue.main.async { self.reportCovered() }
    }

    // With a hardware keyboard, UIKit can announce that the keyboard has gone while the bar is still there.
    func reportCovered() {
        guard let window = webView.window else { return }
        let screen = window.screen.coordinateSpace
        let bar = webView.bar.flatMap { $0.window == nil ? nil : $0.convert($0.bounds, to: screen) }
        let page = webView.convert(webView.bounds, to: screen)
        // An iPad's floating keyboard leaves the bottom of the page visible.
        let keyboard = keyboardFrame.maxY >= page.maxY - 1 ? keyboardFrame.minY : page.maxY
        let height = max(0, page.maxY - min(bar?.minY ?? page.maxY, keyboard))
        guard height != covered else { return }
        covered = height
        call("window.girokEditor?.covered(height)", arguments: ["height": height])
    }

    func dismissKeyboard() {
        wantsFocus = false
        // Hiding the keyboard alone would leave the page thinking it's being edited.
        call("window.girokEditor?.finish()")
        webView.endEditing(true)
        format.panel = nil
    }
    #endif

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
                #if os(iOS)
                self?.covered = 0
                self?.reportCovered()
                #endif
                self?.onReady?()
            case .failure(let error):
                self?.onFailure?(error)
            default:
                self?.onFailure?(CocoaError(.fileReadCorruptFile))
            }
        }
    }

    private func cssColor(_ value: Color) -> String {
        #if os(macOS)
        guard let color = NSColor(value).usingColorSpace(.sRGB) else { return "" }
        return "color(srgb \(color.redComponent) \(color.greenComponent) \(color.blueComponent) / \(color.alphaComponent))"
        #else
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
        UIColor(value).getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        return "color(srgb \(red) \(green) \(blue) / \(alpha))"
        #endif
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        onFailure?(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        onFailure?(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        #if os(iOS)
        // iOS routinely ends this process to reclaim memory while the app is in the background.
        if lastRestart.timeIntervalSinceNow < -10 {
            lastRestart = .now
            onRestart?()
            return
        }
        #endif
        onFailure?(CocoaError(.fileReadUnknown))
    }

    private func openExternal(_ url: URL?) {
        guard let url, let scheme = url.scheme?.lowercased(),
              ["http", "https", "mailto"].contains(scheme) else { return }
        #if os(macOS)
        NSWorkspace.shared.open(url)
        #else
        UIApplication.shared.open(url)
        #endif
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        openExternal(navigationAction.request.url)
        return nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        if navigationAction.targetFrame?.isMainFrame == true, Self.isPage(url) {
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

#if os(macOS)
struct EditorWebView: NSViewRepresentable {
    let host: EditorHost

    func makeNSView(context: Context) -> WKWebView {
        host.webView
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {
        // SwiftUI updates must not reload the page and discard the editor state.
    }
}
#else
struct EditorWebView: UIViewRepresentable {
    let host: EditorHost

    func makeUIView(context: Context) -> WKWebView { host.webView }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
#endif
