using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Unicode;

namespace Znote;

internal sealed record Settings(int? StorageVersion = null, string? LastFolder = null, bool? AutomaticUpdates = null,
    string? WindowFrame = null, bool? Hidden = null, double? Width = null, int? Zoom = null, long? CheckedUpdates = null,
    Dictionary<string, string>? WorkspaceNames = null, string? Theme = null, Dictionary<string, string[]>? OpenFiles = null,
    string? Accent = null)
{
    // Editor messages cannot change the root, update policy or migration state.
    public Settings Apply(Settings patch) => this with
    {
        Hidden = patch.Hidden ?? Hidden,
        Width = patch.Width is >= 205 and <= 410 ? patch.Width : Width,
        Zoom = patch.Zoom is >= 70 and <= 180 ? patch.Zoom : Zoom,
        CheckedUpdates = patch.CheckedUpdates is >= 0 ? patch.CheckedUpdates : CheckedUpdates,
        WorkspaceNames = patch.WorkspaceNames ?? WorkspaceNames,
        Theme = patch.Theme is "light" or "dark" or "system" ? patch.Theme : Theme,
        Accent = patch.Accent is "teal" or "blue" or "purple" or "rose" or "orange" or "green" or "slate" ? patch.Accent : Accent
    };
}

internal sealed record AttachmentLocation(string Anchor, string Path);
internal sealed record ReadingPosition(string Mode, double Scroll, int Cursor, int Block);
internal sealed record WorkspaceState(string Path, string[]? Stars = null, string? Last = null, string? Sort = null,
    AttachmentLocation? Attachments = null, string[]? Tabs = null, string[]? Unnamed = null,
    Dictionary<string, ReadingPosition>? Positions = null, string? Layout = null);

internal sealed class AppData(string directory)
{
    private static readonly JsonSerializerOptions Format = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Encoder = JavaScriptEncoder.Create(UnicodeRanges.All)
    };
    private static readonly StringComparer Comparer = StringComparer.OrdinalIgnoreCase;
    private readonly Lock settingsLock = new();
    private readonly string config = Path.Combine(directory, "settings.json");
    private readonly string registry = Path.Combine(directory, "workspaces.json");
    private readonly string states = Path.Combine(directory, "workspaces");
    public string Root => directory;
    public string Sample => Path.Combine(directory, "我的笔记");

    private static T Read<T>(string file) where T : class
    {
        try { return JsonSerializer.Deserialize<T>(File.ReadAllText(file), Format) ?? throw new JsonException(); }
        catch (JsonException e) { throw new InvalidDataException($"无法读取 {Path.GetFileName(file)}，原配置已保留。", e); }
    }

    private static void Save<T>(string file, T value)
    {
        var temp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(stream, value, Format);
                stream.Flush(true);
            }
            File.Move(temp, file, true);
        }
        finally { File.Delete(temp); }
    }

    public Settings Preferences { get { lock (settingsLock) return Read<Settings>(config); } }
    public string[] Paths => Read<string[]>(registry);

    public Settings Prepare()
    {
        var store = Directory.CreateDirectory(states);
        if (store.Attributes.HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("笔记空间配置目录不能是链接。");
        var exists = File.Exists(config);
        var last = Path.Combine(directory, "last-folder.txt");
        var initial = exists ? Preferences : new Settings(
            LastFolder: File.Exists(last) ? File.ReadAllText(last) : null,
            AutomaticUpdates: !File.Exists(Path.Combine(directory, "updates-disabled")));
        if (File.Exists(registry)) _ = Paths;
        else
        {
            // v0.1 saved only the last folder. A v0.2.0 registry is already in the new format.
            string[] paths = initial.LastFolder is string path && !Comparer.Equals(path, Sample) ? [path] : [];
            Save(registry, paths);
        }
        if (!exists) Save(config, initial);
        return initial;
    }

    public void Update(Func<Settings, Settings> edit)
    {
        lock (settingsLock) Save(config, edit(Preferences));
    }

    public Settings Migrate(Settings prefs, WorkspaceState[] records)
    {
        var current = Preferences;
        if (current.StorageVersion != null) return current;
        foreach (var record in records)
        {
            if (string.IsNullOrEmpty(record.Path)) continue;
            var file = StateFile(record.Path);
            if (!File.Exists(file)) Save(file, record);
        }
        // A partial import is retried on next launch. Never replace an existing workspace state.
        var result = current.Apply(prefs) with { StorageVersion = 1 };
        Save(config, result);
        return result;
    }

    private string StateFile(string path) =>
        Path.Combine(states, Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(path))) + ".json");

    public WorkspaceState State(string path)
    {
        var file = StateFile(path);
        if (!File.Exists(file)) return new(path);
        var value = Read<WorkspaceState>(file);
        if (value.Path != path) throw new InvalidDataException("笔记空间配置与目录不匹配。");
        return value;
    }

    public void SaveState(WorkspaceState patch)
    {
        var current = State(patch.Path);
        Save(StateFile(patch.Path), current with
        {
            Stars = patch.Stars ?? current.Stars,
            Last = patch.Last ?? current.Last,
            Sort = patch.Sort ?? current.Sort,
            Attachments = patch.Attachments ?? current.Attachments,
            Tabs = patch.Tabs ?? current.Tabs,
            Layout = patch.Layout ?? current.Layout,
            Unnamed = patch.Unnamed ?? current.Unnamed,
            Positions = patch.Positions ?? current.Positions
        });
    }

    public (string Id, string[] Paths, WorkspaceState State) Remember(string path, bool sample, bool restoring = false)
    {
        var paths = Paths;
        var saved = paths.FirstOrDefault(p => Comparer.Equals(p, path));
        var id = saved ?? path;
        var state = State(id);
        if (!sample && saved == null)
        {
            paths = [.. paths, path];
            Save(registry, paths);
        }
        var last = Preferences.LastFolder;
        if (last != id && !(restoring && sample && last != null)) Update(s => s with { LastFolder = id });
        return (id, paths, state);
    }

    public string Resolve(string path) =>
        Paths.FirstOrDefault(saved => Comparer.Equals(saved, path))
            ?? throw new IOException("此目录不在笔记空间列表中，请重新选择。");

    public string[] Forget(string path)
    {
        var paths = Paths.Where(p => !Comparer.Equals(p, path)).ToArray();
        Save(registry, paths);
        return paths;
    }
}
