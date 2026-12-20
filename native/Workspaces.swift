import Foundation

struct Workspaces {
    let defaults: UserDefaults
    private let key = "workspaces"

    var paths: [String] { defaults.stringArray(forKey: key) ?? [] }

    func remember(_ path: String, sample: Bool) {
        defaults.set(path, forKey: "folder")
        if !sample && !paths.contains(path) {
            defaults.set(paths + [path], forKey: key)
        }
    }

    func resolve(_ path: String) throws -> URL {
        // Only a previous native folder selection can grant access to a root.
        guard paths.contains(path) else { throw NoteError("此目录不在笔记空间列表中，请重新选择。") }
        let url = URL(fileURLWithPath: path, isDirectory: true)
        guard url.resolvingSymlinksInPath().standardizedFileURL.path == path else {
            throw NoteError("目录位置已改变，请重新选择。")
        }
        return url
    }

    func forget(_ path: String) -> [String] {
        defaults.set(paths.filter { $0 != path }, forKey: key)
        return paths
    }
}
