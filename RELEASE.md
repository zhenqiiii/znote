# 统一应用数据目录，自动迁移旧版配置

首次打开 v0.2.1 时，Znote 会自动迁移笔记空间列表、上次打开的空间、每个空间的收藏和上次查看的文件，还会保留侧栏宽度、缩放比例、隐藏文件显示选项和自动更新设置。**笔记和图片都留在原目录，无需重新导入。**

## 配置保存在哪里

- macOS 使用 `~/Library/Application Support/Znote/`
- Windows 使用 `%LOCALAPPDATA%\Znote\`

两端都将全局设置放在 `settings.json`，将空间列表放在 `workspaces.json`。每个空间的收藏和阅读记录单独保存在 `workspaces/` 中。同名文件夹也能分别记录。

迁移成功后，Znote 从新配置读取数据。已迁移的旧设置会保留在原处，后续启动不会用旧值覆盖新设置。如果启动时外接硬盘未连接，Znote 会暂时打开示例笔记，保留上次使用的空间。

## 如何升级

- v0.2.0 用户可以等待自动更新，或在左下角的「文件夹设置 → 软件更新」中点击「检查更新」。
- v0.1.x 用户请先保存笔记并退出旧版，再下载对应的文件。

| 系统 | 下载文件 | 使用方法 |
| --- | --- | --- |
| macOS 14 及以上 | `Znote-v0.2.1-macOS-universal.zip` | 解压后将 `Znote.app` 拖到「应用程序」。支持 Apple 芯片和 Intel 芯片。 |
| Windows x64 | `Znote-v0.2.1-Windows-x64.exe` | 放在自己能写入的固定目录，双击运行。若缺少 WebView2，请安装[微软 WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。 |

本版未使用开发者证书签名，也未经过 Apple 公证。首次打开时系统可能显示来源提示。可以用 `SHA256SUMS.txt` 核对下载文件的完整性。
