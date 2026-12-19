import Foundation

@main struct FileTests {
    static func expectFailure(_ reason: String, _ operation: () throws -> Void) {
        do { try operation(); fatalError("Unexpected success: " + reason) } catch {}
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
    }
}
