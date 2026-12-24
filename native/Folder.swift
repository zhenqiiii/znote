import Foundation
import CryptoKit
import Darwin

struct NoteError: LocalizedError {
    let detail: String
    init(_ detail: String) { self.detail = detail }
    var errorDescription: String? { detail }
}

typealias Payload = [String: Any]

struct Folder: Sendable {
    let root: URL
    private var fm: FileManager { .default }
    static let images = ["png":"png", "jpg":"jpeg", "jpeg":"jpeg", "gif":"gif", "webp":"webp", "avif":"avif", "bmp":"bmp"]
    static let textLimit = 4 * 1024 * 1024
    static let imageLimit = 24 * 1024 * 1024

    init(_ location: URL) throws {
        root = location.resolvingSymlinksInPath().standardizedFileURL
        guard try root.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true else {
            throw NoteError("找不到这个文件夹，请重新选择。")
        }
    }

    static func version(_ data: Data) -> String {
        Data(SHA256.hash(data: data)).base64EncodedString()
    }

    // Walk each existing component so a link in a repository cannot redirect an edit.
    func resolve(_ path: String, new: Bool = false) throws -> URL {
        var url = root
        guard try fm.attributesOfItem(atPath: root.path)[.type] as? FileAttributeType == .typeDirectory else {
            throw NoteError("笔记空间位置已改变，请重新打开。")
        }
        if path.isEmpty && !new { return root }
        let parts = path.components(separatedBy: "/")
        for (i, part) in parts.enumerated() {
            guard !part.isEmpty, part != ".", part != "..", part.lowercased() != ".git", !part.contains("\0") else {
                throw NoteError("文件路径无效。")
            }
            url = url.appendingPathComponent(part, isDirectory: false)
            if new && i == parts.count - 1 {
                if (try? fm.attributesOfItem(atPath: url.path)) != nil {
                    throw NoteError("这个名字已被使用，请换一个。")
                }
            } else {
                let info = try fm.attributesOfItem(atPath: url.path)
                if info[.type] as? FileAttributeType == .typeSymbolicLink {
                    throw NoteError("为避免改动其他目录，请直接打开链接指向的文件夹。")
                }
            }
        }
        return url
    }

    func list(_ path: String, hidden: Bool) throws -> [Payload] {
        let url = try resolve(path)
        let keys: Set<URLResourceKey> = [.isSymbolicLinkKey, .isDirectoryKey, .creationDateKey, .contentModificationDateKey]
        let children = try fm.contentsOfDirectory(at: url, includingPropertiesForKeys: Array(keys),
                                                 options: hidden ? [] : [.skipsHiddenFiles])
        return children.filter { $0.lastPathComponent.lowercased() != ".git" }.map { child in
            let props = try? child.resourceValues(forKeys: keys)
            let name = child.lastPathComponent
            var entry: Payload = ["path": path.isEmpty ? name : path + "/" + name,
                                  "dir": props?.isDirectory == true && props?.isSymbolicLink != true]
            if props?.isSymbolicLink == true { entry["link"] = true }
            if let date = props?.creationDate { entry["created"] = date.timeIntervalSince1970 * 1000 }
            if let date = props?.contentModificationDate { entry["modified"] = date.timeIntervalSince1970 * 1000 }
            return entry
        }
    }

    func read(_ path: String) throws -> Payload {
        let url = try resolve(path)
        let attr = try fm.attributesOfItem(atPath: url.path)
        let size = attr[.size] as? Int ?? 0
        let ext = url.pathExtension.lowercased()
        let other: Payload = ["kind": "other", "size": size]
        guard attr[.type] as? FileAttributeType == .typeRegular else { return other }
        if let mime = Folder.images[ext], size <= Folder.imageLimit {
            let data = try Data(contentsOf: url)
            return ["kind": "image", "size": size, "version": Folder.version(data),
                    "content": "data:image/" + mime + ";base64," + data.base64EncodedString()]
        }
        guard size <= Folder.textLimit else { return other }
        let data = try Data(contentsOf: url)
        let text = String(decoding: data, as: UTF8.self)
        guard !data.contains(0), data.elementsEqual(text.utf8) else { return other }
        return ["kind": "text", "size": size, "content": text, "version": Folder.version(data)]
    }

    func write(_ path: String, text: String, version: String) throws -> String {
        let data = Data(text.utf8)
        guard data.count <= Folder.textLimit else { throw NoteError("文件超过 4 MB，请缩短内容后保存。") }
        return try replace(path, data: data, version: version)
    }

    private func replace(_ path: String, data: Data, version: String, image: Bool = false) throws -> String {
        let url = try resolve(path)
        let attr = try fm.attributesOfItem(atPath: url.path)
        guard attr[.type] as? FileAttributeType == .typeRegular, fm.isWritableFile(atPath: url.path),
              attr[.referenceCount] as? Int == 1 else {
            throw NoteError("不能直接覆盖只读文件或硬链接，请另存副本。")
        }
        let limit = image ? Folder.imageLimit : Folder.textLimit
        guard (attr[.size] as? Int ?? 0) <= limit else { throw NoteError("文件已改变，已暂停保存。") }
        let previous = try Data(contentsOf: url)
        guard Folder.version(previous) == version else {
            throw NoteError("文件已被其他程序修改。为保留两份内容，已暂停保存。")
        }
        if image {
            let signature: [UInt8]
            switch url.pathExtension.lowercased() {
            case "png": signature = [137, 80, 78, 71, 13, 10, 26, 10]
            case "jpg", "jpeg": signature = [255, 216, 255]
            default: throw NoteError("暂不支持编辑这种图片。")
            }
            guard previous.starts(with: signature), data.starts(with: signature), data.count > signature.count else {
                throw NoteError("图片格式与原文件不一致，已取消保存。")
            }
        }
        try data.write(to: url, options: .atomic)
        // Some volumes give the replacement file a new birth date. A volume that
        // cannot restore it must not turn a successful content write into a failure.
        if let created = attr[.creationDate] as? Date {
            try? fm.setAttributes([.creationDate: created], ofItemAtPath: url.path)
        }
        return Folder.version(data)
    }

    private func existingItem(_ path: String, directory: Bool, version: String?) throws -> URL {
        guard !path.isEmpty else { throw NoteError("不能操作笔记空间的根目录。") }
        let url = try resolve(path)
        let attr = try fm.attributesOfItem(atPath: url.path)
        guard attr[.type] as? FileAttributeType == (directory ? .typeDirectory : .typeRegular) else {
            throw NoteError("文件类型已改变，请刷新目录后重试。")
        }
        if let version {
            guard !directory, (attr[.size] as? Int ?? 0) <= Folder.textLimit,
                  Folder.version(try Data(contentsOf: url)) == version else {
                throw NoteError("文件已被其他程序修改，请重新读取后再操作。")
            }
        }
        return url
    }

    struct CopiedNote: Codable, Sendable {
        let id: String
        let name: String
        let images: [String]
        let parts: [String]
        let order: [Int]
    }

    struct NotePlan: Codable, Sendable {
        let id: String
        let directory: String
        let names: [String]
        let text: String
    }

    // Only the source window can supply image paths. The receiving window
    // can choose new names, but never a different file to read.
    struct FileCopy: Sendable {
        let folder: Folder
        let path: String
        let version: String?
        var note: CopiedNote? = nil

        func source() throws -> URL {
            try folder.existingItem(path, directory: false, version: version)
        }
    }

    func paste(_ file: FileCopy, into directory: String, plan: NotePlan? = nil) throws -> String {
        let source = try file.source()
        let dir = try resolve(directory)
        let taken = Set(try fm.contentsOfDirectory(atPath: dir.path).map { $0.lowercased() })
        let name = source.lastPathComponent
        let stem = (name as NSString).deletingPathExtension
        let suffix = name.dropFirst(stem.count)
        var candidate = name, count = 1
        while taken.contains(candidate.lowercased()) {
            candidate = stem + (count == 1 ? " 副本" : " 副本 \(count)") + suffix
            count += 1
        }
        let path = directory.isEmpty ? candidate : directory + "/" + candidate
        let dest = try resolve(path, new: true)
        if file.note != nil || plan != nil {
            try writeNoteCopy(file, to: path, plan: plan)
        } else {
            try fm.copyItem(at: source, to: dest)
        }
        return path
    }

    private func writeNoteCopy(_ file: FileCopy, to dest: String, plan: NotePlan?) throws {
        guard let note = file.note, let plan, note.id == plan.id, file.version != nil,
              !note.images.isEmpty, note.images.count == plan.names.count,
              ["md", "mdown", "markdown"].contains((dest as NSString).pathExtension.lowercased()) else {
            throw NoteError("复制内容已改变，请重新复制。")
        }
        let text = Data(plan.text.utf8)
        guard text.count <= Folder.textLimit else { throw NoteError("副本超过 4 MB，已取消复制。") }
        func image(_ path: String) throws -> URL {
            do {
                let url = try file.folder.existingItem(path, directory: false, version: nil)
                guard Folder.images[url.pathExtension.lowercased()] != nil else { throw NoteError("图片格式无效。") }
                return url
            } catch {
                throw NoteError("无法读取图片「\(path)」，请检查路径后重新复制。")
            }
        }
        for path in note.images { _ = try image(path) }
        // Never expose a partial image or Markdown file, even if the disk fills up.
        func publish(_ data: Data, _ path: String) throws {
            let target = try resolve(path, new: true)
            let temp = target.deletingLastPathComponent().appendingPathComponent(".znote-\(UUID().uuidString).tmp")
            defer { unlink(temp.path) }
            try data.write(to: temp, options: .withoutOverwriting)
            try fm.moveItem(at: temp, to: resolve(path, new: true))
        }
        var created: [(String, String)] = []
        var directories: [String] = []
        do {
            var dir = ""
            for part in plan.directory.split(separator: "/") {
                dir = dir.isEmpty ? String(part) : dir + "/" + part
                if (try? resolve(dir)) == nil {
                    try fm.createDirectory(at: resolve(dir, new: true), withIntermediateDirectories: false)
                    directories.append(dir)
                }
                let url = try resolve(dir)
                guard try fm.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType == .typeDirectory
                else { throw NoteError("请检查附件存放位置。") }
            }
            guard dir == plan.directory else { throw NoteError("附件路径无效。") }
            for (path, name) in zip(note.images, plan.names) {
                let source = try image(path)
                guard !name.contains("/"), (name as NSString).pathExtension == source.pathExtension else {
                    throw NoteError("图片名称无效。")
                }
                let target = dir.isEmpty ? name : dir + "/" + name
                let data = try Data(contentsOf: source, options: .mappedIfSafe)
                try publish(data, target)
                created.append((target, Folder.version(data)))
            }
            // Publish the note last. A changed source must not produce a stale copy.
            _ = try file.source()
            try publish(text, dest)
        } catch {
            for (path, version) in created.reversed() {
                if let url = try? resolve(path), let data = try? Data(contentsOf: url, options: .mappedIfSafe),
                   Folder.version(data) == version { unlink(url.path) }
            }
            for path in directories.reversed() {
                if let url = try? resolve(path) { rmdir(url.path) }
            }
            throw error
        }
    }

    func perform(_ request: Payload) throws -> Any {
        let path = request["path"] as? String ?? ""
        let action = request["action"] as? String
        switch action {
        case "list":
            return try list(path, hidden: request["hidden"] as? Bool ?? false)
        case "read":
            return try read(path)
        case "write":
            guard let text = request["text"] as? String, let version = request["version"] as? String else { break }
            return try write(path, text: text, version: version)
        case "writeImage":
            guard let version = request["version"] as? String, let encoded = request["image"] as? String,
                  let bytes = Data(base64Encoded: encoded), bytes.count <= Folder.imageLimit else {
                throw NoteError("无法保存图片，请检查格式和大小。")
            }
            return try replace(path, data: bytes, version: version, image: true)
        case "create":
            let url = try resolve(path, new: true)
            if request["dir"] as? Bool == true {
                try fm.createDirectory(at: url, withIntermediateDirectories: false)
            } else if let encoded = request["image"] as? String {
                guard Folder.images[url.pathExtension.lowercased()] != nil,
                      let data = Data(base64Encoded: encoded), data.count <= Folder.imageLimit else {
                    throw NoteError("请选择 24 MB 以内的常见图片。")
                }
                try data.write(to: url, options: .withoutOverwriting)
            } else {
                let data = Data((request["text"] as? String ?? "").utf8)
                guard data.count <= Folder.textLimit else { throw NoteError("文件超过 4 MB。") }
                try data.write(to: url, options: .withoutOverwriting)
            }
            return true
        case "rename":
            guard !path.isEmpty, let name = request["name"] as? String, !name.contains("/") else { break }
            let source = try resolve(path)
            if let version = request["version"] as? String {
                _ = try existingItem(path, directory: false, version: version)
            }
            let parent = (path as NSString).deletingLastPathComponent
            let to = try resolve(parent.isEmpty ? name : parent + "/" + name, new: true)
            try fm.moveItem(at: source, to: to)
            return true
        case "move", "duplicate", "trash":
            guard let dir = request["dir"] as? Bool else { break }
            let item = try existingItem(path, directory: dir, version: request["version"] as? String)
            if action == "trash" {
                do { try fm.trashItem(at: item, resultingItemURL: nil) }
                catch { throw NoteError("无法移到废纸篓，请检查文件权限和磁盘是否支持废纸篓。") }
                return true
            }
            guard let dest = request["destination"] as? String else { break }
            let target = try resolve(dest, new: true)
            if action == "duplicate" {
                guard !dir else { break }
                if let note = request["note"] as? CopiedNote {
                    let file = FileCopy(folder: self, path: path, version: request["version"] as? String, note: note)
                    try writeNoteCopy(file, to: dest, plan: request["plan"] as? NotePlan)
                } else {
                    try fm.copyItem(at: item, to: target)
                }
            } else {
                guard !dir || !dest.lowercased().hasPrefix(path.lowercased() + "/") else {
                    throw NoteError("不能移到自己的子文件夹中。")
                }
                try fm.moveItem(at: item, to: target)
            }
            return true
        default:
            break
        }
        throw NoteError("无法执行这项操作。")
    }
}
