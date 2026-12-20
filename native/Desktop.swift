import AppKit
import WebKit
import CoreServices

// Only a Finder open event or a file drag can grant write access outside a workspace.
struct OpenNotes {
    private(set) var paths = Set<String>()

    static func isNote(_ url: URL) -> Bool {
        url.isFileURL && ["md", "markdown", "mdown"].contains(url.pathExtension.lowercased())
    }

    mutating func restore(_ saved: [String]) {
        paths.formUnion(saved.filter { $0.hasPrefix("/") && Self.isNote(URL(fileURLWithPath: $0)) })
    }

    mutating func accept(_ urls: [URL]) -> [String] {
        urls.filter(Self.isNote).compactMap { url in
            let path = url.standardizedFileURL.path
            guard (try? FileManager.default.attributesOfItem(atPath: path)[.type] as? FileAttributeType) == .typeRegular
                else { return nil }
            paths.insert(path)
            return path
        }
    }

    func resolve(_ path: String) throws -> URL {
        guard paths.contains(path) else { throw NoteError("请从访达打开这个文件。") }
        let url = URL(fileURLWithPath: path)
        return try Folder(url.deletingLastPathComponent()).resolve(url.lastPathComponent)
    }

    func perform(_ request: Payload) throws -> Any {
        let url = try resolve(request["path"] as? String ?? "")
        let folder = try Folder(url.deletingLastPathComponent())
        switch request["action"] as? String {
        case "read": return try folder.read(url.lastPathComponent)
        case "write":
            if let text = request["text"] as? String, let version = request["version"] as? String {
                return try folder.write(url.lastPathComponent, text: text, version: version)
            }
        case "readImage":
            if let path = request["name"] as? String, path.hasPrefix("/"), !path.hasPrefix("//") {
                let image = URL(fileURLWithPath: path)
                guard Folder.images[image.pathExtension.lowercased()] != nil else { break }
                let result = try Folder(image.deletingLastPathComponent()).read(image.lastPathComponent)
                if result["kind"] as? String == "image" { return result }
            }
        default: break
        }
        throw NoteError("请先打开文件所在的文件夹。")
    }
}

@MainActor final class NoteWebView: WKWebView {
    var openNotes: (([URL]) -> Void)?

    private func notes(_ sender: NSDraggingInfo) -> [URL] {
        let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self],
            options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        return urls.filter(OpenNotes.isNote)
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        notes(sender).isEmpty ? super.draggingEntered(sender) : .copy
    }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        notes(sender).isEmpty ? super.draggingUpdated(sender) : .copy
    }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        !notes(sender).isEmpty || super.prepareForDragOperation(sender)
    }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let urls = notes(sender)
        if urls.isEmpty { return super.performDragOperation(sender) }
        openNotes?(urls)
        return true
    }
}

final class FolderWatch {
    private var stream: FSEventStreamRef?
    private let changed: () -> Void

    init?(_ url: URL, changed: @escaping () -> Void) {
        self.changed = changed
        var context = FSEventStreamContext(version: 0, info: Unmanaged.passUnretained(self).toOpaque(),
                                           retain: nil, release: nil, copyDescription: nil)
        guard let watch = FSEventStreamCreate(nil, { _, info, _, _, _, _ in
            if let info { Unmanaged<FolderWatch>.fromOpaque(info).takeUnretainedValue().changed() }
        }, &context, [url.path] as CFArray, FSEventStreamEventId(kFSEventStreamEventIdSinceNow),
            0.25, FSEventStreamCreateFlags(kFSEventStreamCreateFlagFileEvents)) else { return nil }
        FSEventStreamSetDispatchQueue(watch, .main)
        guard FSEventStreamStart(watch) else {
            FSEventStreamInvalidate(watch)
            FSEventStreamRelease(watch)
            return nil
        }
        stream = watch
    }
    deinit {
        if let stream {
            FSEventStreamStop(stream)
            FSEventStreamInvalidate(stream)
            FSEventStreamRelease(stream)
        }
    }
}

@MainActor final class PrintJob: NSObject {
    private let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".pdf")
    private var destination: URL?
    private var complete: ((Any?, String?) -> Void)?

    func run(_ web: WKWebView, name: String, pdf: Bool, reply: @escaping (Any?,String?) -> Void) throws {
        guard let window = web.window else { throw NoteError("找不到打印窗口。") }
        guard complete == nil else { throw NoteError("请等待上一次打印完成。") }

        let info = NSPrintInfo.shared.copy() as! NSPrintInfo
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.isVerticallyCentered = false
        info.topMargin = 40
        info.bottomMargin = 40
        info.leftMargin = 40
        info.rightMargin = 40
        if pdf {
            let panel = NSSavePanel()
            panel.allowedContentTypes = [.pdf]
            panel.nameFieldStringValue = name
            panel.canCreateDirectories = true
            guard panel.runModal() == .OK, let url = panel.url else { reply(false,nil); return }
            guard url.pathExtension.lowercased() == "pdf" else { throw NoteError("请选择 PDF 文件。") }
            destination = url
            info.jobDisposition = .save
            info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = temp
        }
        let op = web.printOperation(with: info)
        op.showsPrintPanel = !pdf
        op.showsProgressPanel = !pdf
        op.jobTitle = (name as NSString).deletingPathExtension
        // WebKit calculates page ranges asynchronously. Keep the main run loop available.
        op.canSpawnSeparateThread = true
        complete = reply
        op.runModal(for: window, delegate: self, didRun: #selector(finished(_:success:context:)), contextInfo: nil)
    }

    @objc private func finished(_ operation: NSPrintOperation, success: Bool, context: UnsafeMutableRawPointer?) {
        defer {
            try? FileManager.default.removeItem(at: temp)
            complete = nil
            destination = nil
        }
        do {
            if let destination {
                guard success, let data = try? Data(contentsOf: temp), data.starts(with: Data("%PDF-".utf8)) else {
                    throw NoteError("无法生成 PDF，请重试。")
                }
                try data.write(to: destination, options: .atomic)
            }
            complete?(success,nil)
        } catch { complete?(nil,error.localizedDescription) }
    }
}
