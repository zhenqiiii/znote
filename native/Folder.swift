import Foundation
import CryptoKit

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
        if path.isEmpty && !new { return root }
        let parts = path.components(separatedBy: "/")
        for (i, part) in parts.enumerated() {
            guard !part.isEmpty, part != ".", part != "..", !part.contains("\0") else {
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
        return children.map { child in
            let props = try? child.resourceValues(forKeys: keys)
            let name = child.lastPathComponent
            var entry: Payload = ["path": path.isEmpty ? name : path + "/" + name,
                                  "dir": props?.isDirectory == true && props?.isSymbolicLink != true]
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
            return ["kind": "image", "size": size,
                    "content": "data:image/" + mime + ";base64," + data.base64EncodedString()]
        }
        guard size <= Folder.textLimit else { return other }
        let data = try Data(contentsOf: url)
        let text = String(decoding: data, as: UTF8.self)
        guard !data.contains(0), data.elementsEqual(text.utf8) else { return other }
        return ["kind": "text", "size": size, "content": text, "version": Folder.version(data)]
    }

    func write(_ path: String, text: String, version: String) throws -> String {
        let url = try resolve(path)
        let data = Data(text.utf8)
        guard data.count <= Folder.textLimit else { throw NoteError("文件超过 4 MB，请缩短内容后保存。") }
        let attr = try fm.attributesOfItem(atPath: url.path)
        guard attr[.type] as? FileAttributeType == .typeRegular, fm.isWritableFile(atPath: url.path),
              attr[.referenceCount] as? Int == 1 else {
            throw NoteError("不能直接覆盖只读文件或硬链接，请另存副本。")
        }
        guard (attr[.size] as? Int ?? 0) <= Folder.textLimit,
              Folder.version(try Data(contentsOf: url)) == version else {
            throw NoteError("文件已被其他程序修改。为保留两份内容，已暂停保存。")
        }
        try data.write(to: url, options: .atomic)
        // Some volumes give the replacement file a new birth date. A volume that
        // cannot restore it must not turn a successful content write into a failure.
        if let created = attr[.creationDate] as? Date {
            try? fm.setAttributes([.creationDate: created], ofItemAtPath: url.path)
        }
        return Folder.version(data)
    }

    func perform(_ request: Payload) throws -> Any {
        let path = request["path"] as? String ?? ""
        switch request["action"] as? String {
        case "list":
            return try list(path, hidden: request["hidden"] as? Bool ?? false)
        case "read":
            return try read(path)
        case "write":
            guard let text = request["text"] as? String, let version = request["version"] as? String else { break }
            return try write(path, text: text, version: version)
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
            let parent = (path as NSString).deletingLastPathComponent
            let to = try resolve(parent.isEmpty ? name : parent + "/" + name, new: true)
            try fm.moveItem(at: source, to: to)
            return true
        default:
            break
        }
        throw NoteError("无法执行这项操作。")
    }
}
