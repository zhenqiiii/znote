using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Znote;

internal static class WorkspaceSync
{
    // Keep the Windows distribution a single file. Check the extracted helper
    // against the embedded bytes before each use, including after an update.
    private static readonly Lazy<byte[]> Binary = new(() =>
    {
        using var source = Assembly.GetExecutingAssembly().GetManifestResourceStream("ZnoteSync")
            ?? throw new IOException("未找到同步工具，请重新下载 Znote。");
        using var copy = new MemoryStream();
        source.CopyTo(copy);
        return copy.ToArray();
    });

    private static string Tool(string settings)
    {
        var bytes = Binary.Value;
        var digest = SHA256.HashData(bytes);
        var dir = Path.Combine(settings, "sync", "bin");
        Directory.CreateDirectory(dir);
        var path = Path.Combine(dir, "ZnoteSync-" + Convert.ToHexString(digest) + ".exe");
        if (!File.Exists(path))
        {
            var temp = path + "." + Guid.NewGuid().ToString("N");
            File.WriteAllBytes(temp, bytes);
            try { File.Move(temp, path); }
            finally { File.Delete(temp); }
        }
        using var file = File.OpenRead(path);
        if (!SHA256.HashData(file).SequenceEqual(digest))
            throw new IOException("同步工具校验失败，请重新安装 Znote。");
        return path;
    }

    public static async Task<JsonElement> Run(JsonElement request, string root, string settings, string? cloneId = null)
    {
        var info = new ProcessStartInfo(Tool(settings))
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8,
            StandardInputEncoding = new UTF8Encoding(false),
            ArgumentList = { root, settings }
        };
        if (cloneId != null) info.ArgumentList.Add(cloneId);
        using var process = Process.Start(info) ?? throw new IOException("无法启动同步工具。");
        await process.StandardInput.WriteAsync(request.GetRawText());
        process.StandardInput.Close();
        var output = await process.StandardOutput.ReadToEndAsync();
        await process.WaitForExitAsync();
        if (process.ExitCode != 0 || string.IsNullOrWhiteSpace(output))
            throw new IOException("同步程序意外退出，请检查本地 Git 和目录权限。");
        return JsonSerializer.Deserialize<JsonElement>(output);
    }
}
