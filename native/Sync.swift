import Foundation

// The folder comes from a native directory picker. Git runs in a child
// process, with no shell and no credentials in arguments or preferences.
enum WorkspaceSync {
    static func run(_ request: Data, root: URL, settings: URL, cloneID: String? = nil) throws -> Payload {
        guard let helper = Bundle.main.executableURL?.deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("Helpers/ZnoteSync") else {
            throw NoteError("未找到同步工具，请重新下载 Znote。")
        }
        let task = Process(), input = Pipe(), output = Pipe()
        task.executableURL = helper
        task.arguments = [root.path, settings.path]
        if let id = cloneID { task.arguments?.append(id) }
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        task.environment = env
        task.standardInput = input
        task.standardOutput = output
        task.standardError = FileHandle.nullDevice
        try task.run()
        try input.fileHandleForWriting.write(contentsOf: request)
        try input.fileHandleForWriting.close()
        let response = output.fileHandleForReading.readDataToEndOfFile()
        task.waitUntilExit()
        guard task.terminationStatus == 0,
              let result = try? JSONSerialization.jsonObject(with: response) as? Payload else {
            throw NoteError("同步程序意外退出，请检查本地 Git 和目录权限。")
        }
        return result
    }
}
