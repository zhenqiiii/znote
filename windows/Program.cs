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
        var testing = args is ["--self-test"];
        if (testing) Console.OutputEncoding = System.Text.Encoding.UTF8;
        if (!testing) OpenNotes.Register();
        var desktop = new Desktop(testing);
        desktop.Run(args);
        return desktop.ExitCode;
    }
}

internal sealed class MainWindow : Form
{
    private const string Origin = "https://znote.invalid/";
    private const string Home = Origin + "index.html";
    private const string Interactive = Origin + "interactive.html";
    private const string Mermaid = Origin + "mermaid.html";
    private static readonly Assembly Resources = typeof(MainWindow).Assembly;
    private const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    private readonly WebView2 web = new() { Dock = DockStyle.Fill };
    private static readonly SemaphoreSlim disk = new(1, 1);
    private static IEnumerable<MainWindow> Windows => Application.OpenForms.OfType<MainWindow>();
    private static (Folder.FileCopy File, uint Sequence)? clipboard;
    private static MainWindow? dragTarget;
    private (string Ticket, Folder.FileCopy File)? drop;
    private string? starting;
    private readonly bool startBlank;
    private readonly string windowToken = Guid.NewGuid().ToString("N");
    private string ActiveToken => current?.Token ?? windowToken;
    [DllImport("user32.dll")]
    private static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr child, uint flags);
    private readonly string data;
    private readonly AppData config;
    private readonly WindowsUpdates updates;
    private readonly bool testing;
    private Folder? current;
    private (string Parent, string Id)? cloneLocation;
    private string? currentId;
    private bool ready, closed, testsPassed;
    private readonly OpenNotes notes = new();
    private readonly List<string> pendingFiles;
    private FileSystemWatcher? watcher;
    private int changePending;

    private TaskCompletionSource<bool>? pendingClose;
    public int ExitCode { get; private set; }

    public MainWindow(bool testing, IEnumerable<string> files, MainWindow? previous = null, string? selected = null)
    {
        pendingFiles = [.. files];
        this.testing = testing;
        starting = selected;
        startBlank = previous != null && selected == null;
        data = previous?.data ?? (testing ? Directory.CreateTempSubdirectory("znote-check-").FullName
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Znote"));
        config = previous?.config ?? new AppData(data);
        updates = previous?.updates ?? new WindowsUpdates(config, testing);
        Text = "Znote";
        Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath!);
        MinimumSize = new Size(760, 520);
        var screen = Screen.PrimaryScreen?.WorkingArea.Size ?? new Size(1280, 800);
        Size = new Size(Math.Min(1350, screen.Width * 9 / 10), Math.Min(920, screen.Height * 9 / 10));
        StartPosition = FormStartPosition.CenterScreen;
        if (previous != null)
        {
            StartPosition = FormStartPosition.Manual;
            var area = Screen.FromControl(previous).WorkingArea;
            Size = previous.Size;
            Location = new Point(Math.Max(area.Left, Math.Min(area.Right - Width, previous.Left + 28)),
                Math.Max(area.Top, Math.Min(area.Bottom - Height, previous.Top + 28)));
        }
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

    protected override void WndProc(ref Message m)
    {
        base.WndProc(ref m);
        // WM_POWERBROADCAST / PBT_APMRESUMEAUTOMATIC
        if (m.Msg == 0x218 && m.WParam == 0x12 && ready && !closed)
            web.CoreWebView2.PostWebMessageAsJson("""{"command":"wake"}""");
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
            core.FrameNavigationStarting += (_, args) =>
                args.Cancel = args.Uri.Split('#')[0] is not ("about:srcdoc" or "about:blank" or Interactive or Mermaid);
            core.DownloadStarting += (_, args) => args.Cancel = true;
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (_, args) =>
            {
                var type = args.Request.Uri switch
                {
                    Home or Interactive or Mermaid => "text/html",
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
            var runTests = testing && !startBlank && starting == null;
            if (runTests) await SeedLegacySettings(core);
            core.Navigate(Home);
            if (runTests) await SelfTest(core);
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
            else
            {
                Console.Error.WriteLine(error);
                testsPassed = false;
            }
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

    public void BringForward()
    {
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
    }

    private static MainWindow? Existing(string path) => Windows.FirstOrDefault(w =>
        string.Equals(w.currentId ?? w.starting, path, StringComparison.OrdinalIgnoreCase));

    private void Send(string command, object detail)
    {
        if (ready && !closed && !IsDisposed)
            web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { command, detail }));
    }

    private void RefreshSpaces()
    {
        if (!Windows.Any(w => w != this)) return;
        var detail = new { workspaces = config.Paths, names = config.Preferences.WorkspaceNames ?? [] };
        foreach (var other in Windows.Where(w => w != this)) other.Send("spaces", detail);
    }

    private void DragFile(Request message, Folder.FileCopy file)
    {
        var phase = message.Name;
        var point = web.PointToScreen(new Point((int)Math.Round(message.X * web.ClientSize.Width),
            (int)Math.Round(message.Y * web.ClientSize.Height)));
        var handle = GetAncestor(WindowFromPoint(point), 2); // GA_ROOT
        var target = phase == "leave" ? null : Windows.FirstOrDefault(w =>
            w != this && w.ready && w.current != null && !w.closed && w.pendingClose == null && w.Handle == handle);
        if (target != dragTarget) dragTarget?.Send("fileDrag", new { });
        dragTarget = target;
        if (target == null) return;
        var local = target.web.PointToClient(point);
        if (!target.web.ClientRectangle.Contains(local))
        {
            target.Send("fileDrag", new { });
            return;
        }
        string? ticket = null;
        if (phase == "drop")
        {
            ticket = Guid.NewGuid().ToString("N");
            target.drop = (ticket, file);
            dragTarget = null;
            if (file.Note != null) target.BringForward();
        }
        target.Send("fileDrag", new { x = (double)local.X / target.web.ClientSize.Width,
            y = (double)local.Y / target.web.ClientSize.Height, ticket });
    }

    public void OpenFiles(IEnumerable<string> files)
    {
        if (!ready) { pendingFiles.AddRange(files); return; }
        var paths = notes.Accept(files);
        if (paths.Length == 0) return;
        web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { command = "open", paths }));
    }

    private void Changed(object sender, EventArgs e)
    {
        if (e is FileSystemEventArgs file && file.Name?.Split(Path.DirectorySeparatorChar)
            .Any(part => part.Equals(".git", StringComparison.OrdinalIgnoreCase)) == true) return;
        if (IsDisposed || closed || Interlocked.Exchange(ref changePending, 1) != 0) return;
        try
        {
            BeginInvoke(() =>
            {
                Interlocked.Exchange(ref changePending, 0);
                if (ready && !closed && !IsDisposed)
                    web.CoreWebView2.PostWebMessageAsJson("""{"command":"changed"}""");
            });
        }
        catch (InvalidOperationException) { Interlocked.Exchange(ref changePending, 0); }
    }

    private bool Watch(string path)
    {
        watcher?.Dispose();
        try
        {
            watcher = new FileSystemWatcher(path) { IncludeSubdirectories = true,
                NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite | NotifyFilters.Size };
            watcher.Changed += Changed;
            watcher.Created += Changed;
            watcher.Deleted += Changed;
            watcher.Renamed += Changed;
            watcher.Error += Changed;
            watcher.EnableRaisingEvents = true;
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException)
        { return false; }
    }

    private object Activate(string? selected, bool restore, string[]? opened = null)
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
        if (config.Preferences.OpenFiles?.TryGetValue(id, out var files) == true)
            notes.Restore(files);
        current = folder;
        cloneLocation = null;
        currentId = id;
        return new { name = new DirectoryInfo(id).Name, id, token = folder.Token,
            sample, workspaces = paths, state, watching = Watch(folder.Root), insensitive = true, opened };
    }

    private Settings ApplyZoom(Settings prefs)
    {
        if (prefs.Zoom is >= 70 and <= 180) web.ZoomFactor = prefs.Zoom.Value / 100.0;
        return prefs;
    }

    private async Task<object?> Dispatch(Request message)
    {
        switch (message.Action)
        {
            case "newWindow" when message.Path == "":
                if (message.Token != ActiveToken) throw new IOException("已切换笔记空间。");
                new MainWindow(testing, [], this).Show();
                return true;
            case "clonePick":
            {
                if (ActiveToken != message.Token) throw new IOException("已切换笔记空间。");
                using var picker = new FolderBrowserDialog {
                    Description = "选择保存位置，Znote 会在这里新建仓库文件夹。", UseDescriptionForTitle = true
                };
                if (picker.ShowDialog(this) != DialogResult.OK) return null;
                cloneLocation = (picker.SelectedPath, cloneLocation?.Id ?? Guid.NewGuid().ToString("N"));
                return picker.SelectedPath;
            }
            case "clone" when message.Sync is JsonElement clone:
            {
                if (ActiveToken != message.Token || cloneLocation is not { } location ||
                    message.Path != location.Parent) throw new IOException("请重新选择保存位置。");
                var cancel = clone.GetProperty("op").GetString() == "cancel";
                if (cancel) cloneLocation = null;
                var result = await Task.Run(() => WorkspaceSync.Run(clone, location.Parent, data, location.Id));
                if (result.TryGetProperty("error", out var error)) throw new IOException(error.GetString());
                if (cancel) return true;
                if (cloneLocation != location) throw new IOException("保存位置已改变。");
                if (!result.TryGetProperty("destination", out var dest)) return result;
                var path = dest.GetString() ?? throw new IOException("无法打开克隆的文件夹。");
                await disk.WaitAsync();
                try
                {
                    if (ActiveToken != message.Token) throw new IOException("已切换笔记空间。");
                    var opened = await Task.Run(() => Activate(path, false));
                    drop = null;
                    RefreshSpaces();
                    return opened;
                }
                finally { disk.Release(); }
            }
            case "sync" when message.Sync is JsonElement sync:
            {
                var active = current;
                if (active == null || active.Token != message.Token ||
                    string.Equals(active.Root, SamplePath, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("请先打开需要同步的笔记空间。");
                var op = sync.GetProperty("op").GetString();
                if (op == "status" && !Directory.Exists(Path.Combine(data, "sync"))) return new { };
                // Only applying an approved local change set shares the file queue.
                if (op == "apply") await disk.WaitAsync();
                try
                {
                    if (current != active) throw new IOException("已切换笔记空间。");
                    return await Task.Run(() => WorkspaceSync.Run(sync, active.Root, data));
                }
                finally { if (op == "apply") disk.Release(); }
            }
            case "pdf":
            case "print":
                return await OpenNotes.Print(web.CoreWebView2, this, message,
                    testing ? Path.Combine(data, "test.pdf") : null);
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
                if (Windows.Any(w => w != this)) throw new IOException("请先保存并关闭其他笔记窗口，再重启更新。");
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
            if (message.Action == "preferences") return ApplyZoom(await Task.Run(config.Prepare));
            if (message.Action == "migrate" && message.Prefs != null && message.States != null)
                return ApplyZoom(await Task.Run(() => config.Migrate(message.Prefs, message.States)));
            if (message.Action == "savePreferences" && message.Prefs != null)
            {
                await Task.Run(() => config.Update(s => s.Apply(message.Prefs)));
                ApplyZoom(message.Prefs);
                if (message.Prefs.WorkspaceNames != null) RefreshSpaces();
                if (message.Prefs.Accent is { } accent)
                    foreach (var other in Windows.Where(w => w != this)) other.Send("accent", new { accent });
                return true;
            }
            if (message.Action is "newWindow" or "workspace" or "pick" or "sample")
            {
                if (message.Action is "newWindow" or "workspace" && ActiveToken != message.Token)
                    throw new IOException("已切换文件夹。");
                selected ??= message.Action == "sample" ? SamplePath : config.Resolve(message.Path);
                var existing = Existing(selected);
                if (existing != null && (existing != this || message.Action == "newWindow"))
                {
                    existing.BringForward();
                    return null;
                }
                if (message.Action == "newWindow")
                {
                    var target = await Task.Run(() => new Folder(selected));
                    var next = new MainWindow(testing, [], this, target.Root);
                    next.Show();
                    return true;
                }
                if (message.Action == "sample") selected = null;
            }
            if (message.Action is "start" or "pick" or "sample")
            {
                string[]? opened = null;
                if (message.Action == "start")
                {
                    selected = starting;
                    opened = notes.Accept(pendingFiles);
                    pendingFiles.Clear();
                    if (startBlank)
                    {
                        var workspaces = config.Paths;
                        ready = true;
                        return new { blank = true, name = "", id = "", token = ActiveToken, sample = false,
                            workspaces, insensitive = true, opened };
                    }
                }
                var result = await Task.Run(() => Activate(selected, message.Action == "start" && selected == null, opened));
                starting = null;
                drop = null;
                ready = true;
                RefreshSpaces();
                if (pendingFiles.Count > 0) BeginInvoke(() => { OpenFiles(pendingFiles); pendingFiles.Clear(); });
                return result;
            }
            var folder = current;
            if (message.Token != ActiveToken) throw new IOException("已切换文件夹。");
            if (folder != null && message.Action == "saveWorkspace" && message.State is { } state && state.Path == currentId)
            {
                var granted = state.Tabs?.Where(notes.Contains).ToArray();
                await Task.Run(() =>
                {
                    if (granted != null && (granted.Length > 0 || config.Preferences.OpenFiles?.ContainsKey(state.Path) == true))
                        config.Update(settings =>
                        {
                            var scopes = settings.OpenFiles ?? [];
                            if (granted.Length > 0) scopes[state.Path] = granted;
                            else scopes.Remove(state.Path);
                            return settings with { OpenFiles = scopes };
                        });
                    config.SaveState(state);
                });
                return true;
            }
            if (message.Action == "forget")
            {
                if (Existing(message.Path) != null) throw new IOException("这个笔记空间仍在使用，请先关闭对应窗口。");
                var paths = config.Forget(message.Path);
                RefreshSpaces();
                return paths;
            }
            if (message.Action == "workspace")
            {
                try
                {
                    var result = await Task.Run(() => Activate(selected, false));
                    drop = null;
                    RefreshSpaces();
                    return result;
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                { throw new IOException("无法打开这个目录，请检查位置或访问权限。", e); }
            }
            if (message.Action == "canPaste") return folder != null && clipboard?.Sequence == GetClipboardSequenceNumber();
            if (folder != null && message.Action is "copyFile" or "fileDrag")
            {
                var file = new Folder.FileCopy(folder, message.Path, message.Version, message.Note);
                if (message.Action == "fileDrag") DragFile(message, file);
                else
                {
                    var path = await Task.Run(file.Source);
                    Clipboard.SetFileDropList(new System.Collections.Specialized.StringCollection { path });
                    clipboard = (file, GetClipboardSequenceNumber());
                }
                return true;
            }
            if (folder != null && message.Action == "pasteFile")
            {
                Folder.FileCopy transferFile;
                if (message.Name != null)
                {
                    if (drop is not { } transfer || transfer.Ticket != message.Name)
                        throw new IOException("请重新拖动文件。");
                    transferFile = transfer.File;
                    if (message.Choice == "cancel") { drop = null; return null; }
                    if (message.Choice == "noteOnly") transferFile = transferFile with { Note = null };
                }
                else if (clipboard is { } saved && saved.Sequence == GetClipboardSequenceNumber()) transferFile = saved.File;
                else throw new IOException("请先在 Znote 中复制文件。");
                if (transferFile.Note != null && message.Plan == null) return transferFile.Note;
                if (message.Name != null) drop = null;
                return await Task.Run(() => folder.Paste(transferFile, message.Path, message.Plan));
            }
            if (message.Action == "copyImage" && message.Image != null)
            {
                using var stream = new MemoryStream(Convert.FromBase64String(message.Image));
                using var picture = new Bitmap(stream);
                Clipboard.SetImage(picture);
                return true;
            }
            if (Path.IsPathFullyQualified(message.Path) && message.Name is string image &&
                message.Action is "writeImage" or "copyPath" or "reveal")
            {
                notes.Resolve(message.Path);
                if (!Path.IsPathFullyQualified(image) || image.StartsWith("//") || image.Contains('\\') || !Folder.IsImage(image))
                    throw new IOException("图片路径无效。");
                folder = new Folder(Path.GetDirectoryName(image)!);
                message = message with { Path = Path.GetFileName(image), Token = folder.Token };
                var target = folder.Resolve(message.Path);
                if (message.Action == "writeImage" && MessageBox.Show(this,
                    "允许修改笔记空间外的原图吗？\n" + target, "Znote", MessageBoxButtons.OKCancel,
                    MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK)
                    throw new IOException("已取消保存。");
            }
            if (message.Action == "reveal")
            {
                var file = Path.IsPathFullyQualified(message.Path) ? notes.Resolve(message.Path)
                    : folder?.Resolve(message.Path) ?? throw new IOException("请先打开文件夹。");
                Process.Start(new ProcessStartInfo("explorer.exe", "/select,\"" + file + "\"") { UseShellExecute = false });
                return true;
            }
            if (Path.IsPathFullyQualified(message.Path))
                return notes.Perform(message);
            if (folder == null) throw new IOException("请先打开文件夹。");
            if (message.Action == "copyPath")
            {
                Clipboard.SetText(folder.Resolve(message.Path));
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
        if (request.Action == "drop")
        {
            var paths = args.AdditionalObjects?.OfType<CoreWebView2File>().Select(file => file.Path).ToArray();
            if (paths != null) BeginInvoke(() => OpenFiles(paths));
            return;
        }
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
        if (closed && pendingSaved && !Windows.Any(w => w != this && !w.closed))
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
                const file = rows.find(b => b.title === '备忘.txt');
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

    private async Task TestDocuments(CoreWebView2 core)
    {
        async Task WaitFor(string expression)
        {
            for (var attempt = 0; attempt < 100; ++attempt)
            {
                if (await core.ExecuteScriptAsync(expression) == "true") return;
                await Task.Delay(80);
            }
            var message = await core.ExecuteScriptAsync("document.querySelector('.problem,.toast')?.textContent");
            throw new IOException($"检查失败 {expression}，界面提示 {message}");
        }
        if (Math.Abs(web.ZoomFactor - 1.3) > 0.01) throw new IOException("整窗缩放未生效。");
        async Task Context(string selector, string label)
        {
            await core.ExecuteScriptAsync($$"""
                document.querySelector({{JsonSerializer.Serialize(selector)}}).dispatchEvent(new MouseEvent(
                    'contextmenu',{bubbles:true,cancelable:true,button:2,clientX:280,clientY:110}))
                """);
            var button = $"[...document.querySelectorAll('.menu button')].find(b=>b.textContent==={JsonSerializer.Serialize(label)})";
            await WaitFor($"!!{button}");
            await core.ExecuteScriptAsync($"{button}.click()");
        }
        var picture = Path.Combine(SamplePath, "旅行手记", "京都秋色.jpg");
        var previous = File.ReadAllBytes(picture);
        await Context(".note-image img[alt='京都秋色']", "编辑图片");
        await WaitFor("document.querySelector('dialog canvas')?.width>document.querySelector('dialog canvas')?.height");
        await core.ExecuteScriptAsync("document.querySelector('dialog [aria-label=顺时针旋转]').click()");
        await WaitFor("document.querySelector('dialog canvas').width<document.querySelector('dialog canvas').height");
        await core.ExecuteScriptAsync("document.querySelector('dialog .primary').click()");
        await WaitFor("!document.querySelector('dialog') && document.querySelector('.note-image img[alt=京都秋色]').naturalHeight>1000");
        if (File.ReadAllBytes(picture).SequenceEqual(previous)) throw new IOException("图片没有保存到原文件。");
        var extra = Path.Combine(data, "Only.md");
        File.Copy(Path.Combine(SamplePath, "旅行手记", "京都秋色.jpg"), Path.Combine(data, "image.jpg"));
        File.WriteAllText(extra, "# Standalone\n\n![image](image.jpg)\n\nTest text");
        OpenFiles([extra]);
        await WaitFor("document.querySelector('.ProseMirror h1')?.textContent==='Standalone' && document.querySelector('.ProseMirror img')?.naturalWidth>0");
        if (config.Paths.Length != 1) throw new IOException("打开单文件不应添加笔记空间。");
        await core.ExecuteScriptAsync("document.querySelector('.note-title').select()");
        await core.CallDevToolsProtocolMethodAsync("Input.insertText", """{"text":"独立笔记"}""");
        await core.ExecuteScriptAsync("window.znoteCommand('s')");
        await WaitFor("document.querySelector('.current-crumb b')?.textContent==='独立笔记.md' && !document.querySelector('.busy')");
        if (File.Exists(extra) || File.ReadAllText(Path.Combine(data, "独立笔记.md")) != "# Standalone\n\n![image](image.jpg)\n\nTest text")
            throw new IOException("单独打开的笔记改名后内容发生了变化。");
        await Context(".tab.selected", "向右分屏");
        await WaitFor("document.querySelectorAll('.pane .ProseMirror').length===2 && !!document.querySelector('.divider.x')");
        using var divider = JsonDocument.Parse(await core.ExecuteScriptAsync("""
            (() => {
                const r = document.querySelector('.divider.x').getBoundingClientRect();
                const x = r.left + r.width / 2, y = r.top + r.height / 2;
                return [{x, y}, {x: x - 30, y}];
            })()
            """));
        await Drag(core, divider.RootElement[0], divider.RootElement[1]);
        await WaitFor("Number(document.querySelector('.divider.x')?.ariaValueNow) < 50");
        await Context(".pane.focused .tab.selected", "合并全部分屏");
        await WaitFor("document.querySelectorAll('.pane').length===1 && document.querySelector('.ProseMirror h1')?.textContent==='Standalone'");
        await core.ExecuteScriptAsync("window.znoteCommand('f')");
        await WaitFor("!!document.querySelector('.find input')");
        await core.ExecuteScriptAsync("""
            (() => {
                const input = document.querySelector('.find input');
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Test');
                input.dispatchEvent(new Event('input',{bubbles:true}));
            })()
            """);
        await WaitFor("document.querySelector('.find small')?.textContent==='1 / 1'");
        await core.ExecuteScriptAsync("document.querySelector('[aria-label=关闭查找]').click();document.querySelector('[aria-label=更多操作]').click()");
        await WaitFor("!!document.querySelector('.menu')");
        await core.ExecuteScriptAsync("[...document.querySelectorAll('.menu button')].find(b=>b.textContent.includes('PDF')).click()");
        await WaitFor("!document.querySelector('.busy')");
        var pdf = Path.Combine(data, "test.pdf");
        if (!File.Exists(pdf) || !File.ReadAllBytes(pdf).AsSpan().StartsWith("%PDF-"u8))
            throw new IOException("未生成单文件 PDF。");
        await core.ExecuteScriptAsync("window.znoteCommand('w')");
        await WaitFor("document.querySelectorAll('[role=tab]').length===1 && document.querySelector('.ProseMirror h1')?.textContent.includes('ZnoteCI')");

        var longNote = Path.Combine(data, "Long.md");
        var original = "# 长笔记\n\n" + string.Concat(Enumerable.Repeat("阅读段落，包含**重点**。\n\n", 500))
            + "|左|右|\n|---|---|\n" + string.Concat(Enumerable.Range(1, 80).Select(i => $"|左{i}|右{i}|\n"));
        File.WriteAllText(longNote, original);
        OpenFiles([longNote]);
        await WaitFor("document.querySelectorAll('.ProseMirror p strong').length===500 && !document.querySelector('.busy')");
        async Task Wheel(int distance)
        {
            var point = await core.ExecuteScriptAsync($$"""
                (() => {
                    const r = document.querySelector('.area.rich').getBoundingClientRect();
                    return {type:'mouseWheel', x:r.x+r.width/2, y:r.y+r.height/2, deltaX:0, deltaY:{{distance}}};
                })()
                """);
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", point);
        }
        await Wheel(240);
        await WaitFor("document.querySelector('.area.rich').scrollTop>100");
        await Wheel(-480);
        await WaitFor("document.querySelector('.area.rich').scrollTop<1");
        await core.ExecuteScriptAsync("document.querySelector('.area.rich').scrollTop=2800");
        await WaitFor("Math.abs(document.querySelector('.area.rich').scrollTop-2800)<2");
        await core.ExecuteScriptAsync("window.znoteCommand('prev')");
        await WaitFor("document.querySelector('.ProseMirror h1')?.textContent.includes('ZnoteCI') && !document.querySelector('.busy')");
        await core.ExecuteScriptAsync("window.znoteCommand('next')");
        await WaitFor("document.querySelector('.ProseMirror h1')?.textContent==='长笔记' && Math.abs(document.querySelector('.area.rich').scrollTop-2800)<2");
        using var margins = JsonDocument.Parse(await core.ExecuteScriptAsync("""
            (() => {
                const area = document.querySelector('.area.rich');
                const row = area.querySelector('table').rows[40];
                row.scrollIntoView({block:'center'});
                const box = area.getBoundingClientRect(), r = row.getBoundingClientRect();
                const y = r.top + r.height / 2;
                return {scroll: area.scrollTop, points: [{x:box.left + 12,y}, {x:box.right - 22,y}]};
            })()
            """));
        var scroll = margins.RootElement.GetProperty("scroll").GetRawText();
        for (var column = 0; column < 2; ++column)
        {
            var point = margins.RootElement.GetProperty("points")[column];
            await Drag(core, point, point);
            await WaitFor($"document.querySelector('.area.rich table').rows[40].cells[{column}].contains(getSelection().focusNode)"
                + $" && Math.abs(document.querySelector('.area.rich').scrollTop - {scroll}) < 2");
        }
        await core.ExecuteScriptAsync("window.znoteCommand('w')");
        await WaitFor("document.querySelectorAll('[role=tab]').length===1 && !document.querySelector('.busy')");
        if (File.ReadAllText(longNote) != original) throw new IOException("滚动和切换标签不应改写笔记。");

        File.WriteAllText(Path.Combine(SamplePath, "changed.md"), "new");
        await WaitFor("!!document.querySelector('.root-files [title=\"changed.md\"]')");

        await core.ExecuteScriptAsync("window.znoteCommand('n')");
        await WaitFor("document.querySelector('.note-title:focus')?.value==='未命名' && !!document.querySelector('.ProseMirror p')");
        await core.CallDevToolsProtocolMethodAsync("Input.insertText", """{"text":"lec3"}""");
        await WaitFor("document.querySelector('.note-title')?.value==='lec3'");
        async Task Press(string key, string code, int windowsVirtualKeyCode, int modifiers = 0)
        {
            foreach (var type in new[] { "rawKeyDown", "keyUp" })
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                    JsonSerializer.Serialize(new { type, key, code, windowsVirtualKeyCode, modifiers }));
        }
        await Press("Enter", "Enter", 13);
        await WaitFor("!!document.querySelector('.ProseMirror:focus p')");
        await core.CallDevToolsProtocolMethodAsync("Input.insertText", """{"text":"#"}""");
        await core.CallDevToolsProtocolMethodAsync("Input.insertText", """{"text":" "}""");
        await core.CallDevToolsProtocolMethodAsync("Input.insertText", """{"text":"章节"}""");
        await WaitFor("document.querySelector('.ProseMirror h1')?.textContent==='章节'");
        var hover = await core.ExecuteScriptAsync("""
            (() => {
                const r = document.querySelector('.ProseMirror h1').getBoundingClientRect();
                return {type: 'mouseMoved', x: r.left + 15, y: r.top + r.height / 2};
            })()
            """);
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", hover);
        await WaitFor("getComputedStyle(document.querySelector('.ProseMirror h1'), '::before').content.includes('H1')");
        await Press("Enter", "Enter", 13);
        await WaitFor("!!document.querySelector('.ProseMirror h1 + p')");
        await core.CallDevToolsProtocolMethodAsync("Input.insertText", """{"text":"》"}""");
        await WaitFor("!!document.querySelector('.ProseMirror blockquote p')");
        await core.CallDevToolsProtocolMethodAsync("Input.insertText", """{"text":" "}""");
        await core.CallDevToolsProtocolMethodAsync("Input.insertText", """{"text":"正文"}""");
        await WaitFor("document.querySelector('.ProseMirror blockquote p')?.textContent==='正文'");
        await core.ExecuteScriptAsync("window.znoteCommand('s')");
        await WaitFor("document.querySelector('.current-crumb b')?.textContent==='lec3.md' && !document.querySelector('.busy')");
        var titleLarger = await core.ExecuteScriptAsync("""
            (() => {
                const size = selector => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize);
                return size('.note-title') > size('.ProseMirror p') && size('.ProseMirror h1') > size('.ProseMirror p');
            })()
            """);
        var note = Directory.GetFiles(SamplePath, "lec3.md", SearchOption.AllDirectories).Single();
        if (titleLarger != "true" || File.ReadAllText(note).ReplaceLineEndings("\n") != "# 章节\n\n> 正文")
            throw new IOException("新笔记的标题字号或引用保存格式不正确。");

        var keys = Path.Combine(data, "Keys.md");
        File.WriteAllText(keys, "#### 标题正文\n\n1. 第一项\n\n## 甲乙丙");
        OpenFiles([keys]);
        await WaitFor("!!document.querySelector('.ProseMirror h4') && !document.querySelector('.busy')");
        await core.ExecuteScriptAsync("""
            document.querySelector('.ProseMirror').focus();
            getSelection().collapse(document.querySelector('.ProseMirror h4').firstChild, 2);
            """);
        await Press("Enter", "Enter", 13);
        await WaitFor("document.querySelector('.ProseMirror h4 + p')?.textContent==='正文'");
        await Press("l", "KeyL", 76, 2); // Ctrl+L
        await WaitFor("!!document.querySelector('.ProseMirror h4 + ul input[type=checkbox]')");
        await core.ExecuteScriptAsync("getSelection().collapse(document.querySelector('.ProseMirror ol p').firstChild, 3)");
        await Press("Enter", "Enter", 13, 8); // Shift+Enter
        await core.CallDevToolsProtocolMethodAsync("Input.insertText", """{"text":"补充"}""");
        await Press("Enter", "Enter", 13);
        await core.CallDevToolsProtocolMethodAsync("Input.insertText", """{"text":"第二项"}""");
        await Press("Enter", "Enter", 13);
        await Press("Enter", "Enter", 13);
        await core.CallDevToolsProtocolMethodAsync("Input.insertText", """{"text":"列表后正文"}""");
        await WaitFor("document.querySelector('.ProseMirror ol + p')?.textContent==='列表后正文'");
        await core.ExecuteScriptAsync("getSelection().collapse(document.querySelector('.ProseMirror h2').firstChild, 3)");
        for (var i = 0; i < 3; i++) await Press("Backspace", "Backspace", 8);
        await WaitFor("document.querySelector('.ProseMirror h2')?.textContent==='' && document.querySelector('.ProseMirror h2').contains(getSelection().focusNode)");
        await Press("Backspace", "Backspace", 8);
        await WaitFor("document.querySelector('.ProseMirror ol + p + p')?.contains(getSelection().focusNode)");
        await core.CallDevToolsProtocolMethodAsync("Input.insertText", """{"text":"独立正文"}""");
        await WaitFor("document.querySelector('.ProseMirror ol + p + p')?.textContent==='独立正文'");
        await core.ExecuteScriptAsync("window.znoteCommand('w')");
        await WaitFor("document.querySelector('.note-title')?.value==='lec3' && !document.querySelector('.busy')");
        if (File.ReadAllText(keys).ReplaceLineEndings("\n") != "#### 标题\n\n- [ ] 正文\n\n1. 第一项<br>补充\n2. 第二项\n\n列表后正文\n\n独立正文")
            throw new IOException("标题、待办清单、有序列表或退格后的正文保存格式不正确。");
    }

    private async Task TestBlankWindow()
    {
        var previous = config.Preferences.LastFolder;
        var source = current!;
        var spaces = config.Paths;
        await Dispatch(new Request(0, "newWindow", Token: source.Token));
        var other = Windows.Single(w => w != this);
        try
        {
            for (var i = 0; i < 120; i++)
            {
                await Task.Delay(100);
                if (other.ready && await other.web.CoreWebView2.ExecuteScriptAsync(
                        "!!document.querySelector('.blank .primary') && !document.querySelector('.sidebar, .tabs')") == "true") break;
                if (i == 119) throw new IOException("新窗口没有显示打开文件夹的入口。");
            }
            if (other.current != null || other.watcher != null || current != source ||
                config.Preferences.LastFolder != previous || !config.Paths.SequenceEqual(spaces))
                throw new IOException("空白窗口不应载入或更改笔记空间。");
            var note = Path.Combine(data, "空白窗口测试.md");
            File.WriteAllText(note, "# 直接打开");
            other.OpenFiles([note]);
            for (var i = 0; i < 100; i++)
            {
                await Task.Delay(80);
                if (await other.web.CoreWebView2.ExecuteScriptAsync(
                        "document.querySelector('.ProseMirror h1')?.textContent === '直接打开'") == "true") break;
                if (i == 99) throw new IOException("新窗口没有打开单个 Markdown 文件。");
            }
            var html = Path.Combine(data, "网页.HTM");
            File.WriteAllText(html, "<link rel='stylesheet' href='sample.css'><h1>网页示例</h1>");
            File.WriteAllText(Path.Combine(data, "sample.css"), "h1 { color: teal }");
            other.OpenFiles([html]);
            for (var i = 0; i < 100; i++)
            {
                await Task.Delay(80);
                if (await other.web.CoreWebView2.ExecuteScriptAsync("""
                    (() => {
                        const frame = document.querySelector('.html-preview iframe');
                        return frame?.getAttribute('sandbox') === '' && frame.srcdoc.includes('color: teal')
                            && frame.srcdoc.includes('网页示例');
                    })()
                    """) == "true") break;
                if (i == 99) throw new IOException("新窗口没有以静态预览打开 HTML 文件。");
            }
        }
        finally
        {
            other.Close();
            for (var i = 0; i < 100 && !other.IsDisposed; i++) await Task.Delay(100);
            if (!other.IsDisposed) other.Dispose();
        }
        if (current != source || Windows.Count() != 1 || config.Preferences.LastFolder != previous)
            throw new IOException("关闭空白窗口影响了原窗口。");
    }

    private async Task TestWorkspaceWindows()
    {
        var source = current!;
        var path = Directory.CreateDirectory(Path.Combine(data, "第二个空间")).FullName;
        var image = "旅行手记/京都秋色.jpg";
        var bytes = File.ReadAllBytes(source.Resolve(image));
        File.WriteAllText(Path.Combine(path, "考点.md"), "| 重点 | 符号 |\n| --- | --- |\n| $2^{n+1}$ | $\\Omega$ |\n\n$$\n\\frac{1}{2}\n$$");
        config.Remember(path, false);
        config.SaveState(new WorkspaceState(path, Last: "考点.md", Tabs: ["考点.md"]));
        var open = new Request(0, "newWindow", path, source.Token);
        await Dispatch(open);
        var other = Existing(path) ?? throw new IOException("没有打开第二个空间。");
        try
        {
            for (var i = 0; i < 120; i++)
            {
                await Task.Delay(100);
                if (other.ready && await other.web.CoreWebView2.ExecuteScriptAsync(
                        "document.querySelectorAll('.paper .formula .katex').length === 3") == "true") break;
                if (i == 119) throw new IOException("新窗口未能显示表格公式和独立公式。");
            }
            await Dispatch(open);
            if (current != source || Windows.Count() != 2 || other.currentId != path)
                throw new IOException("重复打开空间或替换了原窗口。");
            var destination = other.current!;
            // Exercise both native transfers without changing the system clipboard.
            clipboard = (new Folder.FileCopy(source, image), GetClipboardSequenceNumber());
            var paste = new Request(0, "pasteFile", Token: destination.Token);
            await other.Dispatch(paste);
            other.drop = ("once", new Folder.FileCopy(source, image));
            await other.Dispatch(paste with { Name = "once" });
            if (other.drop != null || !File.ReadAllBytes(source.Resolve(image)).SequenceEqual(bytes)
                || !File.ReadAllBytes(destination.Resolve("京都秋色.jpg")).SequenceEqual(bytes)
                || !File.ReadAllBytes(destination.Resolve("京都秋色 副本.jpg")).SequenceEqual(bytes))
                throw new IOException("跨窗口复制失败。");
            const string name = "图文.md";
            var parts = new[] { "![原图](", ")\n\n<img width=\"210\" src=\"", "\" alt=\"缩略图\">" };
            var raw = string.Join(image, parts);
            File.WriteAllText(source.Resolve(name, true), raw);
            var doc = (Document)source.Perform(new(0, "read", name, source.Token));
            var note = new CopiedNote("photos", name, [image], parts, [0, 0]);
            Directory.CreateDirectory(destination.Resolve("assets", true));
            File.WriteAllText(destination.Resolve("assets/京都秋色.jpg", true), "保留");
            other.drop = ("image-note", new Folder.FileCopy(source, name, doc.Version, note));
            other.Send("fileDrag", new { x = 0.8, y = 0.5, ticket = "image-note" });
            for (var i = 0; i < 100; i++)
            {
                await Task.Delay(80);
                var shown = await other.web.CoreWebView2.ExecuteScriptAsync("""
                    (() => {
                        const confirm = document.querySelector('dialog[open] .primary');
                        if (confirm) { confirm.click(); return false; }
                        if (document.querySelectorAll('.paper img[alt][src]').length < 2) {
                            document.querySelector('.root-files .file[title="图文.md"]:not([aria-current])')?.click();
                            return false;
                        }
                        return [...document.querySelectorAll('.paper img[alt][src]')].filter(el=>el.naturalWidth>0).length===2;
                    })()
                    """);
                if (shown == "true") break;
                if (i == 99) throw new IOException("跨窗口复制后未能显示笔记中的两处图片。");
            }
            if (other.drop != null || File.ReadAllText(source.Resolve(name)) != raw
                || File.ReadAllText(destination.Resolve(name)) != string.Join("assets/京都秋色-1.jpg", parts)
                || File.ReadAllText(destination.Resolve("assets/京都秋色.jpg")) != "保留"
                || !File.ReadAllBytes(destination.Resolve("assets/京都秋色-1.jpg")).SequenceEqual(bytes))
                throw new IOException("笔记副本中的附件、路径或原文不正确。");
        }
        finally
        {
            clipboard = null;
            other.Close();
            for (var i = 0; i < 100 && !other.IsDisposed; i++) await Task.Delay(100);
            if (!other.IsDisposed) other.Dispose();
        }
        if (current != source || Windows.Count() != 1 || config.Preferences.LastFolder != currentId)
            throw new IOException("关闭第二个窗口后没有保留原空间。");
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
                || Math.Abs(web.ZoomFactor - 1.2) > 0.01)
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
                    return document.documentElement.style.getPropertyValue('--zoom') === '1.3';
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
                    // innerWidth/Height are integers, but WebView2 returns fractional CSS
                    // pixels for bounding rects at non-integer zoom levels.
                    const rect = page.getBoundingClientRect();
                    if (rect.left < 0 || Math.round(rect.right) > innerWidth
                        || rect.top < 0 || Math.round(rect.bottom) > innerHeight
                        || content.scrollWidth > content.clientWidth)
                        return [rect.toJSON(),innerWidth,innerHeight,content.scrollWidth,content.clientWidth];
                    for (const button of page.querySelectorAll('button, select, input')) {
                        button.scrollIntoView({block: 'nearest'});
                        const {x, y, width, height} = button.getBoundingClientRect();
                        if (!button.contains(document.elementFromPoint(x + width / 2, y + height / 2)))
                            return [button.className,button.id,x,y,width,height];
                    }
                    return true;
                })()
                """);
            if (settings != "true") throw new IOException($"设置页面超出窗口或选项被遮挡。{settings}");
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
            await TestDocuments(core);
            await TestBlankWindow();
            await TestWorkspaceWindows();
            var syncRoot = Directory.CreateDirectory(Path.Combine(data, "同步测试")).FullName;
            var probe = await WorkspaceSync.Run(JsonSerializer.SerializeToElement(new { op = "suggest" }), syncRoot, data);
            if (probe.GetProperty("suggested").GetProperty("branch").GetString() != "main")
                throw new IOException("无法启动打包的 Git 同步工具。");
            testsPassed = true;
            Close();
            return;
        }
        throw new IOException("未能加载示例目录、Markdown 或本地图片。");
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        watcher?.Dispose();
        if (dragTarget == this) dragTarget = null;
        var remaining = Windows.FirstOrDefault(w => w != this && !w.closed);
        if (remaining == null) updates.Dispose();
        else if (currentId != null && remaining.currentId is string id)
        {
            try { config.Update(s => s with { LastFolder = id }); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
        if (testing && testsPassed)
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
