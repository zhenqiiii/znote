using System.Diagnostics;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Znote;

internal sealed record WindowsRelease(string Version, Uri Url, long Size, string Digest)
{
    private const string Repository = "zhenqiiii/znote";
    public static readonly Uri Endpoint = new($"https://api.github.com/repos/{Repository}/releases/latest");

    public static WindowsRelease? Parse(Stream json, string current)
    {
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        var tag = root.GetProperty("tag_name").GetString() ?? "";
        if (root.GetProperty("draft").GetBoolean() || root.GetProperty("prerelease").GetBoolean()
            || !Regex.IsMatch(tag, @"\Av(0|[1-9][0-9]{0,7})(\.(0|[1-9][0-9]{0,7})){2}\z"))
            throw new InvalidDataException("不是正式版本。");
        var version = tag[1..];
        if (System.Version.Parse(version) <= System.Version.Parse(current)) return null;
        var name = $"Znote-{tag}-Windows-x64.exe";
        var url = new Uri($"https://github.com/{Repository}/releases/download/{tag}/{name}");
        foreach (var asset in root.GetProperty("assets").EnumerateArray())
        {
            if (asset.GetProperty("name").GetString() != name) continue;
            var size = asset.GetProperty("size").GetInt64();
            var digest = asset.GetProperty("digest").GetString() ?? "";
            if (asset.GetProperty("state").GetString() == "uploaded"
                && asset.GetProperty("browser_download_url").GetString() == url.AbsoluteUri
                && size is > 0 and <= 192 * 1024 * 1024
                && Regex.IsMatch(digest, @"\Asha256:[a-f0-9]{64}\z"))
                return new(version, url, size, digest);
        }
        throw new InvalidDataException("缺少 Windows 更新包或校验值。");
    }

    public void Verify(Stream input)
    {
        input.Position = 0;
        if (input.Length != Size || "sha256:" + Convert.ToHexStringLower(SHA256.HashData(input)) != Digest)
            throw new InvalidDataException("下载文件的校验值不匹配，已停止更新。");
        input.Position = 0;
    }
}

internal sealed class WindowsUpdates(string data, bool testing) : IDisposable
{
    private static readonly HttpClient Client = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false });
    private readonly string disabled = Path.Combine(data, "updates-disabled");
    private CancellationTokenSource? operation;
    private WindowsRelease? candidate;
    private FileStream? download;
    public string Current { get; } = typeof(WindowsUpdates).Assembly.GetName().Version!.ToString(3);
    public bool Enabled => !testing && !File.Exists(disabled);
    public bool Ready => download != null;
    public bool Restart { get; set; }

    public void SetEnabled(bool enabled)
    {
        if (enabled) File.Delete(disabled);
        else File.WriteAllText(disabled, "");
        Dispose();
        candidate = null;
        Restart = false;
    }

    public void Dispose()
    {
        operation?.Cancel();
        download?.Dispose();
        download = null;
    }

    private static async Task Fetch(Uri source, Stream output, long limit, CancellationToken token)
    {
        var url = source;
        for (var attempt = 0; attempt < 4; ++attempt)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            request.Headers.UserAgent.ParseAdd("Znote-Desktop");
            using var response = await Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
            if ((int)response.StatusCode is >= 300 and < 400 && response.Headers.Location is Uri next
                && source.Host == "github.com" && next.IsAbsoluteUri && next.Scheme == "https" && next.IsDefaultPort
                && next.Host is "release-assets.githubusercontent.com" or "objects.githubusercontent.com" or "github-releases.githubusercontent.com")
            {
                url = next;
                continue;
            }
            if (response.StatusCode != HttpStatusCode.OK || response.Content.Headers.ContentLength > limit)
                throw new IOException("无法从 GitHub 获取更新，请稍后重试。");
            using var input = await response.Content.ReadAsStreamAsync(token);
            var buffer = new byte[65536];
            int count;
            while ((count = await input.ReadAsync(buffer, token)) != 0)
            {
                if (output.Length + count > limit) throw new InvalidDataException("更新文件超过预期大小。");
                await output.WriteAsync(buffer.AsMemory(0, count), token);
            }
            output.Position = 0;
            return;
        }
        throw new IOException("更新请求重定向次数过多。");
    }

    public async Task<object> Request(string action)
    {
        operation?.Cancel();
        using var request = new CancellationTokenSource(TimeSpan.FromSeconds(action == "checkUpdate" ? 20 : 300));
        operation = request;
        try
        {
            if (action == "checkUpdate")
            {
                using var json = new MemoryStream();
                await Fetch(WindowsRelease.Endpoint, json, 2 * 1024 * 1024, request.Token);
                request.Token.ThrowIfCancellationRequested();
                candidate = WindowsRelease.Parse(json, Current);
                download?.Dispose();
                download = null;
                return candidate?.Version ?? "";
            }
            var release = candidate ?? throw new IOException("请重新检查更新。");
            var temp = Path.Combine(data, "update-" + Guid.NewGuid().ToString("N") + ".tmp");
            var file = new FileStream(temp, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None,
                65536, FileOptions.Asynchronous | FileOptions.DeleteOnClose);
            try
            {
                await Fetch(release.Url, file, release.Size, request.Token);
                request.Token.ThrowIfCancellationRequested();
                release.Verify(file);
                download?.Dispose();
                download = file;
                return true;
            }
            catch { file.Dispose(); throw; }
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException)
        { throw new IOException("连接 GitHub 失败，请检查网络后重试。", e); }
        catch (Exception e) when (e is KeyNotFoundException or JsonException or InvalidOperationException)
        { throw new IOException("无法识别 GitHub 版本信息。", e); }
        finally { if (operation == request) operation = null; }
    }

    private static bool Matches(string path, string version)
    {
        var info = FileVersionInfo.GetVersionInfo(path);
        return info.ProductName == "Znote"
            && $"{info.FileMajorPart}.{info.FileMinorPart}.{info.FileBuildPart}" == version;
    }

    // Windows permits renaming the running executable. Keep the previous image
    // next to it so a failed replacement can restore the original file name.
    internal static void Swap(string target, string staged, bool restart)
    {
        var backup = target + ".znote-previous";
        if (File.Exists(backup) && FileVersionInfo.GetVersionInfo(backup).ProductName != "Znote")
            throw new IOException("更新备份路径已被其他文件占用。");
        File.Move(target, backup, true);
        try
        {
            File.Move(staged, target);
            if (restart && Process.Start(new ProcessStartInfo(target) { UseShellExecute = false }) == null)
                throw new IOException("未能启动新版。");
        }
        catch
        {
            if (!File.Exists(staged) && File.Exists(target)) File.Move(target, staged);
            File.Move(backup, target);
            throw;
        }
    }

    public void InstallIfNeeded()
    {
        if ((!Enabled && !Restart) || candidate == null || download == null) return;
        Install(candidate, download, Restart);
    }

    private void Install(WindowsRelease release, Stream input, bool restart)
    {
        var target = Environment.ProcessPath!;
        if (!Matches(target, Current)) throw new IOException("磁盘上的 Znote 已改变，请重新打开应用。");
        var staged = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var output = new FileStream(staged, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
            {
                input.Position = 0;
                input.CopyTo(output);
                output.Flush(true);
                release.Verify(output);
            }
            if (!Matches(staged, release.Version))
                throw new IOException("下载的应用或版本号与发布信息不匹配。");
            Swap(target, staged, restart);
        }
        finally { File.Delete(staged); }
    }

    internal void TestReplacement()
    {
        var target = Environment.ProcessPath!;
        if (!testing || Path.GetFileName(target) != "Znote-UpdateTest.exe") return;
        // The Windows runner starts a disposable copy and checks both files after exit.
        using var copy = new FileStream(Path.Combine(data, "test.tmp"), FileMode.CreateNew,
            FileAccess.ReadWrite, FileShare.None, 65536, FileOptions.DeleteOnClose);
        using (var source = File.OpenRead(target)) source.CopyTo(copy);
        copy.Position = 0;
        var digest = "sha256:" + Convert.ToHexStringLower(SHA256.HashData(copy));
        Install(new WindowsRelease(Current, WindowsRelease.Endpoint, copy.Length, digest), copy, false);
        if (!Matches(target, Current)) throw new IOException("替换后版本不符。");
    }
}
