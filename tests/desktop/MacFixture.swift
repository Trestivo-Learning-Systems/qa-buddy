// A disposable target for the portable runner. No documents, networking or persistent state.
import Cocoa

final class Demo: NSObject, NSApplicationDelegate {
  let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 364, height: 156),
                        styleMask: [.titled, .closable], backing: .buffered, defer: false)
  let status = NSTextField(labelWithString: "Ready for verification")

  func applicationDidFinishLaunching(_ notification: Notification) {
    window.title = "QA Buddy test fixture"
    status.frame = NSRect(x: 28, y: 88, width: 304, height: 32)
    window.contentView?.addSubview(status)
    let button = NSButton(title: "Verify fixture", target: self, action: #selector(verify))
    button.frame = NSRect(x: 20, y: 30, width: 144, height: 38)
    window.contentView?.addSubview(button)
    window.center()
    window.makeKeyAndOrderFront(nil)
    // The fixture exits even if the test runner is interrupted.
    DispatchQueue.main.asyncAfter(deadline: .now() + 30) { NSApp.terminate(nil) }
  }
  @objc func verify() { status.stringValue = "Fixture verified" }
}

let app = NSApplication.shared
let delegate = Demo()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
