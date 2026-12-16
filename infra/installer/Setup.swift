import AppKit
import CryptoKit

let files = FileManager.default
let expected = "PAYLOAD_SHA256"
let appName = "QA Buddy"

func install(in parent: URL) throws -> URL {
    let target = parent.appendingPathComponent(appName)
    guard !files.fileExists(atPath: target.path) else {
        throw NSError(domain: appName, code: 1, userInfo: [NSLocalizedDescriptionKey:
            "QA Buddy already exists here. Use Stage Update from your current installation."])
    }
    let source = Bundle.main.url(forResource: "payload", withExtension: "zip")!
    let bytes = try Data(contentsOf: source)
    let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    guard digest == expected else { throw CocoaError(.fileReadCorruptFile) }
    try files.createDirectory(at: parent, withIntermediateDirectories: true)
    let staging = parent.appendingPathComponent(".qa-" + UUID().uuidString)
    try files.createDirectory(at: staging, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? files.removeItem(at: staging) }
    let archive = staging.appendingPathComponent("checked.zip")
    let payload = staging.appendingPathComponent("Workspace")
    try bytes.write(to: archive, options: .withoutOverwriting)
    let job = Process()
    job.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
    job.arguments = ["-x", "-k", archive.path, payload.path]
    try job.run()
    job.waitUntilExit()
    guard job.terminationStatus == 0 else { throw CocoaError(.fileReadCorruptFile) }
    try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: payload.path)
    for item in ["Start QA Buddy", "Stop QA Buddy", "Recover QA Buddy", "infra/update/Stage Update"] {
        try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: payload.appendingPathComponent(item + ".command").path)
    }
    try files.moveItem(at: payload, to: target)
    return target
}

if CommandLine.arguments.dropFirst().first == "--check" {
    let scratch = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? files.removeItem(at: scratch) }
    let folder = try install(in: scratch)
    precondition(files.isExecutableFile(atPath: folder.appendingPathComponent("Start QA Buddy.command").path))
    precondition(!files.fileExists(atPath: folder.appendingPathComponent(".env").path))
    precondition((try? install(in: scratch)) == nil)
} else {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    app.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = "Install QA Buddy for this user?"
    alert.informativeText = "QA Buddy will go in your Applications folder. Before the first start, install Node.js 22.13 or newer and start Docker Desktop or configure PostgreSQL."
    alert.addButton(withTitle: "Install")
    alert.addButton(withTitle: "Cancel")
    if alert.runModal() == .alertFirstButtonReturn {
        do {
            let folder = try install(in: files.homeDirectoryForCurrentUser.appendingPathComponent("Applications"))
            let start = folder.appendingPathComponent("Start QA Buddy.command")
            NSWorkspace.shared.activateFileViewerSelecting([start])
        } catch { NSAlert(error: error).runModal() }
    }
}
