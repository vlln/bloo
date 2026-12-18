import AppKit
import WebKit

// Exercise the same WebGL implementation as the transparent Tauri window.
final class ResultHandler: NSObject, WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        print(message.body)
        exit(0)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
config.userContentController.add(ResultHandler(), name: "petTest")
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 168, height: 224), configuration: config)
view.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
app.run()
