import Foundation
import CryptoKit

struct Settings: Codable {
    var storageVersion: Int?
    var lastFolder: String?
    var openFiles: [String: [String]]?
    var automaticUpdates: Bool?
    var windowFrame: String?
    var hidden: Bool?
    var width: Double?
    var zoom: Int?
    var checkedUpdates: Int64?
    var workspaceNames: [String: String]?
    var theme: String?
    var accent: String?

    // The editor can change view preferences, but not the selected root or update policy.
    mutating func apply(_ other: Settings) {
        if let value = other.hidden { hidden = value }
        if let value = other.width, (205...410).contains(value) { width = value }
        if let value = other.zoom, (70...180).contains(value) { zoom = value }
        if let value = other.checkedUpdates, value >= 0 { checkedUpdates = value }
        if let value = other.workspaceNames { workspaceNames = value }
        if let value = other.theme, ["system", "light", "dark"].contains(value) { theme = value }
        if let value = other.accent, ["teal", "blue", "purple", "rose", "orange", "green", "slate"].contains(value) {
            accent = value
        }
    }
}

struct AttachmentLocation: Codable {
    let anchor: String
    let path: String
}

struct ReadingPosition: Codable {
    let mode: String
    let scroll: Double
    let cursor: Int
    let block: Int
}

struct WorkspaceState: Codable {
    let path: String
    var stars: [String]?
    var last: String?
    var sort: String?
    var attachments: AttachmentLocation?
    var tabs: [String]?
    var layout: String?
    var unnamed: [String]?
    var positions: [String: ReadingPosition]?
}

// All accesses are serialized by the native host. Old defaults are read only on first use.
struct AppData {
    let directory: URL
    var sample: URL { directory.appendingPathComponent("我的笔记", isDirectory: true) }
    private var config: URL { directory.appendingPathComponent("settings.json") }
    private var registry: URL { directory.appendingPathComponent("workspaces.json") }
    private var states: URL { directory.appendingPathComponent("workspaces", isDirectory: true) }
    private let fm = FileManager.default

    init(directory: URL) { self.directory = directory }

    private func read<T: Decodable>(_ url: URL) throws -> T {
        let data = try Data(contentsOf: url)
        do { return try JSONDecoder().decode(T.self, from: data) }
        catch { throw NoteError("无法读取 \(url.lastPathComponent)，原配置已保留。") }
    }

    private func save<T: Encodable>(_ value: T, to url: URL) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        try encoder.encode(value).write(to: url, options: .atomic)
    }

    var settings: Settings { get throws { try read(config) } }
    var paths: [String] { get throws { try read(registry) } }

    func prepare(legacy: UserDefaults = .standard) throws -> Settings {
        try fm.createDirectory(at: states, withIntermediateDirectories: true)
        guard try states.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true else {
            throw NoteError("笔记空间配置目录不能是链接。")
        }
        let exists = fm.fileExists(atPath: config.path)
        let initial = exists ? try settings : Settings(
            lastFolder: legacy.string(forKey: "folder"),
            automaticUpdates: legacy.object(forKey: "automaticUpdates") as? Bool ?? true,
            windowFrame: legacy.string(forKey: "NSWindow Frame Main"))
        if fm.fileExists(atPath: registry.path) {
            _ = try paths
        } else {
            var list = exists ? [] : legacy.stringArray(forKey: "workspaces") ?? []
            if let path = initial.lastFolder, path != sample.path, !list.contains(path) { list.append(path) }
            try save(list, to: registry)
        }
        if !exists { try save(initial, to: config) }
        return initial
    }

    func update(_ edit: (inout Settings) -> Void) throws {
        var prefs = try settings
        edit(&prefs)
        try save(prefs, to: config)
    }

    // Commit the migration marker last. Retrying a partial import never overwrites new records.
    func migrate(_ prefs: Settings, _ records: [WorkspaceState]) throws -> Settings {
        var current = try settings
        guard current.storageVersion == nil else { return current }
        for record in records where !record.path.isEmpty {
            let file = stateFile(record.path)
            if !fm.fileExists(atPath: file.path) { try save(record, to: file) }
        }
        current.apply(prefs)
        current.storageVersion = 1
        try save(current, to: config)
        return current
    }

    // Only the fixed-length identifier is used as a filename, never a web-supplied path.
    private func stateFile(_ path: String) -> URL {
        let name = SHA256.hash(data: Data(path.utf8)).map { String(format: "%02x", $0) }.joined()
        return states.appendingPathComponent(name + ".json")
    }

    func state(_ path: String) throws -> WorkspaceState {
        let file = stateFile(path)
        if !fm.fileExists(atPath: file.path) { return WorkspaceState(path: path) }
        let value: WorkspaceState = try read(file)
        guard value.path == path else { throw NoteError("笔记空间配置与目录不匹配。") }
        return value
    }

    func saveState(_ patch: WorkspaceState) throws {
        var value = try state(patch.path)
        if let stars = patch.stars { value.stars = stars }
        if let last = patch.last { value.last = last }
        if let sort = patch.sort { value.sort = sort }
        if let attachments = patch.attachments { value.attachments = attachments }
        if let tabs = patch.tabs { value.tabs = tabs }
        if let layout = patch.layout { value.layout = layout }
        if let unnamed = patch.unnamed { value.unnamed = unnamed }
        if let positions = patch.positions { value.positions = positions }
        try save(value, to: stateFile(patch.path))
    }

    func remember(_ path: String, sample: Bool, restoring: Bool = false) throws -> [String] {
        var list = try paths
        if !sample && !list.contains(path) {
            list.append(path)
            try save(list, to: registry)
        }
        // Falling back to the sample on startup should not forget an offline drive.
        let last = try settings.lastFolder
        if last != path && !(restoring && sample && last != nil) { try update { $0.lastFolder = path } }
        return list
    }

    func resolve(_ path: String) throws -> URL {
        guard try paths.contains(path) else { throw NoteError("此目录不在笔记空间列表中，请重新选择。") }
        let url = URL(fileURLWithPath: path, isDirectory: true)
        guard url.resolvingSymlinksInPath().standardizedFileURL.path == path else {
            throw NoteError("目录位置已改变，请重新选择。")
        }
        return url
    }

    func forget(_ path: String) throws -> [String] {
        let list = try paths.filter { $0 != path }
        try save(list, to: registry)
        return list
    }
}
