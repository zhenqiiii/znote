import Foundation

@main struct FileTests {
    static func expectFailure(_ reason: String, _ operation: () throws -> Void) {
        do { try operation(); fatalError("Unexpected success: " + reason) } catch {}
    }

    static func workspaces(_ root: URL) throws {
        let suite = "ZnoteTest-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let directory = root.appendingPathComponent("data")
        let folders = AppData(directory: directory)
        let initial = try folders.prepare(legacy: defaults)
        assert(initial.automaticUpdates == true && initial.lastFolder == nil)
        let path = root.path
        for i in 1...12 { _ = try folders.remember("\(path)/\(i)", sample: false) }
        _ = try folders.remember(path, sample: false)
        _ = try folders.remember(path + "/11", sample: false)
        _ = try folders.remember(path + "/sample", sample: true)
        let restored = AppData(directory: directory)
        let paths = try restored.paths
        let prefs = try restored.prepare(legacy: defaults)
        assert(paths.count == 13 && paths.first == path + "/1" && paths.last == path)
        assert(Set(paths).count == 13 && prefs.lastFolder == path + "/sample")
        assert(defaults.object(forKey: "folder") == nil)
        let resolved = try restored.resolve(path)
        assert(resolved.path == path)
        expectFailure("unknown path") { _ = try restored.resolve(path + "/13") }
        let remaining = try restored.forget(path)
        assert(remaining.count == 12 && FileManager.default.fileExists(atPath: path))
        expectFailure("removed entry") { _ = try folders.resolve(path) }
        _ = try folders.remember(path + "/link", sample: false)
        expectFailure("changed link") { _ = try folders.resolve(path + "/link") }

        let a = path + "/课题/笔记", b = path + "/实验/笔记"
        defaults.set(false, forKey: "automaticUpdates")
        defaults.set(a, forKey: "folder")
        defaults.set([a,b], forKey: "workspaces")
        defaults.set("test frame", forKey: "NSWindow Frame Main")
        let old = AppData(directory: root.appendingPathComponent("upgrade"))
        let original = try old.prepare(legacy: defaults)
        assert(original.lastFolder == a && original.automaticUpdates == false && original.windowFrame == "test frame")
        let originalPaths = try old.paths
        assert(originalPaths == [a,b])
        assert(original.workspaceNames == nil && original.theme == nil && original.accent == nil)
        try old.update { $0.apply(Settings(theme: "dark", accent: "blue")) }
        try old.update { $0.apply(Settings(theme: "unknown", accent: "invalid")) }
        try old.update { $0.apply(Settings(workspaceNames: [a: "论文精读", b: "实验记录"])) }
        _ = try old.remember(old.sample.path, sample: true, restoring: true)
        let offline = try old.settings.lastFolder
        assert(offline == a)
        let record = WorkspaceState(path: a, stars: ["论文.md"], last: "实验.md")
        let other = WorkspaceState(path: b, stars: [], last: "")
        let legacy = Settings(automaticUpdates: true, hidden: true, width: 309, zoom: 130, checkedUpdates: 1700000000000)
        // Simulate a previous exit after the first workspace was written.
        try old.saveState(record)
        let upgraded = try old.migrate(legacy, [WorkspaceState(path:a, last:"旧值"), other])
        assert(upgraded.storageVersion == 1 && upgraded.automaticUpdates == false && upgraded.checkedUpdates == 1700000000000)
        let first = try old.state(a), second = try old.state(b)
        assert(first.stars == record.stars && first.last == record.last && second.stars == [] && second.last == "")
        try old.update { $0.automaticUpdates = true; $0.zoom = 90 }
        try old.saveState(WorkspaceState(path: a, sort: "modified-desc"))
        try old.saveState(WorkspaceState(path: a, attachments: AttachmentLocation(anchor: "workspace", path: "资料/图片")))
        try old.saveState(WorkspaceState(path: a, tabs: ["研究.md", "计划.md"], layout: "split", unnamed: ["计划.md"],
            positions: ["研究.md": ReadingPosition(mode:"rich", scroll:313.5, cursor:21, block:3)]))
        try old.saveState(WorkspaceState(path: a, stars: []))
        _ = try old.forget(b)
        let fresh = AppData(directory: old.directory)
        _ = try fresh.prepare(legacy: defaults)
        let next = try fresh.migrate(legacy, [record])
        let newState = try fresh.state(a), newList = try fresh.paths
        assert(next.zoom == 90 && next.automaticUpdates == true && next.width == 309 && next.hidden == true)
        assert(next.workspaceNames == [a: "论文精读", b: "实验记录"] && next.theme == "dark")
        for theme in ["light", "system"] {
            try fresh.update { $0.apply(Settings(theme: theme)) }
            let updated = try fresh.settings
            assert(updated.theme == theme && updated.accent == "blue" && updated.zoom == 90)
        }
        try fresh.update { $0.apply(Settings(workspaceNames: [:])) }
        let cleared = try fresh.settings
        assert(cleared.workspaceNames == [:] && cleared.lastFolder == a)
        assert(newState.stars == [] && newState.last == record.last && newList == [a])
        assert(newState.sort == "modified-desc" && second.sort == nil)
        assert(newState.attachments?.anchor == "workspace" && newState.attachments?.path == "资料/图片")
        assert(second.attachments == nil)
        assert(newState.tabs == ["研究.md", "计划.md"] && newState.positions?["研究.md"]?.scroll == 313.5)
        assert(newState.layout == "split")
        assert(newState.positions?["研究.md"]?.cursor == 21 && newState.unnamed == ["计划.md"])
        assert(!defaults.bool(forKey: "automaticUpdates") && defaults.stringArray(forKey: "workspaces") == [a,b])
        let damaged = old.directory.appendingPathComponent("settings.json")
        try Data("{".utf8).write(to: damaged)
        expectFailure("corrupt settings") { _ = try fresh.prepare(legacy: defaults) }
        let unchanged = try Data(contentsOf: damaged)
        assert(unchanged == Data("{".utf8))
        print("PASS: Mac legacy defaults, workspace migration, interrupted import, restart, corrupt settings")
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

    static func copyWithImages(_ folder: Folder, to other: Folder) throws {
        let fm = FileManager.default
        let original = Data("![](a.png)\r\n![](b.png)\n".utf8)
        let path = "原文.md"
        try original.write(to: folder.resolve(path, new: true))
        for name in ["a.png", "b.png"] {
            try Data(name.utf8).write(to: folder.resolve(name, new: true))
        }
        let note = Folder.CopiedNote(id: "copy", name: path, images: ["a.png", "b.png"], parts: [], order: [])
        let copy = Folder.FileCopy(folder: folder, path: path, version: Folder.version(original), note: note)
        func plan(_ names: [String], dir: String = "资料/图", id: String = "copy") -> Folder.NotePlan {
            .init(id: id, directory: dir, names: names, text: "![](资料/图/1.png)\r\n![](资料/图/2.png)\n")
        }
        let ok = plan(["1.png", "2.png"])
        expectFailure("expired plan") { _ = try other.paste(copy, into: "", plan: plan(ok.names, id: "old")) }
        expectFailure("attachment escape") { _ = try other.paste(copy, into: "", plan: plan(ok.names, dir: "..")) }
        expectFailure("partial write") { _ = try other.paste(copy, into: "", plan: plan(["1.png", "1.png"])) }
        assert(!fm.fileExists(atPath: other.root.appendingPathComponent("资料").path))
        assert(!fm.fileExists(atPath: other.root.appendingPathComponent(path).path))
        let saved = try other.paste(copy, into: "", plan: ok)
        let written = try Data(contentsOf: other.resolve(saved))
        assert(written == Data(ok.text.utf8))
        expectFailure("collision with existing image") {
            _ = try other.paste(copy, into: "", plan: plan(["3.png", "1.png"]))
        }
        let first = try Data(contentsOf: other.resolve("资料/图/1.png"))
        assert(first == Data("a.png".utf8))
        assert(!fm.fileExists(atPath: other.root.appendingPathComponent("资料/图/3.png").path))
        try fm.removeItem(at: folder.resolve("b.png"))
        expectFailure("missing image") { _ = try other.paste(copy, into: "", plan: plan(ok.names, dir: "新")) }
        let source = try Data(contentsOf: copy.source())
        assert(source == original)
        print("PASS: Mac note and image copies, duplicate names, missing sources, rollback")
    }

    static func fileActions(_ folder: Folder) throws {
        let fm = FileManager.default
        func apply(_ action: String, _ path: String, _ dest: String = "", dir: Bool = false) throws {
            _ = try folder.perform(["action": action, "path": path, "destination": dest, "dir": dir])
        }
        let copy = "附件 副本.dat"
        try apply("duplicate", "binary.dat", copy)
        let bytes = try Data(contentsOf: folder.resolve(copy))
        assert(bytes == Data([0, 1, 0, 255]))
        let transfer = Folder.FileCopy(folder: folder, path: "binary.dat", version: nil)
        let other = try Folder(folder.resolve("文档"))
        try copyWithImages(folder, to: other)
        for expected in ["binary.dat", "binary 副本.dat", "binary 副本 2.dat"] {
            let result = try other.paste(transfer, into: "")
            let file = try Data(contentsOf: other.resolve(result))
            assert(result == expected && file == bytes)
        }
        let original = try Data(contentsOf: transfer.source())
        assert(original == bytes)
        expectFailure("stale clipboard file") {
            _ = try other.paste(.init(folder: folder, path: "binary.dat", version: "wrong"), into: "")
        }
        expectFailure("paste outside") { _ = try folder.paste(transfer, into: "../") }
        expectFailure("paste through link") { _ = try folder.paste(transfer, into: "link") }
        expectFailure("linked clipboard file") {
            _ = try other.paste(.init(folder: folder, path: "link/保留.md", version: nil), into: "")
        }
        expectFailure("copy directory") {
            _ = try other.paste(.init(folder: folder, path: "文档", version: nil), into: "")
        }
        expectFailure("overwrite copy") { try apply("duplicate", "binary.dat", copy) }
        expectFailure("duplicate directory") { try apply("duplicate", "文档", "副本", dir: true) }
        expectFailure("overwrite on move") { try apply("move", copy, "文档/保留.md") }
        expectFailure("move into child") { try apply("move", "文档", "文档/里面", dir: true) }
        expectFailure("outside root") { try apply("move", copy, "../outside") }
        expectFailure("linked destination") { try apply("move", copy, "link/文件") }
        expectFailure("linked source") { try apply("trash", "link/保留.md") }
        expectFailure("workspace root") { try apply("trash", "", dir: true) }
        expectFailure("directory in place of file") { try apply("trash", "文档") }
        expectFailure("stale note") {
            _ = try folder.perform(["action":"trash", "path":"文档/保留.md", "dir":false, "version":"old"])
        }
        try apply("create", "新目录", dir: true)
        try apply("create", "新目录/内容.md")
        try apply("move", copy, "新目录/" + copy)
        try apply("move", "新目录", "归档", dir: true)
        let moved = try Data(contentsOf: folder.resolve("归档/" + copy))
        assert(moved == bytes)
        // Only disposable runners should leave fixtures in the system Trash.
        if ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true" {
            try apply("trash", "归档/" + copy)
            assert(!fm.fileExists(atPath: folder.root.appendingPathComponent("归档/" + copy).path))
            try apply("trash", "归档", dir: true)
            assert(!fm.fileExists(atPath: folder.root.appendingPathComponent("归档").path))
        }
    }

    static func standaloneHTML(_ folder: Folder) throws {
        let site = folder.root.appendingPathComponent("网页", isDirectory: true)
        try FileManager.default.createDirectory(at: site, withIntermediateDirectories: false)
        let pages = ["首页.HTML", "示例.htm"].map { site.appendingPathComponent($0) }
        for page in pages { try Data("<h1>测试</h1>".utf8).write(to: page) }
        let css = site.appendingPathComponent("页面.css")
        try Data("h1 { color: teal }".utf8).write(to: css)
        try Data().write(to: folder.root.appendingPathComponent("outside.css"))
        var notes = OpenNotes()
        let accepted = notes.accept(pages + [css])
        assert(accepted == pages.map(\.path))
        var restored = OpenNotes()
        restored.restore(accepted)
        func asset(_ path: String) throws -> Payload {
            try restored.perform(["action": "readHtmlAsset", "path": accepted[0], "name": path]) as! Payload
        }
        let content = try asset("页面.css")
        assert(content["content"] as? String == "h1 { color: teal }")
        expectFailure("outside HTML asset") { _ = try asset("../outside.css") }
        expectFailure("HTML used as asset") { _ = try asset("示例.htm") }
        expectFailure("no write access to adjacent files") { _ = try restored.resolve(css.path) }
    }

    static func standaloneTitle(_ folder: Folder) throws {
        let original = folder.root.appendingPathComponent("原名.MARKDOWN")
        let content = Data("# 保留章节\r\n\r\n正文".utf8)
        try content.write(to: original)
        let version = Folder.version(content)
        var notes = OpenNotes()
        expectFailure("unopened file") { _ = try notes.rename(original.path, to: "新名.MARKDOWN", version: version) }
        _ = notes.accept([original])
        for name in ["../新名.MARKDOWN", "文档/新名.MARKDOWN", "新名.txt"] {
            expectFailure("standalone filename") { _ = try notes.rename(original.path, to: name, version: version) }
        }
        expectFailure("version mismatch") { _ = try notes.rename(original.path, to: "过期.MARKDOWN", version: "old") }
        let next = try notes.rename(original.path, to: "新名.MARKDOWN", version: version)
        notes.didRename(original.path, to: next)
        expectFailure("old permission") { _ = try notes.resolve(original.path) }
        let saved = try Data(contentsOf: notes.resolve(next))
        assert(saved == content && notes.paths == [next])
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
        try fm.setAttributes([.posixPermissions: 0o750, .creationDate: Date(timeIntervalSince1970: 1600000000),
                              .modificationDate: Date(timeIntervalSince1970: 1700000000)], ofItemAtPath:file.path)
        let before = try folder.list("文档", hidden:false)[0]
        assert(before["created"] as? Double == 1600000000000 && before["modified"] as? Double == 1700000000000)
        let updated = raw + "第二行"
        let next = try folder.write(path, text:updated, version:version)
        let result = try Data(contentsOf:file)
        let after = try folder.list("文档", hidden:false)[0]
        assert(after["created"] as? Double == before["created"] as? Double, "Saving changed creation time")
        assert((after["modified"] as! Double) > 1700000000000)
        assert(result == Data(updated.utf8))
        let permissions = try fm.attributesOfItem(atPath: file.path)[.posixPermissions] as! Int
        assert(permissions == 0o750, "Permissions changed to " + String(permissions))
        try Data("外部修改".utf8).write(to:file)
        expectFailure("conflict") { _ = try folder.write(path,text:"stale",version:next) }
        expectFailure("stale rename") {
            _ = try folder.perform(["action":"rename","path":path,"name":"忽略.md","version":next])
        }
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
        let photo = "标注.png"
        let original = Data([137,80,78,71,13,10,26,10,0,1])
        let edited = original + Data([2,3,4])
        _ = try folder.perform(["action":"create", "path":photo, "image":original.base64EncodedString()])
        let photoVersion = try folder.read(photo)["version"] as! String
        func edit(_ path: String, _ data: Data, _ version: String) throws {
            _ = try folder.perform(["action":"writeImage", "path":path, "version":version,
                                    "image":data.base64EncodedString()])
        }
        try edit(photo, edited, photoVersion)
        expectFailure("stale image") { try edit(photo, original, photoVersion) }
        expectFailure("invalid image") { try edit(photo, Data([1]), Folder.version(edited)) }
        expectFailure("image to Markdown") { try edit("文档/保留.md", edited, newer["version"] as! String) }
        expectFailure("image outside workspace") { try edit("../标注.png", edited, photoVersion) }
        expectFailure("missing original") { try edit("missing.png", edited, photoVersion) }
        let imageResult = try Data(contentsOf: folder.resolve(photo))
        assert(imageResult == edited)
        try fileActions(folder)
        try standaloneTitle(folder)
        try standaloneHTML(folder)
        print("PASS: local files, Unicode, BOM, CRLF, permissions, duplicates, conflicts, move, trash guards, links, binary, hidden")
        try workspaces(folder.root)
        try updates()
        print("PASS: Mac workspaces, release metadata, version order, download integrity")
    }
}
