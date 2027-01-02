import AppKit
import WebKit

@MainActor final class App: NSObject, NSApplicationDelegate {
    let disk = DispatchQueue(label: "app.znote.disk", qos: .userInitiated)
    let data = AppData(directory: FileManager.default.urls(for: .applicationSupportDirectory,
        in: .userDomainMask)[0].appendingPathComponent("Znote", isDirectory: true))
    lazy var updates = MacUpdates(data: data)
    var windows: [NoteWindow] = []
    var clipboard: (file: Folder.FileCopy, change: Int)?
    private weak var dragTarget: NoteWindow?
    private var pendingFiles: [URL] = []
    private var terminating = false
    var active: NoteWindow? {
        windows.first { $0.window.isKeyWindow } ?? windows.first { $0.window.isMainWindow } ?? windows.last
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        menu()
        let first = NoteWindow(self)
        windows.append(first)
        first.show()
        first.open(pendingFiles)
        pendingFiles.removeAll()
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        if let active { active.open(urls) } else { pendingFiles.append(contentsOf: urls) }
    }

    func existing(_ url: URL, except owner: NoteWindow? = nil) -> NoteWindow? {
        let root = url.resolvingSymlinksInPath().standardizedFileURL
        let id = try? root.resourceValues(forKeys: [.fileResourceIdentifierKey]).fileResourceIdentifier
        return windows.first {
            guard $0 !== owner, let other = $0.folder?.root else { return false }
            if root.path == other.path { return true }
            guard let id, let otherID = try? other.resourceValues(forKeys: [.fileResourceIdentifierKey]).fileResourceIdentifier else { return false }
            return id.isEqual(otherID)
        }
    }

    func openWindow(_ url: URL? = nil) throws {
        if let url, let other = existing(url) {
            other.focus()
            return
        }
        let next = NoteWindow(self)
        if let url {
            next.starting = try next.activate(url)
        } else {
            next.starting = try next.blankWindow()
        }
        windows.append(next)
        next.show()
        if url != nil { refreshSpaces(except: next) }
    }

    // Route the pointer only to the frontmost Znote window under it. Each
    // window maps its own viewport fraction to CSS pixels at its own zoom.
    func drag(from source: NoteWindow, phase: String, file: Folder.FileCopy, x: Double, y: Double) {
        let origin = source.web!
        let position = CGPoint(x: x * origin.bounds.width, y: (origin.isFlipped ? y : 1 - y) * origin.bounds.height)
        let point = source.window.convertPoint(toScreen: origin.convert(position, to: nil))
        let number = NSWindow.windowNumber(at: point, belowWindowWithWindowNumber: 0)
        let target = phase == "leave" ? nil : windows.first {
            $0 !== source && $0.ready && $0.folder != nil && !$0.closing && $0.window.windowNumber == number
        }
        if target !== dragTarget { dragTarget?.send("fileDrag", [:]) }
        dragTarget = target
        guard let target else { return }
        let view = target.web!
        let local = view.convert(target.window.convertPoint(fromScreen: point), from: nil)
        guard view.bounds.contains(local) else {
            target.send("fileDrag", [:])
            return
        }
        let y = view.isFlipped ? local.y : view.bounds.height - local.y
        var details: Payload = ["x": local.x / view.bounds.width, "y": y / view.bounds.height]
        if phase == "drop" {
            let ticket = UUID().uuidString
            target.drop = (ticket, file)
            details["ticket"] = ticket
            dragTarget = nil
            if file.note != nil { target.focus() }
        }
        target.send("fileDrag", details)
    }

    func refreshSpaces(except source: NoteWindow) {
        guard windows.count > 1, let paths = try? data.paths else { return }
        let names = (try? data.settings.workspaceNames) ?? [:]
        for target in windows where target !== source && target.ready {
            target.send("spaces", ["workspaces": paths, "names": names])
        }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if windows.isEmpty { return .terminateNow }
        guard !terminating, !windows.contains(where: { $0.closing }) else { return .terminateCancel }
        terminating = true
        let pending = windows.filter { $0.ready }
        func save(_ index: Int) {
            guard index < pending.count else { finishUpdate(sender); return }
            let note = pending[index]
            note.saveForClose { ok in
                if ok { save(index + 1) }
                else {
                    note.focus()
                    self.cancelClosing(sender)
                }
            }
        }
        DispatchQueue.main.async { save(0) }
        return .terminateLater
    }

    private func menu() {
        let bar = NSMenu()
        func section(_ name: String) -> NSMenu {
            let m = NSMenu(title: name)
            let item = NSMenuItem()
            item.submenu = m
            bar.addItem(item)
            return m
        }
        let app = section("Znote")
        app.addItem(withTitle: "关于 Znote", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(withTitle: "设置…", action: #selector(command(_:)), keyEquivalent: ",").target = self
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 Znote", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出 Znote", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let file = section("文件")
        for (label, key) in [("新建笔记", "n"), ("新建标签页", "t"), ("新建窗口", "N"), ("关闭标签页", "w"), ("打开文件夹…", "o"), ("保存", "s"), ("搜索文件", "p"), ("文内查找", "f"), ("全文搜索", "F")] {
            let item = file.addItem(withTitle: label, action: #selector(command(_:)), keyEquivalent: key.lowercased())
            item.target = self
            item.representedObject = key
            if key == "F" || key == "N" { item.keyEquivalentModifierMask = [.command, .shift] }
        }
        file.addItem(.separator())
        file.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "")
        let edit = section("编辑")
        for (label, selector, key) in [("撤销","undo:","z"),("重做","redo:","Z"),("剪切","cut:","x"),
            ("拷贝","copy:","c"),("粘贴","paste:","v"),("全选","selectAll:","a")] {
            edit.addItem(withTitle: label, action: Selector(selector), keyEquivalent: key)
        }
        let view = section("视图")
        for (label, key) in [("放大", "+"), ("缩小", "-"), ("实际大小", "0")] {
            view.addItem(withTitle: label, action: #selector(command(_:)), keyEquivalent: key).target = self
        }
        // The unshifted key next to "-" should also zoom in on US keyboards.
        let alternate = view.addItem(withTitle: "放大", action: #selector(command(_:)), keyEquivalent: "=")
        alternate.target = self
        alternate.isHidden = true
        alternate.allowsKeyEquivalentWhenHidden = true
        let win = section("窗口")
        win.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = win
        NSApp.mainMenu = bar
    }

    @objc private func command(_ sender: NSMenuItem) {
        guard let web = active?.web else { return }
        web.stopWheel()
        web.callAsyncJavaScript("window.znoteCommand?.(key)", arguments: ["key": sender.representedObject as? String ?? sender.keyEquivalent],
                                in: nil, in: .page, completionHandler: nil)
    }

    private func cancelClosing(_ sender: NSApplication) {
        updates.restart = false
        terminating = false
        sender.reply(toApplicationShouldTerminate: false)
    }

    private func finishUpdate(_ sender: NSApplication) {
        if let active { try? data.update { $0.windowFrame = active.window.frameDescriptor } }
        let restart = updates.restart
        do {
            guard let swap = try updates.installIfNeeded() else {
                sender.reply(toApplicationShouldTerminate: true)
                return
            }
            if !restart {
                swap.finish()
                sender.reply(toApplicationShouldTerminate: true)
                return
            }
            let options = NSWorkspace.OpenConfiguration()
            options.createsNewApplicationInstance = true
            NSWorkspace.shared.openApplication(at: swap.target, configuration: options) { app, _ in
                DispatchQueue.main.async {
                    if app != nil {
                        swap.finish()
                        sender.reply(toApplicationShouldTerminate: true)
                    } else {
                        do { try swap.exchange(); swap.finish() }
                        catch { NSWorkspace.shared.activateFileViewerSelecting([swap.alternate]) }
                        self.showUpdateError("无法启动新版，请稍后重试。")
                        self.cancelClosing(sender)
                    }
                }
            }
        } catch {
            showUpdateError(error.localizedDescription)
            if restart { cancelClosing(sender) }
            else { sender.reply(toApplicationShouldTerminate: true) }
        }
    }

    private func showUpdateError(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "未能完成更新"
        alert.informativeText = message
        alert.runModal()
    }
}

@MainActor final class NoteWindow: NSObject, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    private unowned let owner: App
    private var disk: DispatchQueue { owner.disk }
    private var data: AppData { owner.data }
    private var updates: MacUpdates { owner.updates }
    var starting: Payload?
    var drop: (ticket: String, file: Folder.FileCopy)?
    init(_ owner: App) { self.owner = owner }

    private(set) var window: NSWindow!
    private(set) var web: NoteWebView!
    private(set) var folder: Folder?
    private var cloneLocation: (parent: URL, id: String)?
    private var watcher: FolderWatch?
    private let printing = PrintJob()
    private var notes = OpenNotes()
    private var pendingFiles: [URL] = []

    private var token = UUID().uuidString
    private(set) var closing = false
    private(set) var ready = false
    private let resources = Bundle.main.resourceURL!

    func show() {
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "znote")
        let view = NoteWebView(frame: .zero, configuration: cfg)
        view.openNotes = { [weak self] urls in self?.open(urls) }
        web = view
        web.navigationDelegate = self
        web.uiDelegate = self
        web.underPageBackgroundColor = .windowBackgroundColor
        web.allowsBackForwardNavigationGestures = false
        let area = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1240, height: 840)
        let size = NSSize(width: min(1350, area.width * 0.925), height: min(920, area.height * 0.93))
        window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        window.title = folder.map { $0.root.lastPathComponent + " · Znote" } ?? "Znote"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 740, height: 480)
        window.center()
        if let previous = owner.windows.dropLast().last {
            window.setFrame(previous.window.frame.offsetBy(dx: 26, dy: -26), display: false)
            window.setFrame(window.constrainFrameRect(window.frame, to: previous.window.screen), display: false)
        }
        window.contentView = web
        window.delegate = self
        applyTheme(try? data.settings.theme)
        web.loadFileURL(resources.appendingPathComponent("web/index.html"),
                        allowingReadAccessTo: resources.appendingPathComponent("web"))
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(resumeSync),
            name: NSWorkspace.didWakeNotification, object: nil)
    }

    @objc private func resumeSync() {
        web.evaluateJavaScript("window.dispatchEvent(new Event('znote:wake'))")
    }

    func focus() {
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
    }

    func send(_ event: String, _ detail: Payload) {
        web.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('znote:' + event,{detail}))",
            arguments: ["event":event, "detail":detail], in: nil, in: .page, completionHandler: nil)
    }

    func open(_ urls: [URL]) {
        guard ready else { pendingFiles.append(contentsOf: urls); return }
        let paths = notes.accept(urls)
        guard !paths.isEmpty else { return }
        web.stopWheel()
        web.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('znote:open',{detail:paths}))",
            arguments: ["paths": paths], in: nil, in: .page, completionHandler: nil)
        window.makeKeyAndOrderFront(nil)
    }

    private func applyZoom(_ zoom: Int?) {
        if let zoom, (70...180).contains(zoom) { web.pageZoom = Double(zoom) / 100 }
    }

    private func applyTheme(_ theme: String?) {
        switch theme {
        case "dark": window.appearance = NSAppearance(named: .darkAqua)
        case "light": window.appearance = NSAppearance(named: .aqua)
        default: window.appearance = nil
        }
    }

    private func sample() throws -> URL {
        let fm = FileManager.default
        let to = data.sample
        if !fm.fileExists(atPath: to.path) {
            try fm.copyItem(at: resources.appendingPathComponent("samples"), to: to)
        }
        return to
    }

    private func switchTo(_ url: URL) throws -> Any {
        if let other = owner.existing(url, except: self) {
            other.focus()
            return NSNull()
        }
        return try activate(url)
    }

    func blankWindow() throws -> Payload {
        ["blank": true, "id": "", "name": "", "sample": false, "token": token,
         "workspaces": try data.paths]
    }

    func activate(_ location: URL, restoring: Bool = false) throws -> Payload {
        let opened = try Folder(location)
        _ = try opened.list("", hidden: false)
        let isSample = opened.root.path == data.sample.resolvingSymlinksInPath().standardizedFileURL.path
        let state = try payload(data.state(opened.root.path))
        let paths = try data.remember(opened.root.path, sample: isSample, restoring: restoring)
        notes.restore(try data.settings.openFiles?[opened.root.path] ?? [])
        let sensitive = try? opened.root.resourceValues(forKeys: [.volumeSupportsCaseSensitiveNamesKey]).volumeSupportsCaseSensitiveNames
        folder = opened
        cloneLocation = nil
        drop = nil
        window?.title = opened.root.lastPathComponent + " · Znote"
        owner.refreshSpaces(except: self)
        token = UUID().uuidString
        watcher = FolderWatch(opened.root) { [weak self] in
            self?.web.evaluateJavaScript("window.dispatchEvent(new Event('znote:changed'))")
        }
        return ["name": opened.root.lastPathComponent, "id": opened.root.path, "workspaces": paths, "state": state,
                "token": token, "sample": isSample, "watching": watcher != nil, "insensitive": sensitive == false]
    }

    private func payload(_ value: some Encodable) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    }

    func userContentController(_ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage, replyHandler reply: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, web.url?.isFileURL == true,
              let req = message.body as? Payload, let action = req["action"] as? String else {
            reply(nil, "无法访问文件夹。")
            return
        }
        func decode<T: Decodable>(_ key: String) throws -> T {
            guard let value = req[key] else { throw NoteError("缺少配置数据。") }
            return try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: value))
        }
        do {
            switch action {
            case "noteViewport":
                let rects = req["rects"] as? [[Double]] ?? []
                web.noteViewports = rects.filter { $0.count == 4 }.map {
                    CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3])
                }
                reply(true, nil)
            case "preferences":
                let prefs = try data.prepare()
                applyZoom(prefs.zoom)
                if starting == nil, let frame = prefs.windowFrame { window.setFrame(from: frame) }
                reply(try payload(prefs), nil)
            case "migrate":
                let prefs = try data.migrate(decode("prefs"), decode("states"))
                applyZoom(prefs.zoom)
                reply(try payload(prefs), nil)
            case "savePreferences":
                let patch: Settings = try decode("prefs")
                try data.update { $0.apply(patch) }
                if patch.workspaceNames != nil { owner.refreshSpaces(except: self) }
                if let accent = patch.accent {
                    for target in owner.windows where target !== self {
                        target.send("accent", ["accent": accent])
                    }
                }
                applyZoom(patch.zoom)
                if let theme = patch.theme { applyTheme(theme) }
                reply(true, nil)
            case "saveWorkspace":
                let patch: WorkspaceState = try decode("state")
                guard req["token"] as? String == token, patch.path == folder?.root.path else {
                    throw NoteError("已切换笔记空间。")
                }
                if let tabs = patch.tabs {
                    let granted = tabs.filter { notes.paths.contains($0) }
                    let previous = try data.settings.openFiles?[patch.path] ?? []
                    if previous != granted {
                        try data.update { prefs in
                            var scopes = prefs.openFiles ?? [:]
                            scopes[patch.path] = granted.isEmpty ? nil : granted
                            prefs.openFiles = scopes
                        }
                    }
                }
                try data.saveState(patch)
                reply(true, nil)
            case "clone":
                guard let location = cloneLocation, req["token"] as? String == token,
                      req["path"] as? String == location.parent.path,
                      let sync = req["sync"] as? Payload else { throw NoteError("请重新选择保存位置。") }
                let settings = data.directory
                let request = try JSONSerialization.data(withJSONObject: sync)
                let cancel = sync["op"] as? String == "cancel"
                if cancel { cloneLocation = nil }
                DispatchQueue.global(qos: .utility).async {
                    do {
                        let result = try WorkspaceSync.run(request, root: location.parent, settings: settings,
                                                           cloneID: location.id)
                        DispatchQueue.main.async {
                            do {
                                if let error = result["error"] as? String { throw NoteError(error) }
                                guard !cancel else { reply(true, nil); return }
                                guard self.cloneLocation?.id == location.id else { throw NoteError("保存位置已改变。") }
                                if let target = result["destination"] as? String {
                                    reply(try self.switchTo(URL(fileURLWithPath: target, isDirectory: true)), nil)
                                } else { reply(result, nil) }
                            } catch { reply(nil, error.localizedDescription) }
                        }
                    } catch { DispatchQueue.main.async { reply(nil, error.localizedDescription) } }
                }
            case "sync":
                guard let opened = folder, req["token"] as? String == token,
                      let sync = req["sync"] as? Payload, let operation = sync["op"] as? String,
                      opened.root.path != data.sample.resolvingSymlinksInPath().standardizedFileURL.path else {
                    throw NoteError("请先打开需要同步的笔记空间。")
                }
                let settings = data.directory
                if operation == "status" && !FileManager.default.fileExists(atPath: settings.appendingPathComponent("sync").path) {
                    reply(Payload(), nil)
                    return
                }
                let request = try JSONSerialization.data(withJSONObject: sync)
                let queue = operation == "apply" ? disk : DispatchQueue.global(qos: .utility)
                queue.async {
                    do {
                        let result = try WorkspaceSync.run(request, root: opened.root, settings: settings)
                        DispatchQueue.main.async { reply(result, nil) }
                    } catch { DispatchQueue.main.async { reply(nil, error.localizedDescription) } }
                }
            case "updateInfo":
                reply(["version": updates.current, "automatic": updates.enabled], nil)
            case "setUpdates":
                guard let enabled = req["enabled"] as? Bool else { throw NoteError("请选择更新设置。") }
                try updates.setEnabled(enabled)
                reply(true, nil)
            case "checkUpdate", "downloadUpdate":
                updates.request(action, reply: reply)
            case "installUpdate":
                guard updates.ready, !updates.restart, !closing else { throw NoteError("更新尚未就绪。") }
                updates.scheduleRestart()
                reply(true, nil)
            case "pdf", "print":
                DispatchQueue.main.async {
                    do {
                        try self.printing.run(self.web, name: req["name"] as? String ?? "笔记.pdf", pdf: action == "pdf", reply: reply)
                    } catch { reply(nil, error.localizedDescription) }
                }
            case "start":
                let prefs = try data.settings
                var result: Payload
                if let starting {
                    result = starting
                    self.starting = nil
                } else if let path = prefs.lastFolder, let target = try? data.resolve(path),
                   let active = try? activate(target) {
                    result = active
                } else { result = try activate(sample(), restoring: true) }
                let paths = notes.accept(pendingFiles)
                pendingFiles = []
                result["opened"] = paths
                ready = true
                reply(result, nil)
            case "sample":
                reply(try switchTo(sample()), nil)
            case "workspace", "forget":
                guard req["token"] as? String == token, let path = req["path"] as? String else {
                    throw NoteError("已切换文件夹，请重新打开菜单。")
                }
                if action == "forget" {
                    guard !owner.windows.contains(where: { $0.folder?.root.path == path }) else {
                        throw NoteError("这个笔记空间仍在使用，请先关闭对应窗口。")
                    }
                    reply(try data.forget(path), nil)
                    owner.refreshSpaces(except: self)
                } else {
                    let target = try data.resolve(path)
                    do { reply(try switchTo(target), nil) }
                    catch { throw NoteError("无法打开这个目录，请检查位置或访问权限。") }
                }
            case "newWindow":
                guard req["token"] as? String == token else { throw NoteError("已切换笔记空间。") }
                if let path = req["path"] as? String, !path.isEmpty {
                    try owner.openWindow(data.resolve(path))
                } else {
                    try owner.openWindow()
                }
                reply(true, nil)
            case "pick", "clonePick":
                let picker = NSOpenPanel()
                picker.canChooseFiles = false
                picker.canChooseDirectories = true
                picker.canCreateDirectories = true
                picker.prompt = action == "clonePick" ? "选择位置" : "打开文件夹"
                if action == "clonePick" {
                    guard req["token"] as? String == token else { throw NoteError("已切换笔记空间。") }
                    picker.message = "选择保存位置，Znote 会在这里新建仓库文件夹。"
                }
                picker.beginSheetModal(for: window) { [self] response in
                    guard response == .OK, let url = picker.url else { reply(NSNull(), nil); return }
                    if action == "clonePick" {
                        let parent = url.resolvingSymlinksInPath().standardizedFileURL
                        cloneLocation = (parent, cloneLocation?.id ?? UUID().uuidString.replacingOccurrences(of: "-", with: ""))
                        reply(parent.path, nil)
                    } else {
                        do { reply(try switchTo(url), nil) }
                        catch { reply(nil, error.localizedDescription) }
                    }
                }
            case "drag":
                if let event = NSApp.currentEvent, event.type == .leftMouseDown {
                    if event.clickCount == 2 { window.zoom(nil) }
                    else { window.performDrag(with: event) }
                }
                reply(true, nil)
            case "link":
                guard let href = req["url"] as? String, let url = URL(string: href),
                      ["http","https"].contains(url.scheme?.lowercased() ?? "") else {
                    throw NoteError("只支持网页链接。")
                }
                reply(NSWorkspace.shared.open(url), nil)
            default:
                guard req["token"] as? String == token else {
                    throw NoteError("已切换文件夹，请重新打开文件。")
                }
                if action == "canPaste", folder != nil {
                    reply(owner.clipboard?.change == NSPasteboard.general.changeCount, nil)
                    return
                }
                if let opened = folder, action == "fileDrag" || action == "copyFile" {
                    let file = Folder.FileCopy(folder: opened, path: req["path"] as? String ?? "",
                                               version: req["version"] as? String,
                                               note: req["note"] == nil ? nil : try decode("note"))
                    if action == "fileDrag" {
                        owner.drag(from: self, phase: req["name"] as? String ?? "leave", file: file,
                                   x: req["x"] as? Double ?? 0, y: req["y"] as? Double ?? 0)
                        reply(true, nil)
                    } else {
                        let url = try file.source()
                        let board = NSPasteboard.general
                        board.clearContents()
                        guard board.writeObjects([url as NSURL]) else { throw NoteError("无法复制文件。") }
                        owner.clipboard = (file, board.changeCount)
                        reply(true, nil)
                    }
                    return
                }
                if let opened = folder, action == "pasteFile" {
                    let file: Folder.FileCopy
                    if let ticket = req["name"] as? String {
                        guard let transfer = drop, transfer.ticket == ticket else { throw NoteError("请重新拖动文件。") }
                        let choice = req["choice"] as? String
                        if choice == "cancel" {
                            drop = nil
                            reply(NSNull(), nil)
                            return
                        }
                        var selected = transfer.file
                        if choice == "noteOnly" { selected.note = nil }
                        file = selected
                    } else {
                        guard let clipboard = owner.clipboard, clipboard.change == NSPasteboard.general.changeCount
                            else { throw NoteError("请先在 Znote 中复制文件。") }
                        file = clipboard.file
                    }
                    // Let the receiving window resolve its attachment settings
                    // and reserve names before consuming a one-use drop.
                    if let note = file.note, req["plan"] == nil {
                        reply(try payload(note), nil)
                        return
                    }
                    let plan: Folder.NotePlan? = req["plan"] == nil ? nil : try decode("plan")
                    if req["name"] != nil { drop = nil }
                    let dir = req["path"] as? String ?? ""
                    disk.async {
                        do {
                            let saved = try opened.paste(file, into: dir, plan: plan)
                            DispatchQueue.main.async { reply(saved, nil) }
                        } catch { DispatchQueue.main.async { reply(nil, error.localizedDescription) } }
                    }
                    return
                }
                if action == "copyImage" {
                    guard let encoded = req["image"] as? String, let bytes = Data(base64Encoded: encoded),
                          let picture = NSImage(data: bytes) else { throw NoteError("无法读取图片。") }
                    NSPasteboard.general.clearContents()
                    guard NSPasteboard.general.writeObjects([picture]) else { throw NoteError("无法复制图片。") }
                    reply(true, nil)
                    return
                }
                if let path = req["path"] as? String, path.hasPrefix("/") {
                    let allowed = notes
                    if ["writeImage", "copyPath", "reveal"].contains(action), let name = req["name"] as? String {
                        _ = try notes.resolve(path)
                        let image = URL(fileURLWithPath: name)
                        guard name.hasPrefix("/"), !name.hasPrefix("//"),
                              Folder.images[image.pathExtension.lowercased()] != nil else {
                            throw NoteError("图片路径无效。")
                        }
                        let directory = try Folder(image.deletingLastPathComponent())
                        let target = try directory.resolve(image.lastPathComponent)
                        if action == "reveal" {
                            NSWorkspace.shared.activateFileViewerSelecting([target])
                            reply(true, nil)
                        } else if action == "copyPath" {
                            NSPasteboard.general.clearContents()
                            reply(NSPasteboard.general.setString(target.path, forType: .string), nil)
                        } else {
                            // Opening a standalone note only grants write access to the note itself.
                            let alert = NSAlert()
                            alert.messageText = "允许修改笔记空间外的原图吗？"
                            alert.informativeText = target.path
                            alert.addButton(withTitle: "保存原图")
                            alert.addButton(withTitle: "取消")
                            guard alert.runModal() == .alertFirstButtonReturn else { throw NoteError("已取消保存。") }
                            let edit = req.merging(["path": image.lastPathComponent]) { _, new in new }
                            disk.async {
                                do {
                                    let result = try directory.perform(edit)
                                    DispatchQueue.main.async { reply(result, nil) }
                                } catch { DispatchQueue.main.async { reply(nil, error.localizedDescription) } }
                            }
                        }
                    } else if action == "rename", let name = req["name"] as? String,
                              let version = req["version"] as? String {
                        disk.async {
                            do {
                                let next = try allowed.rename(path, to: name, version: version)
                                DispatchQueue.main.async {
                                    self.notes.didRename(path, to: next)
                                    reply(true, nil)
                                }
                            } catch { DispatchQueue.main.async { reply(nil, error.localizedDescription) } }
                        }
                    } else if action == "reveal" {
                        NSWorkspace.shared.activateFileViewerSelecting([try notes.resolve(path)])
                        reply(true, nil)
                    } else {
                        disk.async {
                            do {
                                let result = try allowed.perform(req)
                                DispatchQueue.main.async { reply(result, nil) }
                            } catch { DispatchQueue.main.async { reply(nil, error.localizedDescription) } }
                        }
                    }
                    return
                }
                guard let opened = folder else { throw NoteError("请先打开文件夹。") }
                if action == "copyPath" {
                    let target = try opened.resolve(req["path"] as? String ?? "")
                    NSPasteboard.general.clearContents()
                    guard NSPasteboard.general.setString(target.path, forType: .string) else {
                        throw NoteError("无法复制路径，请重试。")
                    }
                    reply(true, nil)
                    return
                }
                if action == "reveal" {
                    let target = try opened.resolve(req["path"] as? String ?? "")
                    NSWorkspace.shared.activateFileViewerSelecting([target])
                    reply(true, nil)
                    return
                }
                var prepared = req
                if action == "duplicate", req["note"] != nil {
                    prepared["note"] = try decode("note") as Folder.CopiedNote
                    prepared["plan"] = try decode("plan") as Folder.NotePlan
                }
                let request = prepared
                disk.async {
                    do {
                        let result = try opened.perform(request)
                        DispatchQueue.main.async { reply(result, nil) }
                    } catch {
                        DispatchQueue.main.async { reply(nil, error.localizedDescription) }
                    }
                }
            }
        } catch { reply(nil, error.localizedDescription) }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard frame.isMainFrame else { completionHandler(nil); return }
        let picker = NSOpenPanel()
        picker.allowedContentTypes = [.image]
        picker.beginSheetModal(for: window) { result in completionHandler(result == .OK ? picker.urls : nil) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url, let frame = navigationAction.targetFrame else {
            decisionHandler(.cancel)
            return
        }
        let pages = frame.isMainFrame ? ["index.html"] : ["interactive.html", "mermaid.html"]
        let bundled = url.isFileURL && pages.contains { file in
            url.standardizedFileURL.path == resources.appendingPathComponent("web/" + file).standardizedFileURL.path
        }
        let address = url.absoluteString.prefix { $0 != "#" }
        let embedded = !frame.isMainFrame && (address == "about:srcdoc" || address == "about:blank")
        decisionHandler(bundled || embedded ? .allow : .cancel)
    }

    func windowDidResignKey(_ notification: Notification) { web.stopWheel() }


    func saveForClose(_ completion: @escaping (Bool) -> Void) {
        guard ready else { completion(true); return }
        closing = true
        web.stopWheel()
        web.callAsyncJavaScript("return await window.znoteClose?.() ?? true", arguments: [:], in: nil, in: .page) { result in
            self.closing = false
            switch result {
            case .success(let value): completion(value as? Bool == true)
            case .failure:
                let alert = NSAlert()
                alert.messageText = "未能确认更改已保存，仍要关闭吗？"
                alert.addButton(withTitle: "取消")
                alert.addButton(withTitle: "关闭")
                completion(alert.runModal() == .alertSecondButtonReturn)
            }
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard !closing else { return false }
        if owner.windows.count == 1 { NSApp.terminate(nil) }
        else {
            saveForClose { ok in
                if ok { sender.close() }
            }
        }
        return false
    }

    func windowWillClose(_ notification: Notification) {
        watcher = nil
        ready = false
        web.stopWheel()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "znote", contentWorld: .page)
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        owner.windows.removeAll { $0 === self }
        if folder != nil, let root = owner.active?.folder?.root { try? data.update { $0.lastFolder = root.path } }
    }
}

let app = NSApplication.shared
let delegate = MainActor.assumeIsolated { App() }
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
