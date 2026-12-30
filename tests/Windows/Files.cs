using Znote;
using System.Text;
using System.Text.Json;

static void Check(bool pass, string reason)
{
    if (!pass) throw new InvalidOperationException(reason);
}

static void Reject(Action operation)
{
    try { operation(); }
    catch (IOException) { return; }
    catch (InvalidDataException) { return; }
    throw new InvalidOperationException("Expected operation to be rejected.");
}

static void TestWorkspaces(string data)
{
    var spaces = new AppData(data);
    spaces.Prepare();
    var paths = Enumerable.Range(1, 15).Select(i => Path.Combine(data, "项目" + i, "Notes")).ToArray();
    foreach (var path in paths) spaces.Remember(path, false);
    var (id, _, _) = spaces.Remember(paths[3].ToUpperInvariant(), false);
    Check(id == paths[3], "Different spelling lost the workspace identity.");
    var sample = Path.Combine(data, "Example");
    spaces.Remember(sample, true);
    var reopened = new AppData(data);
    Check(reopened.Prepare().LastFolder == sample && reopened.Paths.SequenceEqual(paths), "Workspace list changed.");
    Check(reopened.Resolve(paths[0]) == paths[0], "First workspace lost.");
    Reject(() => reopened.Resolve(data));
    Directory.CreateDirectory(paths[0]);
    reopened.Forget(paths[0]);
    Check(Directory.Exists(paths[0]) && spaces.Paths.SequenceEqual(paths.Skip(1)), "Removed folder or lost list.");
    Reject(() => spaces.Resolve(paths[0]));
}

static void TestMigration(string root)
{
    var dir = Directory.CreateDirectory(Path.Combine(root, "upgrade")).FullName;
    var a = Path.Combine(root, "实验", "笔记");
    var b = Path.Combine(root, "课题", "笔记");
    var registry = Path.Combine(dir, "workspaces.json");
    var legacy = Path.Combine(dir, "last-folder.txt");
    var disabled = Path.Combine(dir, "updates-disabled");
    var original = JsonSerializer.Serialize(new[] { a,b });
    File.WriteAllText(registry, original);
    File.WriteAllText(legacy, b);
    File.WriteAllText(disabled, "");
    var data = new AppData(dir);
    var prefs = data.Prepare();
    Check(prefs.WorkspaceNames == null && prefs.Theme == null && prefs.Accent == null,
        "Old profiles must not require aliases or appearance preferences.");
    data.Update(s => s.Apply(new(Theme: "dark", Accent: "blue")));
    data.Update(s => s.Apply(new(Theme: "unknown", Accent: "invalid")));
    data.Update(s => s.Apply(new(WorkspaceNames: new() { [a] = "实验记录", [b] = "论文精读" })));
    Check(prefs.AutomaticUpdates == false && prefs.LastFolder == b && File.ReadAllText(registry) == original, "v0.2.0 preferences.");
    data.Remember(data.Sample, true, true);
    Check(data.Preferences.LastFolder == b, "Startup fallback overwrote the offline space.");
    var first = new WorkspaceState(a, ["计划.md"], "报告.md");
    var second = new WorkspaceState(b, [], "");
    var old = new Settings(AutomaticUpdates: true, Hidden: true, Width: 305, Zoom: 120, CheckedUpdates: 1700000000000);
    data.SaveState(first);
    var migrated = data.Migrate(old, [new(a, Last:"旧值.md"), second]);
    Check(migrated.AutomaticUpdates == false && migrated.StorageVersion == 1, "Migration ignored opt-out.");
    Check(data.State(a).Last == first.Last && data.State(b).Stars!.Length == 0 && data.State(b).Last == "", "Partial migration.");
    using var updates = new WindowsUpdates(data, false);
    Check(!updates.Enabled, "Auto-update before opt-in.");
    updates.SetEnabled(true);
    data.SaveState(new(a, Sort: "created-asc"));
    data.SaveState(new(a, Attachments: new("workspace", "资料/图片")));
    data.SaveState(new(a, Tabs: ["研究.md","计划.md"], Layout: "split", Unnamed: ["计划.md"],
        Positions: new() { ["研究.md"] = new("rich", 313.5, 21, 3) }));
    data.SaveState(new(a, Stars: []));
    data.Update(s => s.Apply(new(Zoom: 90)));
    data.Remember(a, false);
    data.Forget(b);
    var reopened = new AppData(dir);
    reopened.Prepare();
    var current = reopened.Migrate(old, [first]);
    Check(current.LastFolder == a && current.AutomaticUpdates == true && current.Zoom == 90 && current.Width == 305
        && current.CheckedUpdates == 1700000000000 && current.Hidden == true, "Settings unexpectedly reverted.");
    Check(reopened.Paths.SequenceEqual([a]) && reopened.State(a).Stars!.Length == 0
        && reopened.State(a).Last == first.Last, "Overwrote a newer record.");
    Check(current.WorkspaceNames?[a] == "实验记录" && current.WorkspaceNames?[b] == "论文精读", "Workspace names lost.");
    Check(current.Theme == "dark", "Theme lost on migration or overwritten by invalid value.");
    foreach (var theme in new[] { "light", "system" })
    {
        reopened.Update(s => s.Apply(new(Theme: theme)));
        Check(reopened.Preferences.Theme == theme && reopened.Preferences.Accent == "blue" &&
            reopened.Preferences.Zoom == 90, "Appearance not saved.");
    }
    reopened.Update(s => s.Apply(new(WorkspaceNames: new())));
    Check(reopened.Preferences.WorkspaceNames?.Count == 0 && reopened.Preferences.LastFolder == a, "Reset lost path.");
    Check(reopened.State(a).Sort == "created-asc" && reopened.State(b).Sort == null, "Workspace order leaked.");
    var record = reopened.State(a);
    Check(record.Layout == "split" && record.Tabs is ["研究.md", "计划.md"] && record.Unnamed is ["计划.md"]
        && record.Positions?["研究.md"] == new ReadingPosition("rich", 313.5, 21, 3), "Tab position lost.");
    Check(reopened.State(a).Attachments == new AttachmentLocation("workspace", "资料/图片")
        && reopened.State(b).Attachments == null, "Workspace attachment location leaked.");
    Check(File.ReadAllText(legacy) == b && File.Exists(disabled), "Modified old preference backups.");
    File.WriteAllText(registry, "{");
    Reject(() => reopened.Prepare());
    Check(File.ReadAllText(registry) == "{", "Malformed registry overwritten.");
    var v1 = Directory.CreateDirectory(Path.Combine(root, "v1")).FullName;
    File.WriteAllText(Path.Combine(v1, "last-folder.txt"), a);
    var older = new AppData(v1);
    older.Prepare();
    Check(older.Paths.SequenceEqual([a]), "v0.1 upgrade lost the original folder.");
    Console.WriteLine("PASS: Windows v0.1/v0.2.0 migration, disabled updates, partial import, restart, corrupt registry.");
}

static void TestUpdates(string data)
{
    const string name = "Znote-v0.10.0-Windows-x64.exe";
    const string url = "https://github.com/zhenqiiii/znote/releases/download/v0.10.0/" + name;
    const string hash = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    static WindowsRelease? Parse(string version = "0.9.0", string source = url, string digest = hash,
        string tag = "v0.10.0", bool preview = false)
    {
        var asset = new { name, browser_download_url = source, digest, size = 3, state = "uploaded" };
        var json = new { tag_name = tag, draft = false, prerelease = preview, assets = new[] { asset } };
        using var stream = new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(json));
        return WindowsRelease.Parse(stream, version);
    }
    var release = Parse()!;
    Check(release.Version == "0.10.0" && Parse("0.10.0") == null && Parse("1.0.0") == null, "Version order.");
    Reject(() => Parse(source: url + "?alt=1"));
    Reject(() => Parse(digest: ""));
    Reject(() => Parse(preview: true));
    Reject(() => Parse(tag: "v0.10.0-rc"));
    release.Verify(new MemoryStream("abc"u8.ToArray()));
    Reject(() => release.Verify(new MemoryStream("abd"u8.ToArray())));
    Reject(() => release.Verify(new MemoryStream("a"u8.ToArray())));
    var config = new AppData(data);
    using var updates = new WindowsUpdates(config, false);
    Check(updates.Enabled, "Default updates off.");
    updates.SetEnabled(false);
    using var restored = new WindowsUpdates(new AppData(data), false);
    Check(!restored.Enabled, "Failed to persist switch.");
    restored.SetEnabled(true);
    Check(updates.Enabled, "Failed to enable updates.");
    var target = Path.Combine(data, "test.exe");
    File.WriteAllText(target, "original");
    Reject(() => WindowsUpdates.Swap(target, target + ".missing", false));
    Check(File.ReadAllText(target) == "original", "Incomplete rollback.");
}

static void TestNoteCopy(Folder folder, Folder other)
{
    const string path = "原文.md";
    const string original = "![](a.png)\r\n![](b.png)\n";
    File.WriteAllText(folder.Resolve(path, true), original);
    foreach (var name in new[] { "a.png", "b.png" }) File.WriteAllText(folder.Resolve(name, true), name);
    var read = (Document)folder.Perform(new(0, "read", path, folder.Token));
    var note = new CopiedNote("copy", path, ["a.png", "b.png"], [], []);
    var copy = new Folder.FileCopy(folder, path, read.Version, note);
    var plan = new NotePlan("copy", "资料/图", ["1.png", "2.png"], "![](资料/图/1.png)\r\n![](资料/图/2.png)\n");
    Reject(() => other.Paste(copy, "", plan with { Id = "old" }));
    Reject(() => other.Paste(copy, "", plan with { Directory = ".." }));
    Reject(() => other.Paste(copy, "", plan with { Names = ["1.png", "1.png"] }));
    Check(!Directory.Exists(Path.Combine(other.Root, "资料")) && !File.Exists(Path.Combine(other.Root, path)),
        "Partial copy remained on disk.");
    var written = other.Paste(copy, "", plan);
    Check(File.ReadAllText(other.Resolve(written)) == plan.Text, "Copied note was reformatted.");
    Reject(() => other.Paste(copy, "", plan with { Names = ["3.png", "1.png"] }));
    Check(File.ReadAllText(other.Resolve("资料/图/1.png")) == "a.png"
        && !File.Exists(Path.Combine(other.Root, "资料", "图", "3.png")), "Rollback touched another file.");
    File.Delete(folder.Resolve("b.png"));
    Reject(() => other.Paste(copy, "", plan with { Directory = "新" }));
    Check(File.ReadAllText(copy.Source()) == original, "Changed the original.");
    Console.WriteLine("PASS: Windows note and image copies, duplicate names, missing sources, rollback.");
}

static void TestFileActions(Folder folder)
{
    object Send(Request request) => folder.Perform(request with { Token = folder.Token });
    const string copy = "附件 副本.bin";
    Send(new(40, "duplicate", "unknown.bin", Destination: copy));
    Check(File.ReadAllBytes(folder.Resolve(copy)).SequenceEqual(new byte[] {0, 255, 9}), "Binary copy changed.");
    var transfer = new Folder.FileCopy(folder, "unknown.bin");
    var other = new Folder(folder.Resolve("工作"));
    TestNoteCopy(folder, other);
    foreach (var expected in new[] { "unknown.bin", "unknown 副本.bin", "unknown 副本 2.bin" })
    {
        var result = other.Paste(transfer, "");
        Check(result == expected && File.ReadAllBytes(other.Resolve(result)).SequenceEqual(new byte[] { 0, 255, 9 }),
            "Cross-window copy changed bytes or overwrote a file.");
    }
    Check(File.ReadAllBytes(transfer.Source()).SequenceEqual(new byte[] { 0, 255, 9 }), "Source modified.");
    Reject(() => other.Paste(transfer with { Version = "stale" }, ""));
    Reject(() => other.Paste(transfer, "../"));
    Reject(() => other.Paste(transfer with { Path = "工作" }, ""));
    Reject(() => Send(new(41, "duplicate", "unknown.bin", Destination: copy)));
    Reject(() => Send(new(42, "duplicate", "工作", Dir: true, Destination: "工作副本")));
    Reject(() => Send(new(43, "move", copy, Destination: "工作/结果.md")));
    Reject(() => Send(new(44, "move", "工作", Dir: true, Destination: "工作/子目录")));
    Reject(() => Send(new(45, "move", copy, Destination: "../outside")));
    Reject(() => Send(new(46, "trash", "", Dir: true)));
    Reject(() => Send(new(47, "trash", "工作")));
    Reject(() => Send(new(48, "trash", "工作/结果.md", Version:"stale")));
    Reject(() => folder.Perform(new(49, "trash", copy, Token:"old")));
    Send(new(50, "move", copy, Destination: "工作/" + copy));
    Send(new(51, "move", "工作", Dir:true, Destination: "归档"));
    Check(File.Exists(folder.Resolve("归档/" + copy)), "Moved directory lost its files.");
    Check(new RecycleOnly().PreDeleteItem(0, 0) < 0, "Permanent deletion allowed.");
    if (OperatingSystem.IsWindows() && Environment.GetEnvironmentVariable("GITHUB_ACTIONS") == "true")
    {
        Send(new(52, "trash", "归档/" + copy));
        Check(!File.Exists(Path.Combine(folder.Root, "归档", copy)), "Failed to recycle file.");
        Send(new(53, "trash", "归档", Dir: true));
        Check(!Directory.Exists(Path.Combine(folder.Root, "归档")), "Failed to recycle folder.");
    }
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
    if (OperatingSystem.IsWindows()) File.SetCreationTimeUtc(original, DateTimeOffset.FromUnixTimeSeconds(1600000000).UtcDateTime);
    File.SetLastWriteTimeUtc(original, DateTimeOffset.FromUnixTimeSeconds(1700000000).UtcDateTime);
    var before = ((Entry[])Send(new(31, "list", "工作"))).Single();
    Check(before.Modified == 1700000000000 && before.Created > 0, "File timestamps unavailable.");
    var newer = raw + "- [x] 已完成\r\n";
    var version = (string)Send(new(4, "write", path, Version: note.Version, Text: newer));
    var after = ((Entry[])Send(new(32, "list", "工作"))).Single();
    Check(after.Modified > before.Modified, "Saving did not update modification time.");
    if (OperatingSystem.IsWindows()) Check(before.Created == 1600000000000 && after.Created == before.Created, "Creation time changed.");
    Check(Encoding.UTF8.GetBytes(newer).SequenceEqual(File.ReadAllBytes(original)), "Saved bytes differ.");
    Reject(() => Send(new(5, "write", path, Version: note.Version, Text: "overwritten")));
    File.WriteAllText(original, "外部改动");
    Reject(() => Send(new(6, "write", path, Version: version, Text: "stale")));
    Check(File.ReadAllText(original) == "外部改动", "Changed on disk.");
    Reject(() => Send(new(6, "rename", path, Version:version, Name:"忽略.md")));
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
    const string photo = "标注.png";
    byte[] initial = [137,80,78,71,13,10,26,10,0,1];
    byte[] edited = [..initial,2,3,4];
    Send(new(71,"create",photo,Image:Convert.ToBase64String(initial)));
    var imageVersion = ((Document)Send(new(72,"read",photo))).Version;
    var edit = new Request(73,"writeImage",photo,Version:imageVersion,Image:Convert.ToBase64String(edited));
    var editedVersion = (string)Send(edit);
    Reject(() => Send(edit with { Image = Convert.ToBase64String(initial) }));
    Reject(() => Send(edit with { Version = editedVersion, Image = "AQIDBA==" }));
    Reject(() => Send(edit with { Path = "工作/结果.md", Version = ((Document)Send(new(74,"read","工作/结果.md"))).Version }));
    Reject(() => Send(edit with { Path = "../标注.png" }));
    Reject(() => Send(edit with { Path = "missing.png" }));
    Check(File.ReadAllBytes(folder.Resolve(photo)).SequenceEqual(edited), "Image was not updated in place.");
    foreach (var invalid in new[] {"../file", "a\\b", "C:/test", "/file", "file:stream", "nul.txt", "a.", "LPT1"})
        Reject(() => Send(new(15, "create", invalid)));
    Reject(() => folder.Perform(new(16, "list", Token:"old")));
    if (!OperatingSystem.IsWindows())
    {
        Directory.CreateSymbolicLink(Path.Combine(root.FullName, "link"), folder.Resolve("工作"));
        Reject(() => folder.Resolve("link/结果.md"));
    }
    Check(!root.EnumerateFiles("*.tmp",SearchOption.AllDirectories).Any(), "Temporary file left behind.");
    TestFileActions(folder);
    Console.WriteLine("PASS: Windows file operations, Unicode, CRLF, conflicts, paths, move, recycle guards, images, hidden items.");
    TestWorkspaces(root.FullName);
    TestMigration(root.FullName);
    TestUpdates(root.FullName);
    Console.WriteLine("PASS: Windows workspaces, updates, version order, download integrity, rollback.");
}
finally { root.Delete(true); }
