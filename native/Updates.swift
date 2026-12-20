import AppKit
import CryptoKit

// Only request releases from the project. Neither URLs nor hashes come from the editor.
struct MacRelease {
    static let repository = "zhenqiiii/znote"
    static let endpoint = URL(string: "https://api.github.com/repos/\(repository)/releases/latest")!
    let version: String
    let url: URL
    let size: Int
    let digest: String

    static func parse(_ data: Data, current: String) throws -> MacRelease? {
        let invalid = NoteError("GitHub 上的 Mac 更新包信息不完整，已停止更新。")
        guard let json = try JSONSerialization.jsonObject(with: data) as? Payload,
              json["draft"] as? Bool == false, json["prerelease"] as? Bool == false,
              let tag = json["tag_name"] as? String,
              tag.range(of: #"^v(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})\z"#,
                        options: .regularExpression) != nil else { throw invalid }
        let version = String(tag.dropFirst())
        func numbers(_ v: String) -> [Int] { v.split(separator: ".").compactMap { Int($0) } }
        guard numbers(current).count == 3, numbers(current).lexicographicallyPrecedes(numbers(version))
            else { return nil }
        let name = "Znote-\(tag)-macOS-universal.zip"
        let url = URL(string: "https://github.com/\(repository)/releases/download/\(tag)/\(name)")!
        guard let assets = json["assets"] as? [Payload], let asset = assets.first(where: { $0["name"] as? String == name }),
              asset["state"] as? String == "uploaded", asset["browser_download_url"] as? String == url.absoluteString,
              let size = asset["size"] as? Int, (1...64*1024*1024).contains(size),
              let digest = asset["digest"] as? String,
              digest.range(of: #"^sha256:[a-f0-9]{64}\z"#, options: .regularExpression) != nil else { throw invalid }
        return MacRelease(version: version, url: url, size: size, digest: digest)
    }

    func verify(_ data: Data) throws {
        guard data.count == size,
              "sha256:" + SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == digest
        else { throw NoteError("下载文件的校验值不匹配，已停止更新。") }
    }

    private static func run(_ command: String, _ arguments: [String]) throws {
        let tool = Process()
        tool.executableURL = URL(fileURLWithPath: command)
        tool.arguments = arguments
        tool.standardOutput = FileHandle.nullDevice
        tool.standardError = FileHandle.nullDevice
        try tool.run()
        tool.waitUntilExit()
        if tool.terminationStatus != 0 { throw NoteError("无法验证 Mac 更新包，已保留原版本。") }
    }

    // The replacement directory resides on the same volume. A swap either changes
    // both names or leaves the old app in place, including when the disk is full.
    func install(_ archive: Data, at target: URL, current: String) throws -> MacSwap {
        try verify(archive)
        let fm = FileManager.default
        let invalid = NoteError("应用或更新包的版本不符，请重新打开 Znote。")
        func check(_ bundle: URL, _ expected: String) throws {
            let info = bundle.appendingPathComponent("Contents/Info.plist")
            guard let p = try PropertyListSerialization.propertyList(from: Data(contentsOf: info), format: nil) as? Payload,
                  p["CFBundleIdentifier"] as? String == "local.znote.editor",
                  p["CFBundleExecutable"] as? String == "Znote",
                  p["CFBundleShortVersionString"] as? String == expected,
                  fm.isExecutableFile(atPath: bundle.appendingPathComponent("Contents/MacOS/Znote").path),
                  try bundle.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false
            else { throw invalid }
        }
        try check(target, current)
        let temp = try fm.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: target, create: true)
        do {
            let file = temp.appendingPathComponent("update.zip")
            try archive.write(to: file, options: .withoutOverwriting)
            try Self.run("/usr/bin/ditto", ["-x", "-k", file.path, temp.path])
            let app = temp.appendingPathComponent("Znote.app", isDirectory: true)
            try check(app, version)
            try Self.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app.path])
            let swap = MacSwap(target: target, alternate: app, directory: temp)
            try swap.exchange()
            return swap
        } catch {
            try? fm.removeItem(at: temp)
            throw error
        }
    }
}

struct MacSwap {
    let target: URL
    let alternate: URL
    let directory: URL
    func exchange() throws {
        guard renamex_np(target.path, alternate.path, UInt32(RENAME_SWAP)) == 0 else {
            throw NoteError("无法替换应用。请将 Znote 移到可写的应用程序文件夹后重试。")
        }
    }
    func finish() { try? FileManager.default.removeItem(at: directory) }
}

private final class GitHubRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        let allowed = ["release-assets.githubusercontent.com", "objects.githubusercontent.com",
                       "github-releases.githubusercontent.com"]
        guard task.originalRequest?.url?.host == "github.com", let url = request.url,
              url.scheme == "https", allowed.contains(url.host ?? ""), url.port == nil else {
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }
}

enum UpdateNetwork {
    static func fetch(_ url: URL, limit: Int) async throws -> Data {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = url == MacRelease.endpoint ? 20 : 300
        let session = URLSession(configuration: config, delegate: GitHubRedirects(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        var request = URLRequest(url: url)
        request.setValue("Znote-Desktop", forHTTPHeaderField: "User-Agent")
        let (file, response) = try await session.download(for: request)
        defer { try? FileManager.default.removeItem(at: file) }
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= limit else {
            throw NoteError("无法从 GitHub 获取更新，请稍后重试。")
        }
        return try Data(contentsOf: file)
    }
}

@MainActor
final class MacUpdates {
    let current = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
    private let data: AppData
    init(data: AppData) { self.data = data }
    private var operation: Task<Void, Never>?
    private var candidate: MacRelease?
    private var archive: Data?
    var enabled: Bool { (try? data.settings.automaticUpdates) ?? false }
    var ready: Bool { archive != nil }
    var restart = false

    func scheduleRestart() {
        restart = true
        // AppKit runs a nested event loop during .terminateLater. Calling terminate
        // from DispatchQueue.main would block the pending save and launch callbacks
        // on that same queue until the old process exits.
        RunLoop.main.perform { NSApp.terminate(nil) }
    }

    func setEnabled(_ enabled: Bool) throws {
        try data.update { $0.automaticUpdates = enabled }
        operation?.cancel()
        candidate = nil
        archive = nil
        restart = false
    }

    func request(_ action: String, reply: @escaping (Any?, String?) -> Void) {
        operation?.cancel()
        operation = Task {
            do {
                if action == "checkUpdate" {
                    let data = try await UpdateNetwork.fetch(MacRelease.endpoint, limit: 2 * 1024 * 1024)
                    try Task.checkCancellation()
                    let release = try MacRelease.parse(data, current: current)
                    candidate = release
                    archive = nil
                    reply(release?.version ?? "", nil)
                } else {
                    guard let release = candidate else { throw NoteError("请重新检查更新。") }
                    let parent = Bundle.main.bundleURL.deletingLastPathComponent()
                    guard FileManager.default.isWritableFile(atPath: parent.path),
                          !parent.path.contains("/AppTranslocation/") else {
                        throw NoteError("应用所在位置只读，请将 Znote 拖到应用程序文件夹后重新打开。")
                    }
                    let data = try await UpdateNetwork.fetch(release.url, limit: release.size)
                    try Task.checkCancellation()
                    try release.verify(data)
                    archive = data
                    reply(true, nil)
                }
            } catch {
                reply(nil, (error as? NoteError)?.detail ?? "连接 GitHub 失败，请检查网络后重试。")
            }
        }
    }

    func installIfNeeded() throws -> MacSwap? {
        guard (enabled || restart), let archive, let candidate else { return nil }
        return try candidate.install(archive, at: Bundle.main.bundleURL, current: current)
    }
}
