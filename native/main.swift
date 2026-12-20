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
    private let defaults = UserDefaults.standard
    private let workspaces = Workspaces(defaults: .standard)
    private let updates = MacUpdates()
    private let resources = Bundle.main.resourceURL!

    func applicationDidFinishLaunching(_ notification: Notification) {
        menu()
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "znote")
        web = WKWebView(frame: .zero, configuration: cfg)
        web.navigationDelegate = self
        web.uiDelegate = self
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
        window.setFrameAutosaveName("Main")
        window.contentView = web
        window.delegate = self
        web.loadFileURL(resources.appendingPathComponent("web/index.html"),
                        allowingReadAccessTo: resources.appendingPathComponent("web"))
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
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
        let data = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask,
                              appropriateFor: nil, create: true).appendingPathComponent("Znote")
        let to = data.appendingPathComponent("我的笔记")
        if !fm.fileExists(atPath: to.path) {
            try fm.createDirectory(at: data, withIntermediateDirectories: true)
            try fm.copyItem(at: resources.appendingPathComponent("samples"), to: to)
        }
        return to
    }

    private func activate(_ location: URL) throws -> Payload {
        let opened = try Folder(location)
        _ = try opened.list("", hidden: false)
        folder = opened
        token = UUID().uuidString
        let isSample = opened.root.path == (try? sample().resolvingSymlinksInPath().standardizedFileURL.path)
        workspaces.remember(opened.root.path, sample: isSample)
        return ["name": opened.root.lastPathComponent, "id": opened.root.path, "workspaces": workspaces.paths,
                "token": token, "sample": isSample]
    }

    func userContentController(_ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage, replyHandler reply: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, web.url?.isFileURL == true,
              let req = message.body as? Payload, let action = req["action"] as? String else {
            reply(nil, "无法访问文件夹。")
            return
        }
        do {
            switch action {
            case "updateInfo":
                reply(["version": updates.current, "automatic": updates.enabled], nil)
            case "setUpdates":
                guard let enabled = req["enabled"] as? Bool else { throw NoteError("请选择更新设置。") }
                updates.setEnabled(enabled)
                reply(true, nil)
            case "checkUpdate", "downloadUpdate":
                updates.request(action, reply: reply)
            case "installUpdate":
                guard updates.ready, !closing else { throw NoteError("更新尚未就绪。") }
                updates.restart = true
                reply(true, nil)
                DispatchQueue.main.async { NSApp.terminate(nil) }
            case "start":
                ready = true
                if let path = defaults.string(forKey: "folder"),
                   let active = try? activate(URL(fileURLWithPath: path, isDirectory: true)) {
                    reply(active, nil)
                } else { reply(try activate(sample()), nil) }
            case "sample":
                reply(try activate(sample()), nil)
            case "workspace", "forget":
                guard req["token"] as? String == token, let path = req["path"] as? String else {
                    throw NoteError("已切换文件夹，请重新打开菜单。")
                }
                if action == "forget" {
                    reply(workspaces.forget(path), nil)
                } else {
                    let target = try workspaces.resolve(path)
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
