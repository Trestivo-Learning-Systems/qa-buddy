import Cocoa
import ApplicationServices

// JCA QA Buddy's macOS runner. It deliberately automates only a process it
// launched. One JSON request is read from stdin and one JSON response is
// written to stdout, making it suitable for a local runner process.

struct Request: Decodable {
  let op: String
  let path: String?
  let name: String?
  let value: String?
  let x: Double?
  let y: Double?
}

var launchedProcess: NSRunningApplication?
var launchedApp: AXUIElement?

func write(_ value: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: value, options: [])
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data([10]))
}

func fail(_ message: String) { write(["ok": false, "error": message]) }

func requireApp() throws -> (pid_t, AXUIElement) {
  guard let process = launchedProcess, let app = launchedApp else {
    throw NSError(domain: "QABuddy", code: 1, userInfo: [NSLocalizedDescriptionKey: "Launch an app before controlling it."])
  }
  guard !process.isTerminated else {
    launchedProcess = nil; launchedApp = nil
    throw NSError(domain: "QABuddy", code: 2, userInfo: [NSLocalizedDescriptionKey: "The app launched by this runner has exited."])
  }
  return (process.processIdentifier, app)
}

func string(_ element: AXUIElement, _ attribute: CFString) -> String? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, attribute, &value) == .success else { return nil }
  return value as? String
}

func axRole(_ element: AXUIElement) -> String? {
  string(element, kAXRoleAttribute as CFString)
}

func role(_ element: AXUIElement) -> String {
  switch axRole(element) {
  case kAXButtonRole: return "button"
  case kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole: return "input"
  default: return "text"
  }
}

func label(_ element: AXUIElement) -> String? {
  // A text field's current value can contain passwords, tokens, or customer
  // data. Only static text contributes its value to a snapshot label.
  for attribute in [kAXTitleAttribute, kAXDescriptionAttribute] {
    if let value = string(element, attribute as CFString), !value.isEmpty { return value }
  }
  if axRole(element) == kAXStaticTextRole,
     let value = string(element, kAXValueAttribute as CFString), !value.isEmpty { return value }
  return nil
}

func children(_ element: AXUIElement) -> [AXUIElement] {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &value) == .success else { return [] }
  return value as? [AXUIElement] ?? []
}

func controls(_ app: AXUIElement) -> [(element: AXUIElement, name: String, role: String)] {
  var queue = [(app, 0)]
  var result: [(AXUIElement, String, String)] = []
  while !queue.isEmpty && result.count < 250 {
    let (element, depth) = queue.removeFirst()
    if depth > 12 { continue }
    let elementRole = role(element)
    if let name = label(element), !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      result.append((element, name, elementRole))
    }
    queue.append(contentsOf: children(element).map { ($0, depth + 1) })
  }
  return result
}

func find(_ app: AXUIElement, name: String) throws -> AXUIElement {
  let items = controls(app)
  let matches = items.filter { $0.name == name }
  guard items.count < 250, matches.count == 1, let match = matches.first else {
    throw NSError(domain: "QABuddy", code: 3, userInfo: [NSLocalizedDescriptionKey: "Incomplete inventory or no unique accessibility element named '\(name)'."])
  }
  return match.element
}

func windowFor(_ pid: pid_t) -> NSDictionary? {
  let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
  return (CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [NSDictionary])?.first {
    ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid &&
    (($0[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 1) == 0
  }
}

func bounds(_ window: NSDictionary) -> CGRect? {
  guard let dictionary = window[kCGWindowBounds as String] as? NSDictionary else { return nil }
  var rect = CGRect.zero
  return CGRectMakeWithDictionaryRepresentation(dictionary, &rect) ? rect : nil
}

func launch(_ path: String) throws {
  let url = URL(fileURLWithPath: path)
  guard url.path.hasPrefix("/"), url.pathExtension == "app", FileManager.default.fileExists(atPath: url.path) else {
    throw NSError(domain: "QABuddy", code: 4, userInfo: [NSLocalizedDescriptionKey: "path must be an existing absolute .app bundle."])
  }
  guard launchedProcess == nil else {
    throw NSError(domain: "QABuddy", code: 12, userInfo: [NSLocalizedDescriptionKey: "Close the current QA Buddy-launched app before launching another."])
  }
  guard !NSWorkspace.shared.runningApplications.contains(where: { $0.bundleURL?.standardizedFileURL == url.standardizedFileURL && !$0.isTerminated }) else {
    throw NSError(domain: "QABuddy", code: 13, userInfo: [NSLocalizedDescriptionKey: "This app is already running. QA Buddy will not attach to or close an existing app."])
  }
  let configuration = NSWorkspace.OpenConfiguration()
  configuration.activates = true
  configuration.createsNewApplicationInstance = true
  let semaphore = DispatchSemaphore(value: 0)
  var opened: NSRunningApplication?
  var openingError: Error?
  NSWorkspace.shared.openApplication(at: url, configuration: configuration) { app, error in
    opened = app; openingError = error; semaphore.signal()
  }
  guard semaphore.wait(timeout: .now() + 15) == .success, let app = opened else {
    throw openingError ?? NSError(domain: "QABuddy", code: 5, userInfo: [NSLocalizedDescriptionKey: "Timed out launching app bundle."])
  }
  let accessibilityApp = AXUIElementCreateApplication(app.processIdentifier)
  var windows: CFTypeRef?
  let deadline = Date().addingTimeInterval(8)
  while Date() < deadline {
    if AXIsProcessTrusted(), AXUIElementCopyAttributeValue(accessibilityApp, kAXWindowsAttribute as CFString, &windows) == .success { break }
    RunLoop.current.run(until: Date().addingTimeInterval(0.1))
  }
  guard AXIsProcessTrusted(), AXUIElementCopyAttributeValue(accessibilityApp, kAXWindowsAttribute as CFString, &windows) == .success else {
    app.terminate()
    throw NSError(domain: "QABuddy", code: 14, userInfo: [NSLocalizedDescriptionKey: "Accessibility is unavailable. Grant this runner Accessibility permission, then launch the app again."])
  }
  launchedProcess = app
  launchedApp = accessibilityApp
}

func screenshot(_ pid: pid_t, _ destination: String) throws {
  guard destination.hasPrefix("/"), destination.lowercased().hasSuffix(".png"),
        let window = windowFor(pid),
        let id = (window[kCGWindowNumber as String] as? NSNumber)?.stringValue else {
    throw NSError(domain: "QABuddy", code: 6, userInfo: [NSLocalizedDescriptionKey: "Could not capture the launched app window. Grant Screen Recording permission if required."])
  }
  // Use macOS's Screen Recording-governed capture utility rather than an
  // obsolete CoreGraphics screen API. The window ID belongs to our launched PID.
  let task = Process()
  task.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  task.arguments = ["-x", "-o", "-l", id, destination]
  try task.run(); task.waitUntilExit()
  guard task.terminationStatus == 0 else {
    throw NSError(domain: "QABuddy", code: 7, userInfo: [NSLocalizedDescriptionKey: "Screen capture was blocked or failed. Grant Screen Recording permission if evidence is required."])
  }
}

func handle(_ request: Request) throws {
  switch request.op {
  case "readiness":
    write(["ok": true, "accessibility": AXIsProcessTrusted(), "screenCapture": CGPreflightScreenCaptureAccess()])
  case "launch":
    try launch(request.path ?? "")
    write(["ok": true, "pid": Int(launchedProcess!.processIdentifier)])
  case "snapshot":
    let (_, app) = try requireApp()
    let items = controls(app)
    write(["ok": true, "truncated": items.count >= 250, "text": items.map(\.name).joined(separator: "\n"), "controls": items.map { ["name": $0.name, "role": $0.role] }])
  case "click":
    let (_, app) = try requireApp()
    let element = try find(app, name: request.name ?? "")
    guard AXUIElementPerformAction(element, kAXPressAction as CFString) == .success else { throw NSError(domain: "QABuddy", code: 8, userInfo: [NSLocalizedDescriptionKey: "Could not press the named element."]) }
    write(["ok": true])
  case "fill":
    let (_, app) = try requireApp()
    let element = try find(app, name: request.name ?? "")
    let value = request.value ?? ""
    guard AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success,
          AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, value as CFString) == .success else {
      throw NSError(domain: "QABuddy", code: 9, userInfo: [NSLocalizedDescriptionKey: "Could not fill the named accessibility field."])
    }
    write(["ok": true])
  case "enter":
    let (pid, app) = try requireApp()
    let element = try find(app, name: request.name ?? "")
    _ = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    let down = CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: true)!
    let up = CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: false)!
    down.postToPid(pid); up.postToPid(pid)
    write(["ok": true])
  case "screenshot":
    let (pid, _) = try requireApp(); try screenshot(pid, request.path ?? ""); write(["ok": true])
  case "point":
    let (pid, _) = try requireApp()
    guard let x = request.x, let y = request.y, let window = windowFor(pid), let rect = bounds(window), x >= 0, y >= 0 else {
      throw NSError(domain: "QABuddy", code: 10, userInfo: [NSLocalizedDescriptionKey: "point must be within the current launched-app screenshot."])
    }
    guard let screenshotPath = request.path,
          let data = try? Data(contentsOf: URL(fileURLWithPath: screenshotPath)),
          let image = NSBitmapImageRep(data: data), x < CGFloat(image.pixelsWide), y < CGFloat(image.pixelsHigh) else {
      throw NSError(domain: "QABuddy", code: 15, userInfo: [NSLocalizedDescriptionKey: "point requires path to the PNG returned by screenshot so Retina coordinates can be scaled safely."])
    }
    // Screenshot coordinates are image pixels; window coordinates are macOS points.
    let point = CGPoint(x: rect.origin.x + x * rect.width / CGFloat(image.pixelsWide), y: rect.origin.y + y * rect.height / CGFloat(image.pixelsHigh))
    CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)!.postToPid(pid)
    CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)!.postToPid(pid)
    write(["ok": true])
  case "events":
    write(["ok": true, "supported": false, "message": "Recording is intentionally unavailable. QA Buddy does not install a global event tap or record user input."])
  case "close":
    let _ = try requireApp()
    launchedProcess!.terminate()
    launchedProcess = nil; launchedApp = nil; write(["ok": true])
  default:
    throw NSError(domain: "QABuddy", code: 11, userInfo: [NSLocalizedDescriptionKey: "Unknown operation. Use launch, snapshot, click, fill, enter, screenshot, point, events, or close."])
  }
}

while let line = readLine() {
  do { try handle(JSONDecoder().decode(Request.self, from: Data(line.utf8))) }
  catch { fail((error as NSError).localizedDescription) }
}

// EOF is the runner boundary. Do not leave an app instance running after the
// harness has gone away, and never touch a process that was not launched here.
if let app = launchedProcess, !app.isTerminated { app.terminate() }
