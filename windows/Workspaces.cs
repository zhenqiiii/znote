using System.Text.Json;

namespace Znote;

internal sealed class Workspaces(string data)
{
    private readonly string file = Path.Combine(data, "workspaces.json");
    private readonly string last = Path.Combine(data, "last-folder.txt");
    private static readonly StringComparer Comparer = StringComparer.OrdinalIgnoreCase;
    public string? Last => File.Exists(last) ? File.ReadAllText(last) : null;

    public string[] Paths
    {
        get
        {
            if (!File.Exists(file)) return [];
            try { return JsonSerializer.Deserialize<string[]>(File.ReadAllText(file)) ?? []; }
            catch (JsonException) { return []; }
        }
    }

    private void Save(string[] paths)
    {
        var temp = file + "." + Guid.NewGuid().ToString("N");
        try
        {
            File.WriteAllText(temp, JsonSerializer.Serialize(paths));
            File.Move(temp, file, true);
        }
        finally { File.Delete(temp); }
    }

    public (string Id, string[] Paths) Remember(string path, bool sample)
    {
        var paths = Paths;
        var saved = paths.FirstOrDefault(p => Comparer.Equals(p, path));
        if (!sample && saved == null)
        {
            paths = [.. paths, path];
            Save(paths);
        }
        var id = saved ?? path;
        File.WriteAllText(last, id);
        return (id, paths);
    }

    public string Resolve(string path) =>
        Paths.FirstOrDefault(saved => Comparer.Equals(saved, path))
            ?? throw new IOException("此目录不在笔记空间列表中，请重新选择。");

    public string[] Forget(string path)
    {
        var paths = Paths.Where(p => !Comparer.Equals(p, path)).ToArray();
        Save(paths);
        return paths;
    }
}
