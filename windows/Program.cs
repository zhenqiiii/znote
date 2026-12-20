using System.Diagnostics;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Znote;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        using var window = new MainWindow(args is ["--self-test"]);
        Application.Run(window);
        return window.ExitCode;
    }
}

internal sealed class MainWindow : Form
{
    private const string Origin = "https://znote.invalid/";
    private const string Home = Origin + "index.html";
    private static readonly Assembly Resources = typeof(MainWindow).Assembly;
    private const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    private readonly WebView2 web = new() { Dock = DockStyle.Fill };
    private readonly SemaphoreSlim disk = new(1, 1);
    private readonly string data;
    private readonly AppData config;
    private readonly WindowsUpdates updates;
    private readonly bool testing;
    private Folder? current;
    private string? currentId;
    private bool ready, closed;
    private TaskCompletionSource<bool>? pendingClose;
    public int ExitCode { get; private set; }

    public MainWindow(bool testing)
    {
        this.testing = testing;
        data = testing ? Directory.CreateTempSubdirectory("znote-check-").FullName
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Znote");
        config = new AppData(data);
        updates = new WindowsUpdates(config, testing);
        Text = "Znote";
        Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath!);
        MinimumSize = new Size(760, 520);
        var screen = Screen.PrimaryScreen?.WorkingArea.Size ?? new Size(1280, 800);
        Size = new Size(Math.Min(1350, screen.Width * 9 / 10), Math.Min(920, screen.Height * 9 / 10));
        StartPosition = FormStartPosition.CenterScreen;
        Controls.Add(web);
        Shown += Initialize;
        FormClosing += Finish;
        if (testing) ExitCode = 1;
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        // Paint the frame before WebView2 starts. The normal preferences request reports any read error.
        var dark = Application.SystemColorMode == SystemColorMode.Dark;
        try
        {
            var mode = config.Preferences.Theme;
            if (mode is "light" or "dark") dark = mode == "dark";
        }
        catch (Exception error) when (error is IOException or InvalidDataException or UnauthorizedAccessException) { }
        SetWindowTheme(dark);
    }

    private void SetWindowTheme(bool dark)
    {
        var value = dark ? 1 : 0;
        // Older Windows builds can decline the title bar hint. The editor still changes color.
        _ = DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref value, sizeof(int));
        BackColor = web.DefaultBackgroundColor = dark ? Color.FromArgb(27, 29, 32) : Color.White;
    }

    private async void Initialize(object? sender, EventArgs e)
    {
        try
        {
            Directory.CreateDirectory(data);
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(data, "WebView"));
            await web.EnsureCoreWebView2Async(environment);
            var core = web.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsWebMessageEnabled = true;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.NewWindowRequested += (_, args) => args.Handled = true;
            core.PermissionRequested += (_, args) => args.State = CoreWebView2PermissionState.Deny;
            core.NavigationStarting += (_, args) => args.Cancel = args.Uri != Home || ready;
            core.DownloadStarting += (_, args) => args.Cancel = true;
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (_, args) =>
            {
                var type = args.Request.Uri switch
                {
                    Home => "text/html",
                    Origin + "app.js" => "text/javascript",
                    Origin + "app.css" => "text/css",
                    _ => null
                };
                if (type == null)
                {
                    args.Response = environment.CreateWebResourceResponse(null, 404, "Not Found", "");
                    return;
                }
                var file = args.Request.Uri[Origin.Length..];
                var content = Resources.GetManifestResourceStream("web/" + file)
                    ?? throw new InvalidDataException("缺少界面文件 " + file);
                args.Response = environment.CreateWebResourceResponse(content, 200, "OK",
                    $"Content-Type: {type}; charset=utf-8\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff");
            };
            core.WebMessageReceived += Receive;
            core.DocumentTitleChanged += (_, _) => Text = core.DocumentTitle;
            if (testing) await SeedLegacySettings(core);
            core.Navigate(Home);
            if (testing) await SelfTest(core);
        }
        catch (Exception error)
        {
            if (!testing)
            {
                var reason = error is WebView2RuntimeNotFoundException
                    ? "请安装 Microsoft Edge WebView2 运行时后重新打开 Znote。"
                    : error.Message;
                MessageBox.Show(this, reason, "无法启动 Znote", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            else Console.Error.WriteLine(error);
            ExitCode = 1;
            closed = true;
            Close();
        }
    }

    private string SamplePath => config.Sample;

    private void SeedNotes()
    {
        if (Directory.Exists(SamplePath)) return;
        var staging = Directory.CreateDirectory(Path.Combine(data, "samples-" + Guid.NewGuid().ToString("N")));
        // Copy only the embedded examples, never merge them into a user's folder.
        foreach (var name in Resources.GetManifestResourceNames())
        {
            var key = name.Replace('\\', '/');
            if (!key.StartsWith("samples/", StringComparison.Ordinal)) continue;
            var path = Path.Combine(staging.FullName, key["samples/".Length..]);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            using var source = Resources.GetManifestResourceStream(name)!;
            using var destination = new FileStream(path, FileMode.CreateNew, FileAccess.Write);
            source.CopyTo(destination);
        }
        Directory.Move(staging.FullName, SamplePath);
    }

    private object Activate(string? selected, bool restore)
    {
        Folder? folder = null;
        if (restore)
        {
            try
            {
                if (config.Preferences.LastFolder is string last && !string.Equals(last, SamplePath, StringComparison.OrdinalIgnoreCase))
                    folder = new Folder(config.Resolve(last));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        if (selected != null) folder = new Folder(selected);
        if (folder == null)
        {
            SeedNotes();
            folder = new Folder(SamplePath);
        }
        var sample = string.Equals(folder.Root, SamplePath, StringComparison.OrdinalIgnoreCase);
        var (id, paths, state) = config.Remember(folder.Root, sample, restore);
        current = folder;
        currentId = id;
        return new { name = new DirectoryInfo(id).Name, id, token = folder.Token,
            sample, workspaces = paths, state };
    }

    private async Task<object?> Dispatch(Request message)
    {
        switch (message.Action)
        {
            case "darkTitleBar" when message.Enabled is bool dark:
                SetWindowTheme(dark);
                return true;
            case "updateInfo": return new { version = updates.Current, automatic = updates.Enabled };
            case "setUpdates" when message.Enabled is bool enabled:
                updates.SetEnabled(enabled);
                return true;
            case "checkUpdate":
            case "downloadUpdate":
                return await updates.Request(message.Action);
            case "installUpdate":
                if (!updates.Ready || pendingClose != null) throw new IOException("更新尚未就绪。");
                updates.Restart = true;
                BeginInvoke(Close);
                return true;
        }
        string? selected = null;
        if (message.Action == "pick")
        {
            using var picker = new FolderBrowserDialog { Description = "打开文件夹", UseDescriptionForTitle = true };
            if (picker.ShowDialog(this) != DialogResult.OK) return null;
            selected = picker.SelectedPath;
        }
        if (message.Action == "link")
        {
            if (!Uri.TryCreate(message.Url, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
                throw new IOException("只支持网页链接。");
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
            return true;
        }

        await disk.WaitAsync();
        try
        {
            if (message.Action == "preferences") return await Task.Run(config.Prepare);
            if (message.Action == "migrate" && message.Prefs != null && message.States != null)
                return await Task.Run(() => config.Migrate(message.Prefs, message.States));
            if (message.Action == "savePreferences" && message.Prefs != null)
            {
                await Task.Run(() => config.Update(s => s.Apply(message.Prefs)));
                return true;
            }
            if (message.Action is "start" or "pick" or "sample")
            {
                var result = await Task.Run(() => Activate(selected, message.Action == "start"));
                ready = true;
                return result;
            }
            var folder = current ?? throw new IOException("请先打开文件夹。");
            if (message.Token != folder.Token) throw new IOException("已切换文件夹。");
            if (message.Action == "saveWorkspace" && message.State is { } state && state.Path == currentId)
            {
                await Task.Run(() => config.SaveState(state));
                return true;
            }
            if (message.Action == "forget") return config.Forget(message.Path);
            if (message.Action == "workspace")
            {
                var path = config.Resolve(message.Path);
                try { return await Task.Run(() => Activate(path, false)); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                { throw new IOException("无法打开这个目录，请检查位置或访问权限。", e); }
            }
            if (message.Action == "copyPath")
            {
                Clipboard.SetText(folder.Resolve(message.Path));
                return true;
            }
            if (message.Action == "reveal")
            {
                var file = folder.Resolve(message.Path);
                Process.Start(new ProcessStartInfo("explorer.exe", "/select,\"" + file + "\"") { UseShellExecute = false });
                return true;
            }
            return await Task.Run(() => folder.Perform(message));
        }
        finally { disk.Release(); }
    }

    private async void Receive(object? sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        if (args.Source != Home) return;
        Request? request;
        try { request = JsonSerializer.Deserialize<Request>(args.WebMessageAsJson, JsonSerializerOptions.Web); }
        catch (JsonException) { return; }
        if (request == null) return;
        if (request.Action == "closed")
        {
            pendingClose?.TrySetResult(request.Saved);
            return;
        }

        // Leave WebView2's event callback before showing a native modal dialog.
        await Task.Yield();
        object? value = null;
        string? error = null;
        try { value = await Dispatch(request); }
        catch (Exception ex) { error = ex.Message; }
        if (!IsDisposed && !closed)
            web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { id = request.Id, value, error },
                JsonSerializerOptions.Web));
    }

    private async void Finish(object? sender, FormClosingEventArgs args)
    {
        if (closed || !ready) return;
        args.Cancel = true;
        if (pendingClose != null) return;
        pendingClose = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var pendingSaved = false;
        try
        {
            web.CoreWebView2.PostWebMessageAsJson("""{"command":"close"}""");
            pendingSaved = await pendingClose.Task.WaitAsync(TimeSpan.FromSeconds(15));
            closed = pendingSaved;
        }
        catch (Exception)
        {
            closed = testing || MessageBox.Show(this, "无法确认文件已保存，仍要退出吗？", "Znote",
                MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        }
        finally { pendingClose = null; }
        if (closed && pendingSaved)
        {
            try { updates.InstallIfNeeded(); }
            catch (Exception error)
            {
                MessageBox.Show(this, "更新失败，请确认程序所在目录可写。\n" + error.Message,
                    "Znote", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                if (updates.Restart) closed = false;
            }
        }
        updates.Restart = false;
        if (closed) BeginInvoke(Close);
    }

    // Only the disposable --self-test profile receives this v0.2.0 fixture.
    private async Task SeedLegacySettings(CoreWebView2 core)
    {
        File.WriteAllText(Path.Combine(data, "updates-disabled"), "");
        File.WriteAllText(Path.Combine(data, "last-folder.txt"), SamplePath);
        var offline = Path.Combine(data, "离线空间");
        File.WriteAllText(Path.Combine(data, "workspaces.json"), JsonSerializer.Serialize(new[] { offline }));
        await core.AddScriptToExecuteOnDocumentCreatedAsync($$"""
            localStorage.setItem('znote:zoom', '120');
            localStorage.setItem('znote:checkedUpdates', '1700000000000');
            localStorage.setItem('znote:stars:' + {{JsonSerializer.Serialize(SamplePath)}}, '[]');
            localStorage.setItem('znote:last:' + {{JsonSerializer.Serialize(offline)}}, JSON.stringify('测试.md'));
            """);
    }

    private async Task TestWorkspaceName(CoreWebView2 core)
    {
        var offline = config.Paths.Single();
        await core.ExecuteScriptAsync("document.querySelector('.vault-btn').click()");
        await core.ExecuteScriptAsync("document.querySelector('.workspace-rename').click()");
        await core.ExecuteScriptAsync("""
            (() => {
                const input = document.querySelector('dialog [aria-label="空间名称"]');
                input.value = '阅读计划';
                input.form.requestSubmit();
            })()
            """);
        for (var retry = 0; retry < 50; retry++)
        {
            await Task.Delay(100);
            if (await core.ExecuteScriptAsync("document.querySelector('dialog[open]') === null") != "true") continue;
            if (config.Preferences.WorkspaceNames?.GetValueOrDefault(offline) == "阅读计划"
                && config.Paths.Single() == offline && !Directory.Exists(offline)
                && config.State(offline).Last == "测试.md" && currentId == SamplePath) return;
            break;
        }
        throw new IOException("重命名笔记空间失败，或原目录绑定发生变化。");
    }

    private async Task TestTheme(CoreWebView2 core)
    {
        foreach (var mode in new[] { "dark", "light", "system" })
        {
            await core.ExecuteScriptAsync($"document.querySelector('.theme-picker input[value={mode}]').click()");
            var expected = mode == "system"
                ? "(matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')"
                : JsonSerializer.Serialize(mode);
            for (var i = 0; i < 60 && config.Preferences.Theme != mode; i++) await Task.Delay(25);
            if (config.Preferences.Theme != mode ||
                await core.ExecuteScriptAsync($"getComputedStyle(document.documentElement).colorScheme === {expected}") != "true")
                throw new IOException($"视觉模式未生效或未保存 ({mode})。");
        }
    }

    // Use real pointer events in the packaged WebView on the disposable sample tree.
    private static async Task Drag(CoreWebView2 core, JsonElement start, JsonElement end)
    {
        Task Mouse(string type, JsonElement point) => core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",
            JsonSerializer.Serialize(new { type, x = point.GetProperty("x"), y = point.GetProperty("y"),
                button = "left", buttons = type == "mouseReleased" ? 0 : 1, clickCount = 1 }));
        await Mouse("mousePressed", start);
        await Mouse("mouseMoved", end);
        await Mouse("mouseReleased", end);
    }

    private async Task TestDrag(CoreWebView2 core)
    {
        await core.ExecuteScriptAsync("document.querySelector('[aria-label=折叠全部]').click()");
        var pair = await core.ExecuteScriptAsync("""
            (() => {
                const rows = [...document.querySelectorAll('.root-files > div > .row > .file')];
                const file = rows.find(b => !b.hasAttribute('aria-expanded'));
                const folder = rows.filter(b => b.hasAttribute('aria-expanded')).at(-1);
                file.scrollIntoView({block:'center'});
                const point = b => {
                    const r = b.getBoundingClientRect();
                    return {name:b.title, x:r.x + r.width / 2, y:r.y + r.height / 2};
                };
                return [point(file), point(folder)];
            })()
            """);
        using var json = JsonDocument.Parse(pair);
        var file = json.RootElement[0];
        var folder = json.RootElement[1];
        var source = Path.Combine(SamplePath, file.GetProperty("name").GetString()!);
        var moved = Path.Combine(SamplePath, folder.GetProperty("name").GetString()!, Path.GetFileName(source));
        var original = File.ReadAllBytes(source);
        await Drag(core, file, folder);
        for (var retry = 0; retry < 50; retry++)
        {
            await Task.Delay(100);
            if (!File.Exists(moved)) continue;
            if (!File.Exists(source) && original.SequenceEqual(File.ReadAllBytes(moved))
                && await core.ExecuteScriptAsync("!document.querySelector('dialog[open], .move-badge')") == "true") return;
            break;
        }
        throw new IOException("拖动文件后未能在目标目录找到原始内容。");
    }

    private async Task TestImage(CoreWebView2 core)
    {
        await core.ExecuteScriptAsync("""
            (() => {
                const photo = document.querySelector('.ProseMirror img[src^="data:image"]');
                const bytes = Uint8Array.from(atob(photo.src.split(',')[1]), c => c.charCodeAt(0));
                const data = new DataTransfer();
                data.items.add(new File([bytes], '插图.jpg', { type: 'image/jpeg' }));
                const input = document.querySelector('input[type=file]');
                input.files = data.files;
                input.dispatchEvent(new Event('change', { bubbles: true }));
            })()
            """);
        for (var retry = 0; retry < 80; retry++)
        {
            await Task.Delay(100);
            var loaded = await core.ExecuteScriptAsync("""
                document.querySelector('.ProseMirror img[alt="插图.jpg"]')?.naturalWidth > 0
                """);
            if (loaded == "true" && File.Exists(Path.Combine(SamplePath, "旅行手记", "assets", "插图.jpg"))) return;
        }
        throw new IOException("未能在笔记旁的 assets 文件夹保存并显示图片。");
    }

    private static async Task TestImageResize(CoreWebView2 core)
    {
        var coordinates = await core.ExecuteScriptAsync("""
            (() => {
                const image = document.querySelector('.note-image img[alt="京都秋色"]');
                const grip = image.parentElement.querySelector('[data-resize-handle="right"]');
                grip.scrollIntoView({block: 'center'});
                const rect = grip.getBoundingClientRect();
                const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
                return [{x, y}, {x: x - 100, y}, image.width - 100];
            })()
            """);
        using var json = JsonDocument.Parse(coordinates);
        var points = json.RootElement;
        await Drag(core, points[0], points[1]);
        var width = await core.ExecuteScriptAsync("""
            document.querySelector('.note-image:not([data-size]) img[alt="京都秋色"]')?.width
            """);
        if (width != points[2].GetRawText()) throw new IOException("未能拖动图片右侧调整宽度。");
    }

    // Run the published executable on a Windows runner with an isolated data directory.
    private async Task SelfTest(CoreWebView2 core)
    {
        for (var i = 0; i < 120; ++i)
        {
            await Task.Delay(250);
            if (!ready) continue;
            var ok = await core.ExecuteScriptAsync("""
                document.querySelector('.ProseMirror h1')?.textContent === '京都散步计划'
                  && document.querySelector('.ProseMirror img')?.naturalWidth > 0
                  && document.querySelector('.row.current') !== null
                """);
            if (ok != "true") continue;
            var settingsOnDisk = config.Preferences;
            if (settingsOnDisk is not { StorageVersion: 1, AutomaticUpdates: false, Zoom: 120, CheckedUpdates: 1700000000000 }
                || config.State(SamplePath).Stars is not [] || config.State(config.Paths.Single()).Last != "测试.md"
                || await core.ExecuteScriptAsync("document.querySelector('.work')?.style.getPropertyValue('--scale')") != "\"1.2\"")
                throw new IOException("旧版设置或空间记录迁移失败。");
            await core.ExecuteScriptAsync("""
                document.querySelector('.ProseMirror').dispatchEvent(new KeyboardEvent('keydown',
                    { key: '+', ctrlKey: true, shiftKey: true, cancelable: true, bubbles: true }));
                document.querySelector('[aria-label="文件排序"]').click();
                """);
            var order = await core.ExecuteScriptAsync("""
                (() => {
                    const menu = document.querySelector('.file-order');
                    const choice = menu?.querySelector('[aria-label="创建时间 新到旧"]');
                    if (!choice || choice.disabled || menu.querySelectorAll('button').length !== 6) return false;
                    choice.click();
                    return document.querySelector('.work').style.getPropertyValue('--scale') === '1.3';
                })()
                """);
            if (order != "true") throw new IOException("文件排序或文档缩放异常。");
            await core.ExecuteScriptAsync("""
                document.querySelector('.side-bottom [aria-label="设置"]').click()
                """);
            var settings = await core.ExecuteScriptAsync("""
                (() => {
                    const page = document.querySelector('.settings-page');
                    const content = page?.querySelector('.settings-scroll');
                    if (!content || document.querySelector('dialog[open], .resize')
                        || document.querySelector('.sidebar')?.getClientRects().length
                        || page.querySelector('#attachment-path')?.value !== 'assets'
                        || document.querySelector('.work')?.getClientRects().length) return false;
                    const rect = page.getBoundingClientRect();
                    return rect.left >= 0 && rect.right <= innerWidth
                        && rect.top >= 0 && rect.bottom <= innerHeight
                        && content.scrollWidth <= content.clientWidth
                        && Array.from(page.querySelectorAll('button, select, input')).every(button => {
                            button.scrollIntoView({block: 'nearest'});
                            const {x, y, width, height} = button.getBoundingClientRect();
                            return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
                        });
                })()
                """);
            if (settings != "true") throw new IOException("设置页面超出窗口或选项被遮挡。");
            await TestTheme(core);
            var version = await core.ExecuteScriptAsync("""
                (() => {
                    const info = document.querySelector('.updates header small')?.textContent;
                    const off = document.querySelector('.updates .auto-update')?.ariaChecked === 'false';
                    document.querySelector('.settings-back')?.click();
                    return off ? info?.split('v').pop() : null;
                })()
                """);
            if (version != JsonSerializer.Serialize(updates.Current)) throw new IOException("软件更新设置或版本号异常。");
            await TestWorkspaceName(core);
            await TestDrag(core);
            updates.TestReplacement();
            var changed = await core.ExecuteScriptAsync("""
                (() => {
                    const h = document.querySelector('.ProseMirror h1');
                    const selection = getSelection();
                    h.parentNode.focus();
                    selection.collapse(h.firstChild, h.firstChild.length);
                    return document.execCommand('insertText', false, ' ZnoteCI');
                })()
                """);
            if (changed != "true") throw new IOException("编辑器未接受输入。");
            await Task.Delay(100);
            await TestImage(core);
            await TestImageResize(core);
            Close();
            return;
        }
        throw new IOException("未能加载示例目录、Markdown 或本地图片。");
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        updates.Dispose();
        if (testing)
        {
            var note = Path.Combine(SamplePath, "旅行手记", "京都散步计划.md");
            var content = File.Exists(note) ? File.ReadAllText(note) : "";
            if (content.Contains("京都散步计划 ZnoteCI") && content.Contains("(assets/插图.jpg)")
                && content.Contains("<img src=\"京都秋色.jpg\" alt=\"京都秋色\" width=\"")
                && config.Preferences.Zoom == 130 && config.State(SamplePath).Sort == "created-desc") ExitCode = 0;
        }
        base.OnFormClosed(e);
    }
}
