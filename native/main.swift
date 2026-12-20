import AppKit
import WebKit

@MainActor final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    private var window: NSWindow!
    private var web: WKWebView!
    private var folder: Folder?
    private var token = ""
    private var closing = false
    private var ready = false
    private let disk = DispatchQueue(label: "app.znote.disk", qos: .userInitiated)
    private let data = AppData(directory: FileManager.default.urls(for: .applicationSupportDirectory,
        in: .userDomainMask)[0].appendingPathComponent("Znote", isDirectory: true))
    private lazy var updates = MacUpdates(data: data)
    private let resources = Bundle.main.resourceURL!

    func applicationDidFinishLaunching(_ notification: Notification) {
        menu()
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "znote")
        web = WKWebView(frame: .zero, configuration: cfg)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.underPageBackgroundColor = .windowBackgroundColor
        web.allowsBackForwardNavigationGestures = false
        let area = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1240, height: 840)
        let size = NSSize(width: min(1350, area.width * 0.925), height: min(920, area.height * 0.93))
        window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        window.title = "Znote"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 740, height: 480)
        window.center()
        window.contentView = web
        window.delegate = self
        applyTheme(try? data.settings.theme)
        web.loadFileURL(resources.appendingPathComponent("web/index.html"),
                        allowingReadAccessTo: resources.appendingPathComponent("web"))
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func applyTheme(_ theme: String?) {
        switch theme {
        case "dark": window.appearance = NSAppearance(named: .darkAqua)
        case "light": window.appearance = NSAppearance(named: .aqua)
        default: window.appearance = nil
        }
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
        for (label, key) in [("新建笔记", "n"), ("打开文件夹…", "o"), ("保存", "s"), ("搜索文件", "p")] {
            file.addItem(withTitle: label, action: #selector(command(_:)), keyEquivalent: key).target = self
        }
        file.addItem(.separator())
        file.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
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
        web.callAsyncJavaScript("window.znoteCommand?.(key)", arguments: ["key": sender.keyEquivalent],
                                in: nil, in: .page, completionHandler: nil)
    }

    private func sample() throws -> URL {
        let fm = FileManager.default
        let to = data.sample
        if !fm.fileExists(atPath: to.path) {
            try fm.copyItem(at: resources.appendingPathComponent("samples"), to: to)
        }
        return to
    }

    private func activate(_ location: URL, restoring: Bool = false) throws -> Payload {
        let opened = try Folder(location)
        _ = try opened.list("", hidden: false)
        let isSample = opened.root.path == data.sample.resolvingSymlinksInPath().standardizedFileURL.path
        let state = try payload(data.state(opened.root.path))
        let paths = try data.remember(opened.root.path, sample: isSample, restoring: restoring)
        folder = opened
        token = UUID().uuidString
        return ["name": opened.root.lastPathComponent, "id": opened.root.path, "workspaces": paths, "state": state,
                "token": token, "sample": isSample]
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
            case "preferences":
                let prefs = try data.prepare()
                if let frame = prefs.windowFrame { window.setFrame(from: frame) }
                reply(try payload(prefs), nil)
            case "migrate":
                reply(try payload(data.migrate(decode("prefs"), decode("states"))), nil)
            case "savePreferences":
                let patch: Settings = try decode("prefs")
                try data.update { $0.apply(patch) }
                if let theme = patch.theme { applyTheme(theme) }
                reply(true, nil)
            case "saveWorkspace":
                let patch: WorkspaceState = try decode("state")
                guard req["token"] as? String == token, patch.path == folder?.root.path else {
                    throw NoteError("已切换笔记空间。")
                }
                try data.saveState(patch)
                reply(true, nil)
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
            case "start":
                ready = true
                if let path = try data.settings.lastFolder, let target = try? data.resolve(path),
                   let active = try? activate(target) {
                    reply(active, nil)
                } else { reply(try activate(sample(), restoring: true), nil) }
            case "sample":
                reply(try activate(sample()), nil)
            case "workspace", "forget":
                guard req["token"] as? String == token, let path = req["path"] as? String else {
                    throw NoteError("已切换文件夹，请重新打开菜单。")
                }
                if action == "forget" {
                    reply(try data.forget(path), nil)
                } else {
                    let target = try data.resolve(path)
                    do { reply(try activate(target), nil) }
                    catch { throw NoteError("无法打开这个目录，请检查位置或访问权限。") }
                }
            case "pick":
                let picker = NSOpenPanel()
                picker.canChooseFiles = false
                picker.canChooseDirectories = true
                picker.canCreateDirectories = true
                picker.prompt = "打开文件夹"
                guard picker.runModal() == .OK, let url = picker.url else { reply(NSNull(), nil); return }
                reply(try activate(url), nil)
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
                guard let opened = folder, req["token"] as? String == token else {
                    throw NoteError("已切换文件夹，请重新打开文件。")
                }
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
                disk.async {
                    do {
                        let result = try opened.perform(req)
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
        let picker = NSOpenPanel()
        picker.allowedContentTypes = [.image]
        picker.beginSheetModal(for: window) { result in completionHandler(result == .OK ? picker.urls : nil) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        let allowed = url?.isFileURL == true && url?.standardizedFileURL.path == resources.appendingPathComponent("web/index.html").standardizedFileURL.path
        decisionHandler(allowed && navigationAction.targetFrame?.isMainFrame == true ? .allow : .cancel)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        NSApp.terminate(nil)
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if !ready { return .terminateNow }
        if !closing {
            closing = true
            web.callAsyncJavaScript("return await window.znoteClose?.() ?? true", arguments: [:], in: nil, in: .page) { result in
                switch result {
                case .success(let value):
                    if value as? Bool == true { self.finishUpdate(sender) }
                    else { self.cancelClosing(sender) }
                case .failure:
                    self.updates.restart = false
                    self.closing = false
                    let alert = NSAlert()
                    alert.messageText = "未能确认更改已保存，仍要退出吗？"
                    alert.addButton(withTitle: "取消")
                    alert.addButton(withTitle: "退出")
                    sender.reply(toApplicationShouldTerminate: alert.runModal() == .alertSecondButtonReturn)
                }
            }
        }
        return .terminateLater
    }

    private func cancelClosing(_ sender: NSApplication) {
        updates.restart = false
        closing = false
        sender.reply(toApplicationShouldTerminate: false)
    }

    private func finishUpdate(_ sender: NSApplication) {
        try? data.update { $0.windowFrame = window.frameDescriptor }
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

let app = NSApplication.shared
let delegate = MainActor.assumeIsolated { App() }
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
