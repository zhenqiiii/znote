import AppKit

// A headless app with the same deferred termination and main-queue replies as
// the editor. No update is downloaded or installed.
@main @MainActor
final class RestartTest: NSObject, NSApplicationDelegate {
    private let updates = MacUpdates(data: AppData(directory: FileManager.default.temporaryDirectory
        .appendingPathComponent(UUID().uuidString)))
    private var receivedReply = false

    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let delegate = RestartTest()
        app.delegate = delegate
        // The main queue itself is blocked by the regression, so time out elsewhere.
        DispatchQueue.global().asyncAfter(deadline: .now() + 15) {
            print("FAIL: the old app could not finish restarting")
            exit(1)
        }
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        DispatchQueue.main.async { self.updates.scheduleRestart() }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        precondition(updates.restart)
        DispatchQueue.main.async {
            self.receivedReply = true
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        precondition(receivedReply)
        print("PASS: restart lets the main queue finish saving and exit")
    }
}
