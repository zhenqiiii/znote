using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Znote;

internal sealed record Request(int Id, string Action, string Path = "", string? Token = null,
    string? Version = null, string? Text = null, string? Image = null, string? Name = null,
    bool Dir = false, bool Hidden = false, string? Url = null, bool Saved = false, bool? Enabled = null,
    Settings? Prefs = null, WorkspaceState[]? States = null, WorkspaceState? State = null,
    string? Destination = null, System.Text.Json.JsonElement? Sync = null, double X = 0, double Y = 0,
    CopiedNote? Note = null, NotePlan? Plan = null, string? Choice = null);

internal sealed record CopiedNote(string Id, string Name, string[] Images, string[] Parts, int[] Order);
internal sealed record NotePlan(string Id, string Directory, string[] Names, string Text);

internal sealed record Entry(string Path, bool Dir, long Modified, long Created, bool Link = false);
internal sealed record Document(string Kind, long Size, string? Content = null, string? Version = null);

internal sealed class Folder
{
    private const int TextLimit = 4 * 1024 * 1024;
    private const int ImageLimit = 24 * 1024 * 1024;
    private static readonly UTF8Encoding Utf8 = new(false, true);
    private static readonly string[] Images = [".jpg", ".jpeg", ".png", ".webp", ".avif", ".gif", ".bmp"];
    public static bool IsImage(string path) => Images.Contains(Path.GetExtension(path).ToLowerInvariant());
    private static readonly HashSet<string> Devices = new(StringComparer.OrdinalIgnoreCase)
        { "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$" };
    public string Root { get; }
    public string Token { get; } = Guid.NewGuid().ToString("N");

    public Folder(string location)
    {
        Root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(location));
        if (!Directory.Exists(Root)) throw new DirectoryNotFoundException("找不到文件夹，请重新选择。");
        using var files = Directory.EnumerateFileSystemEntries(Root).GetEnumerator();
        files.MoveNext();
    }

    private static void CheckName(string name)
    {
        var stem = name.Split('.')[0].TrimEnd().ToUpperInvariant();
        if (string.IsNullOrEmpty(name) || name.Equals(".git", StringComparison.OrdinalIgnoreCase) || name.EndsWith('.') || name.EndsWith(' ') ||
            name.IndexOfAny(['\\','/',':','*','?','"','<','>','|']) >= 0 || name.Any(char.IsControl) ||
            Devices.Contains(stem) || (stem.Length == 4 && (stem.StartsWith("COM") || stem.StartsWith("LPT"))
              && "0123456789¹²³".Contains(stem[3])))
            throw new IOException("文件名无效，或是 Windows 保留名称。");
    }

    // The shared editor always uses forward slashes, including on Windows.
    public string Resolve(string path, bool create = false)
    {
        if (File.GetAttributes(Root).HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("笔记空间位置已改变，请重新打开。");
        if (path == "" && !create) return Root;
        var parts = path.Split('/');
        var full = Root;
        for (var i = 0; i < parts.Length; ++i)
        {
            CheckName(parts[i]);
            full = Path.Combine(full, parts[i]);
            if (create && i == parts.Length - 1)
            {
                if (File.Exists(full) || Directory.Exists(full) || new FileInfo(full).LinkTarget != null)
                    throw new IOException("这个名字已被使用，请换一个。");
            }
            else if (File.GetAttributes(full).HasFlag(FileAttributes.ReparsePoint))
                throw new IOException("无法通过链接访问文件，请打开链接指向的文件夹。");
        }
        return full;
    }

    private Entry[] List(string path, bool hidden) =>
        new DirectoryInfo(Resolve(path)).EnumerateFileSystemInfos()
            .Where(f => !f.Name.Equals(".git", StringComparison.OrdinalIgnoreCase))
            .Where(f => hidden || (!f.Name.StartsWith('.') && !f.Attributes.HasFlag(FileAttributes.Hidden)))
            .Select(f => new Entry(path == "" ? f.Name : path + "/" + f.Name,
                f is DirectoryInfo && !f.Attributes.HasFlag(FileAttributes.ReparsePoint),
                new DateTimeOffset(f.LastWriteTimeUtc).ToUnixTimeMilliseconds(),
                new DateTimeOffset(f.CreationTimeUtc).ToUnixTimeMilliseconds(), f.Attributes.HasFlag(FileAttributes.ReparsePoint))).ToArray();

    private static string Version(byte[] data) => Convert.ToBase64String(SHA256.HashData(data));

    private Document Read(string path)
    {
        var file = new FileInfo(Resolve(path));
        var size = file.Length;
        var ext = file.Extension.ToLowerInvariant();
        if (Images.Contains(ext) && size <= ImageLimit)
        {
            var type = ext == ".jpg" ? "jpeg" : ext[1..];
            var bytes = File.ReadAllBytes(file.FullName);
            return new("image", size, $"data:image/{type};base64,{Convert.ToBase64String(bytes)}", Version(bytes));
        }

        if (size > TextLimit) return new("other", size);
        var data = File.ReadAllBytes(file.FullName);
        if (data.Contains((byte)0)) return new("other", size);
        try { return new("text", size, Utf8.GetString(data), Version(data)); }
        catch (DecoderFallbackException) { return new("other", size); }
    }

    // BY_HANDLE_FILE_INFORMATION contains nNumberOfLinks after ten DWORDs.
    [StructLayout(LayoutKind.Explicit, Size = 52)]
    private struct FileInfoWindows
    {
        [FieldOffset(40)] public uint Links;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInfoWindows info);

    private static byte[] Encode(string text)
    {
        var bytes = Utf8.GetBytes(text);
        if (bytes.Length > TextLimit) throw new IOException("文件超过 4 MB，请缩短内容后保存。");
        return bytes;
    }

    private static void WriteNew(string path, byte[] data)
    {
        using var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        output.Write(data);
        output.Flush(true);
    }

    private string Save(string path, byte[] bytes, string version, bool image = false)
    {
        var file = Resolve(path);
        var limit = image ? ImageLimit : TextLimit;
        if (bytes.Length > limit) throw new IOException("图片超过 24 MB，已取消保存。");
        if (File.GetAttributes(file).HasFlag(FileAttributes.ReadOnly))
            throw new IOException("这是只读文件，请另存副本。");

        // Write alongside the original, check for external edits, then replace in one operation.
        var temp = Path.Combine(Path.GetDirectoryName(file)!, ".znote-" + Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            WriteNew(temp, bytes);
            using var original = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
            if (OperatingSystem.IsWindows() &&
                (!GetFileInformationByHandle(original.SafeFileHandle, out var info) || info.Links != 1))
                throw new IOException("无法确认文件只有一个硬链接，请另存副本。");
            if (original.Length > limit || Convert.ToBase64String(SHA256.HashData(original)) != version)
                throw new IOException("文件已被其他程序修改。为保留两份内容，已暂停保存。");
            if (image)
            {
                byte[] signature = Path.GetExtension(path).ToLowerInvariant() switch
                {
                    ".png" => [137, 80, 78, 71, 13, 10, 26, 10],
                    ".jpg" or ".jpeg" => [255, 216, 255],
                    _ => throw new IOException("暂不支持编辑这种图片。")
                };
                original.Position = 0;
                var header = new byte[signature.Length];
                original.ReadExactly(header);
                if (!header.SequenceEqual(signature) || bytes.Length <= signature.Length || !bytes.AsSpan().StartsWith(signature))
                    throw new IOException("图片格式与原文件不一致，已取消保存。");
            }
            File.Replace(temp, file, null);
        }
        finally { File.Delete(temp); }
        return Version(bytes);
    }

    private string ExistingItem(Request request)
    {
        if (string.IsNullOrEmpty(request.Path)) throw new IOException("不能操作笔记空间的根目录。");
        var file = Resolve(request.Path);
        if (File.GetAttributes(file).HasFlag(FileAttributes.Directory) != request.Dir)
            throw new IOException("文件类型已改变，请刷新目录后重试。");
        if (request.Version != null && (request.Dir || new FileInfo(file).Length > TextLimit
            || Version(File.ReadAllBytes(file)) != request.Version))
            throw new IOException("文件已被其他程序修改，请重新读取后再操作。");
        return file;
    }

    public sealed record FileCopy(Folder Folder, string Path, string? Version = null, CopiedNote? Note = null)
    {
        public string Source() => Folder.ExistingItem(new(0, "copyFile", Path, Version: Version));
    }

    public string Paste(FileCopy file, string directory, NotePlan? plan = null)
    {
        var source = file.Source();
        var dir = Resolve(directory);
        var taken = new DirectoryInfo(dir).EnumerateFileSystemInfos().Select(f => f.Name)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var name = Path.GetFileName(source);
        var dot = name.LastIndexOf('.');
        var stem = dot > 0 ? name[..dot] : name;
        var suffix = name[stem.Length..];
        var candidate = name;
        for (int n = 1; taken.Contains(candidate); ++n)
            candidate = stem + (n == 1 ? " 副本" : " 副本 " + n) + suffix;
        var path = directory == "" ? candidate : directory + "/" + candidate;
        if (file.Note != null || plan != null) WriteNoteCopy(file, path, plan);
        else File.Copy(source, Resolve(path, true));
        return path;
    }

    private void WriteNoteCopy(FileCopy file, string destination, NotePlan? plan)
    {
        if (file.Note is not { } note || plan == null || note.Id != plan.Id || file.Version == null ||
            note.Images.Length == 0 || note.Images.Length != plan.Names.Length ||
            Path.GetExtension(destination).ToLowerInvariant() is not (".md" or ".markdown" or ".mdown"))
            throw new IOException("复制内容已改变，请重新复制。");
        var text = Encode(plan.Text);
        _ = Resolve(destination, true);
        string Image(string path)
        {
            try
            {
                if (!IsImage(path)) throw new IOException();
                return file.Folder.ExistingItem(new(0, "copyFile", path));
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            { throw new IOException($"无法读取图片「{path}」，请检查路径后重新复制。", e); }
        }
        foreach (var path in note.Images) Image(path);
        var created = new Stack<(string Path, string Version)>();
        var directories = new Stack<string>();
        try
        {
            var dir = "";
            if (plan.Directory != "")
            {
                foreach (var part in plan.Directory.Split('/'))
                {
                    CheckName(part);
                    dir = dir == "" ? part : dir + "/" + part;
                    try { _ = Resolve(dir); }
                    catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException)
                    {
                        Directory.CreateDirectory(Resolve(dir, true));
                        directories.Push(dir);
                    }
                    if (!Directory.Exists(Resolve(dir))) throw new IOException("请检查附件存放位置。");
                }
            }
            // The destination can choose names, never additional source paths.
            for (var i = 0; i < note.Images.Length; ++i)
            {
                var source = Image(note.Images[i]);
                var name = plan.Names[i];
                CheckName(name);
                if (Path.GetExtension(name) != Path.GetExtension(source)) throw new IOException("图片名称无效。");
                var target = dir == "" ? name : dir + "/" + name;
                using var input = File.OpenRead(source);
                var version = Convert.ToBase64String(SHA256.HashData(input));
                input.Position = 0;
                WriteCopy(Resolve(target, true), input);
                created.Push((target, version));
            }
            _ = file.Source();
            using var content = new MemoryStream(text);
            WriteCopy(Resolve(destination, true), content);
        }
        catch
        {
            foreach (var (path, version) in created)
            {
                try
                {
                    var target = Resolve(path);
                    using var input = File.Open(target, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
                    if (Convert.ToBase64String(SHA256.HashData(input)) == version) File.Delete(target);
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            }
            foreach (var dir in directories)
            {
                try { Directory.Delete(Resolve(dir), false); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            }
            throw;
        }
    }

    private static void WriteCopy(string path, Stream input)
    {
        var temp = Path.Combine(Path.GetDirectoryName(path)!, ".znote-" + Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                input.CopyTo(output);
                output.Flush(true);
            }
            File.Move(temp, path);
        }
        finally { File.Delete(temp); }
    }

    public object Perform(Request request)
    {
        if (request.Token != Token) throw new IOException("已切换文件夹，请重新打开文件。");
        var path = request.Path;
        switch (request.Action)
        {
            case "list": return List(path, request.Hidden);
            case "read": return Read(path);
            case "write" when request.Text != null && request.Version != null && path != "":
                return Save(path, Encode(request.Text), request.Version);
            case "writeImage" when request.Image != null && request.Version != null && path != "":
                return Save(path, Convert.FromBase64String(request.Image), request.Version, true);
            case "create":
                var destination = Resolve(path, true);
                if (request.Dir) Directory.CreateDirectory(destination);
                else if (request.Image != null)
                {
                    var bytes = Convert.FromBase64String(request.Image);
                    if (!Images.Contains(Path.GetExtension(path).ToLowerInvariant()) || bytes.Length > ImageLimit)
                        throw new IOException("请选择 24 MB 以内的常见图片。");
                    WriteNew(destination, bytes);
                }
                else WriteNew(destination, Encode(request.Text ?? ""));
                return true;
            case "rename" when path != "" && request.Name != null:
                CheckName(request.Name);
                var source = request.Version == null ? Resolve(path) : ExistingItem(request);
                var target = Resolve(path[..(path.LastIndexOf('/') + 1)] + request.Name, true);
                if (Directory.Exists(source)) Directory.Move(source, target);
                else File.Move(source, target);
                return true;
            case "trash":
                RecycleBin.Send(ExistingItem(request));
                return true;
            case "duplicate" when !request.Dir && request.Destination != null:
                var original = ExistingItem(request);
                if (request.Note != null || request.Plan != null)
                    WriteNoteCopy(new(this, path, request.Version, request.Note), request.Destination, request.Plan);
                else File.Copy(original, Resolve(request.Destination, true));
                return true;
            case "move" when request.Destination != null:
                var from = ExistingItem(request);
                var to = Resolve(request.Destination, true);
                if (request.Dir)
                {
                    if (request.Destination.StartsWith(path + "/", StringComparison.OrdinalIgnoreCase))
                        throw new IOException("不能移到自己的子文件夹中。");
                    Directory.Move(from, to);
                }
                else File.Move(from, to);
                return true;
            default: throw new IOException("无法完成该文件操作。");
        }
    }
}
