import Foundation

@main struct FileTests {
    static func expectFailure(_ reason: String, _ operation: () throws -> Void) {
        do { try operation(); fatalError("Unexpected success: " + reason) } catch {}
    }

    static func workspaces(_ root: URL) throws {
        let suite = "ZnoteTest-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let folders = Workspaces(defaults: defaults)
        let path = root.path
        for i in 1...12 { folders.remember("\(path)/\(i)", sample: false) }
        folders.remember(path, sample: false)
        folders.remember(path + "/11", sample: false)
        folders.remember(path + "/sample", sample: true)
        let restored = Workspaces(defaults: UserDefaults(suiteName: suite)!)
        assert(restored.paths.count == 13)
        assert(restored.paths.first == path + "/1" && restored.paths.last == path)
        assert(Set(restored.paths).count == 13)
        assert(defaults.string(forKey: "folder") == path + "/sample")
        let resolved = try restored.resolve(path)
        assert(resolved.path == path)
        expectFailure("unknown path") { _ = try restored.resolve(path + "/13") }
        assert(restored.forget(path).count == 12 && FileManager.default.fileExists(atPath: path))
        expectFailure("removed entry") { _ = try folders.resolve(path) }
        folders.remember(path + "/link", sample: false)
        expectFailure("changed link") { _ = try folders.resolve(path + "/link") }
    }

    static func updates() throws {
        let name = "Znote-v0.10.0-macOS-universal.zip"
        let url = "https://github.com/zhenqiiii/znote/releases/download/v0.10.0/" + name
        let digest = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        func parse(_ current: String = "0.9.0", source: String = url, hash: String = digest,
                   tag: String = "v0.10.0", preview: Bool = false) throws -> MacRelease? {
            let asset: Payload = ["name": name, "browser_download_url": source, "digest": hash,
                                  "size": 3, "state":"uploaded"]
            let json: Payload = ["tag_name": tag, "draft": false, "prerelease": preview, "assets": [asset]]
            return try MacRelease.parse(JSONSerialization.data(withJSONObject: json), current: current)
        }
        let release = try parse()!
        assert(release.version == "0.10.0")
        let same = try parse("0.10.0"), older = try parse("1.0.0")
        assert(same == nil && older == nil)
        try release.verify(Data("abc".utf8))
        expectFailure("modified data") { try release.verify(Data("abd".utf8)) }
        expectFailure("truncated data") { try release.verify(Data("a".utf8)) }
        expectFailure("unexpected source") { _ = try parse(source: url + "?alt=1") }
        expectFailure("unknown digest") { _ = try parse(hash: "") }
        expectFailure("prerelease") { _ = try parse(preview: true) }
        expectFailure("invalid tag") { _ = try parse(tag:"v0.10.0-rc") }
    }

    static func main() throws {
        let fm = FileManager.default
        let url = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: url, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: url) }
        let folder = try Folder(url)
        let path = "文档/笔记.md"
        let raw = "\u{feff}# 例子\r\n\r\n这是 <span style=\"color: #218575\">绿色</span>\r\n"
        _ = try folder.perform(["action":"create","path":"文档","dir":true])
        _ = try folder.perform(["action":"create","path":path,"text":raw])
        let file = try folder.resolve(path)
        let first = try folder.read(path)
        let version = first["version"] as! String
        assert(first["content"] as! String == raw)
        expectFailure("duplicate") { _ = try folder.perform(["action":"create","path":path]) }
        let bytes = try Data(contentsOf: file)
        assert(bytes == Data(raw.utf8))
        try fm.setAttributes([.posixPermissions: 0o750], ofItemAtPath:file.path)
        let updated = raw + "第二行"
        let next = try folder.write(path, text:updated, version:version)
        let result = try Data(contentsOf:file)
        assert(result == Data(updated.utf8))
        let permissions = try fm.attributesOfItem(atPath: file.path)[.posixPermissions] as! Int
        assert(permissions == 0o750, "Permissions changed to " + String(permissions))
        try Data("外部修改".utf8).write(to:file)
        expectFailure("conflict") { _ = try folder.write(path,text:"stale",version:next) }
        let newer = try folder.read(path)
        assert(newer["content"] as? String == "外部修改")
        _ = try folder.perform(["action":"rename","path":path,"name":"保留.md"])
        try fm.createSymbolicLink(at:url.appendingPathComponent("link"),withDestinationURL:url.appendingPathComponent("文档"))
        expectFailure("link traversal") { _ = try folder.resolve("link/保留.md") }
        expectFailure("root traversal") { _ = try folder.resolve("../elsewhere.md", new:true) }
        expectFailure("invalid folder name") { _ = try folder.resolve("文档/../elsewhere.md",new:true) }
        try Data([0, 1, 0, 255]).write(to:url.appendingPathComponent("binary.dat"))
        let binary = try folder.read("binary.dat")
        assert(binary["kind"] as? String == "other")
        try Data("hidden".utf8).write(to:url.appendingPathComponent(".extra"))
        let visible = try folder.list("",hidden:false)
        let all = try folder.list("",hidden:true)
        assert(all.count == visible.count + 1)
        assert(!all.contains(where: { $0["path"] as? String == "link" && $0["dir"] as? Bool == true }))
        print("PASS: local files, Unicode, BOM, CRLF, permissions, duplicates, conflicts, rename, links, binary, hidden")
        try workspaces(folder.root)
        try updates()
        print("PASS: Mac workspaces, release metadata, version order, download integrity")
    }
}
