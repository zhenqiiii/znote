import AppKit
import WebKit
import CoreServices

// Only a Finder open event or a file drag can grant write access outside a workspace.
struct OpenNotes {
    private(set) var paths = Set<String>()

    static func canOpen(_ url: URL) -> Bool {
        url.isFileURL && ["md", "markdown", "mdown", "html", "htm"].contains(url.pathExtension.lowercased())
    }

    mutating func restore(_ saved: [String]) {
        paths.formUnion(saved.filter { $0.hasPrefix("/") && Self.canOpen(URL(fileURLWithPath: $0)) })
    }

    mutating func accept(_ urls: [URL]) -> [String] {
        urls.filter(Self.canOpen).compactMap { url in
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

    // A title edit can only change the name of the opened file within its own directory.
    func rename(_ path: String, to name: String, version: String) throws -> String {
        let url = try resolve(path)
        guard Self.canOpen(url), !name.contains("/"), !name.contains("\\"),
              (name as NSString).pathExtension == url.pathExtension else {
            throw NoteError("请保留笔记所在的目录和扩展名。")
        }
        let folder = try Folder(url.deletingLastPathComponent())
        _ = try folder.perform(["action": "rename", "path": url.lastPathComponent, "name": name, "version": version])
        return URL(fileURLWithPath: path).deletingLastPathComponent().appendingPathComponent(name).path
    }

    mutating func didRename(_ path: String, to next: String) {
        if paths.remove(path) != nil { paths.insert(next) }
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
        case "readHtmlAsset":
            guard ["html", "htm"].contains(url.pathExtension.lowercased()),
                  let path = request["name"] as? String else { break }
            let ext = (path as NSString).pathExtension.lowercased()
            guard Folder.images[ext] != nil || ["css", "js", "mjs", "svg"].contains(ext) else { break }
            return try folder.read(path)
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
    var noteViewports: [CGRect] = [] { didSet { if oldValue != noteViewports { stopWheel() } } }
    private var motion = WheelMotion()
    private var frames: CADisplayLink?
    private var wheelPoint = CGPoint.zero

    private func overNote(_ event: NSEvent) -> Bool {
        let p = convert(event.locationInWindow, from: nil)
        let y = isFlipped ? p.y : bounds.height - p.y
        let point = CGPoint(x: p.x / pageZoom, y: y / pageZoom)
        return noteViewports.contains { $0.contains(point) }
    }

    override func scrollWheel(with event: NSEvent) {
        guard WheelMotion.accepts(event, reduceMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion),
              overNote(event), let screen = NSScreen.screens.first else {
            stopWheel()
            super.scrollWheel(with: event)
            return
        }

        // The local event below has no window. Give WebKit the same window
        // coordinates as the original wheel event, with Core Graphics' Y axis.
        wheelPoint = CGPoint(x: event.locationInWindow.x, y: screen.frame.height - event.locationInWindow.y)
        motion.add(lines: event.scrollingDeltaY, at: CACurrentMediaTime())
        if frames == nil {
            let link = displayLink(target: self, selector: #selector(scrollFrame(_:)))
            frames = link
            link.add(to: .main, forMode: .common)
        }
    }

    @objc private func scrollFrame(_ link: CADisplayLink) {
        let points = motion.advance(to: link.targetTimestamp)
        if points != 0, let wheel = CGEvent(scrollWheelEvent2Source: nil, units: .pixel,
                                           wheelCount: 1, wheel1: points, wheel2: 0, wheel3: 0) {
            wheel.location = wheelPoint
            wheel.timestamp = DispatchTime.now().uptimeNanoseconds
            wheel.flags = []
            wheel.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
            // Deliver only to this web view. WebKit still performs the scrolling.
            if let part = NSEvent(cgEvent: wheel) { super.scrollWheel(with: part) }
        }
        if motion.isEmpty { stopWheel() }
    }

    func stopWheel() {
        guard frames != nil else { return }
        frames?.invalidate()
        frames = nil
        motion = WheelMotion()
    }

    override func mouseDown(with event: NSEvent) {
        stopWheel()
        super.mouseDown(with: event)
    }

    override func keyDown(with event: NSEvent) {
        stopWheel()
        super.keyDown(with: event)
    }

    override func viewWillMove(toWindow newWindow: NSWindow?) {
        stopWheel()
        super.viewWillMove(toWindow: newWindow)
    }

    private func notes(_ sender: NSDraggingInfo) -> [URL] {
        let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self],
            options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        return urls.filter(OpenNotes.canOpen)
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
        guard let watch = FSEventStreamCreate(nil, { _, info, count, raw, _, _ in
            let paths = raw.assumingMemoryBound(to: UnsafePointer<CChar>.self)
            guard (0..<count).contains(where: {
                !String(cString: paths[$0]).lowercased().split(separator: "/").contains(".git")
            }) else { return }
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
