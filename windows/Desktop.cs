using Microsoft.VisualBasic.ApplicationServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

namespace Znote;

internal sealed class Desktop : WindowsFormsApplicationBase
{
    private readonly bool testing;
    public int ExitCode { get; private set; }
    public Desktop(bool testing)
    {
        this.testing = testing;
        IsSingleInstance = !testing;
        ShutdownStyle = ShutdownMode.AfterAllFormsClose;
        StartupNextInstance += (_, args) =>
        {
            var window = Form.ActiveForm as MainWindow ?? MainForm as MainWindow;
            if (window == null) return;
            window.OpenFiles(args.CommandLine);
            window.BringForward();
            args.BringToForeground = false;
        };
    }

    protected override void OnCreateMainForm()
    {
        var window = new MainWindow(testing, testing ? [] : CommandLineArgs);
        MainForm = window;
        window.FormClosed += (_, _) => ExitCode = window.ExitCode;
    }
}

internal sealed class OpenNotes
{
    private static readonly string[] Markdown = [".md", ".markdown", ".mdown"];
    private static readonly string[] Html = [".html", ".htm"];
    private static readonly string[] Extensions = [.. Markdown, .. Html];
    private readonly HashSet<string> paths = new(StringComparer.OrdinalIgnoreCase);
    public void Restore(IEnumerable<string> stored) => paths.UnionWith(stored.Where(path =>
        Path.IsPathFullyQualified(path) && Extensions.Contains(Path.GetExtension(path), StringComparer.OrdinalIgnoreCase)));
    public bool Contains(string path) => paths.Contains(path);

    // Offer Znote in "Open with". The user chooses the default application in Windows.
    public static void Register()
    {
        Register("Znote.Markdown", "Markdown 笔记", Markdown);
        Register("Znote.Html", "HTML 文档", Html);
    }

    private static void Register(string prog, string label, string[] extensions)
    {
        try
        {
            using var classes = Registry.CurrentUser.CreateSubKey(@"Software\Classes");
            using var name = classes.CreateSubKey(prog);
            name.SetValue("", label);
            using var command = name.CreateSubKey(@"shell\open\command");
            command.SetValue("", $"\"{Environment.ProcessPath}\" \"%1\"");
            foreach (var extension in extensions)
            {
                using var choices = classes.CreateSubKey(extension + @"\OpenWithProgids");
                choices.SetValue(prog, Array.Empty<byte>(), RegistryValueKind.None);
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.Security.SecurityException) { }
    }

    public string[] Accept(IEnumerable<string> files)
    {
        List<string> accepted = [];
        foreach (var file in files)
        {
            if (!Extensions.Contains(Path.GetExtension(file), StringComparer.OrdinalIgnoreCase) || !File.Exists(file)) continue;
            var path = Path.GetFullPath(file).Replace('\\', '/');
            if (!paths.TryGetValue(path, out var original)) paths.Add(original = path);
            accepted.Add(original);
        }
        return [.. accepted];
    }

    public string Resolve(string path)
    {
        if (!paths.Contains(path)) throw new IOException("请从文件资源管理器打开这篇笔记。");
        return new Folder(Path.GetDirectoryName(path)!).Resolve(Path.GetFileName(path));
    }

    public object Perform(Request request)
    {
        var path = Resolve(request.Path);
        if (request.Action == "readImage" && request.Name is string image && Path.IsPathFullyQualified(image) &&
            !image.StartsWith("//") && !image.Contains('\\') &&
            Folder.IsImage(image))
        {
            var picture = new Folder(Path.GetDirectoryName(image)!);
            var result = picture.Perform(new(0, "read", Path.GetFileName(image), picture.Token));
            if (result is Document {Kind: "image"}) return result;
        }
        var folder = new Folder(Path.GetDirectoryName(path)!);
        if (request.Action == "readHtmlAsset" && request.Name is string asset &&
            Html.Contains(Path.GetExtension(path), StringComparer.OrdinalIgnoreCase) &&
            (Folder.IsImage(asset) || Path.GetExtension(asset).ToLowerInvariant() is ".css" or ".js" or ".mjs" or ".svg"))
            return folder.Perform(new(0, "read", asset, folder.Token));
        var local = request with { Path = Path.GetFileName(path), Token = folder.Token };
        if (request.Action == "rename" && request.Name is string name && request.Version != null)
        {
            // Folder validates a single filename and refuses to overwrite an existing file.
            if (Path.GetExtension(name) != Path.GetExtension(path))
                throw new IOException("请保留笔记扩展名。");
            folder.Perform(local);
            paths.Remove(request.Path);
            paths.Add(request.Path[..(request.Path.LastIndexOf('/') + 1)] + name);
            return true;
        }
        if (request.Action is not ("read" or "write")) throw new IOException("请先打开文件所在的文件夹。");
        return folder.Perform(local);
    }

    public static async Task<bool> Print(CoreWebView2 view, Form owner, Request request, string? testPath)
    {
        if (request.Action == "print")
        {
            view.ShowPrintUI(CoreWebView2PrintDialogKind.System);
            return true;
        }
        using var picker = new SaveFileDialog { Filter = "PDF 文件|*.pdf", DefaultExt = "pdf",
            FileName = Path.GetFileName(request.Name ?? "笔记.pdf"), OverwritePrompt = true };
        if (testPath == null && picker.ShowDialog(owner) != DialogResult.OK) return false;
        var path = testPath ?? picker.FileName;
        if (!Path.GetExtension(path).Equals(".pdf", StringComparison.OrdinalIgnoreCase))
            throw new IOException("请选择 PDF 文件。");
        var temp = Path.Combine(Path.GetDirectoryName(path)!, "." + Guid.NewGuid().ToString("N") + ".pdf");
        try
        {
            var settings = view.Environment.CreatePrintSettings();
            settings.ShouldPrintBackgrounds = true;
            settings.ShouldPrintHeaderAndFooter = false;
            if (!await view.PrintToPdfAsync(temp, settings) || new FileInfo(temp).Length == 0)
                throw new IOException("无法生成 PDF，请重试。");
            File.Move(temp, path, true);
            return true;
        }
        finally { File.Delete(temp); }
    }
}
