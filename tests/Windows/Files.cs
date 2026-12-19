using Znote;
using System.Text;

static void Check(bool pass, string reason)
{
    if (!pass) throw new InvalidOperationException(reason);
}

static void Reject(Action operation)
{
    try { operation(); }
    catch (IOException) { return; }
    throw new InvalidOperationException("Expected operation to be rejected.");
}

var root = Directory.CreateTempSubdirectory("znote-");
try
{
    var folder = new Folder(root.FullName);
    object Send(Request request) => folder.Perform(request with { Token = folder.Token });
    const string path = "工作/研究笔记.md";
    const string raw = "\uFEFF# 样例\r\n\r\n<span style=\"color: red\">红色</span>\r\n";
    Send(new(0, "create", "工作", Dir: true));
    Send(new(1, "create", path, Text: raw));
    var note = (Document)Send(new(2, "read", path));
    Check(note.Kind == "text" && note.Content == raw, "Unicode / BOM / CRLF mismatch.");
    Reject(() => Send(new(3, "create", path)));
    var original = folder.Resolve(path);
    var newer = raw + "- [x] 已完成\r\n";
    var version = (string)Send(new(4, "write", path, Version: note.Version, Text: newer));
    Check(Encoding.UTF8.GetBytes(newer).SequenceEqual(File.ReadAllBytes(original)), "Saved bytes differ.");
    Reject(() => Send(new(5, "write", path, Version: note.Version, Text: "overwritten")));
    File.WriteAllText(original, "外部改动");
    Reject(() => Send(new(6, "write", path, Version: version, Text: "stale")));
    Check(File.ReadAllText(original) == "外部改动", "Changed on disk.");
    Send(new(7, "rename", path, Name: "结果.md"));
    Check(File.Exists(folder.Resolve("工作/结果.md")), "Rename failed.");
    Send(new(8, "create", ".config", Text:"hidden"));
    var visible = (Entry[])Send(new(9, "list"));
    Check(visible.Length == 1 && visible[0].Dir, "Hidden or nested files in root.");
    Check(((Entry[])Send(new(10, "list", Hidden:true))).Length == 2, "Hidden filter failed.");
    File.WriteAllBytes(Path.Combine(root.FullName,"unknown.bin"), [0, 255, 9]);
    Check(((Document)Send(new(11, "read", "unknown.bin"))).Kind == "other", "Binary file is editable.");
    File.WriteAllBytes(Path.Combine(root.FullName,"bad.txt"), [254,255,254]);
    Check(((Document)Send(new(12, "read", "bad.txt"))).Kind == "other", "Invalid UTF-8 accepted.");
    Send(new(13, "create", "猫.png", Image:"AQIDBA=="));
    Check(((Document)Send(new(14,"read","猫.png"))).Content == "data:image/png;base64,AQIDBA==", "Image mismatch.");
    foreach (var invalid in new[] {"../file", "a\\b", "C:/test", "/file", "file:stream", "nul.txt", "a.", "LPT1"})
        Reject(() => Send(new(15, "create", invalid)));
    Reject(() => folder.Perform(new(16, "list", Token:"old")));
    if (!OperatingSystem.IsWindows())
    {
        Directory.CreateSymbolicLink(Path.Combine(root.FullName, "link"), folder.Resolve("工作"));
        Reject(() => folder.Resolve("link/结果.md"));
    }
    Check(!root.EnumerateFiles("*.tmp",SearchOption.AllDirectories).Any(), "Temporary file left behind.");
    Console.WriteLine("PASS: Windows file operations, Unicode, CRLF, conflicts, paths, images, hidden items.");
}
finally { root.Delete(true); }
