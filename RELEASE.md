# 修复选中图片后按 Shift+Enter 误删图片的问题

- 在富文本编辑器里选中图片，按 `Shift+Enter` 会在图片下方新起一行，光标移到新行。图片和后面的文字都会保留。
- 刚粘贴图片就按 `Shift+Enter`，再撤销一次，只会撤销换行，图片仍在原处。

## 如何升级

Mac v0.3.2 及以上版本和 Windows v0.2.0 及以上版本可在「软件更新」中点击「检查更新」，或等待自动更新。

**Mac 旧版（v0.2.0 至 v0.3.1）用户**请避开「重启并更新」按钮。开启自动更新，等 v0.5.11 显示「已就绪」，确认笔记已保存，按 `⌘Q` 退出，安装完成后再打开 Znote。

v0.1.x 用户需手动升级。请先保存笔记并退出旧版，再下载对应的文件替换旧程序。

| 系统 | 下载文件 | 使用方法 |
| --- | --- | --- |
| macOS 14 及以上 | `Znote-v0.5.11-macOS-universal.zip` | 解压后将 `Znote.app` 拖到「应用程序」。支持 Apple 芯片和 Intel 芯片。 |
| Windows x64 | `Znote-v0.5.11-Windows-x64.exe` | 放在自己能写入的固定目录，双击运行。若缺少 WebView2，请安装[微软 WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。 |

本版未使用开发者证书签名，也未经过 Apple 公证。首次打开时系统可能显示来源提示。可以用 `SHA256SUMS.txt` 核对下载文件的完整性。
