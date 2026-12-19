<p align="center">
  <img src="assets/Znote.png" width="80" alt="Znote 图标">
</p>

<h1 align="center">Znote</h1>

<p align="center">把本地文件夹当作笔记本。在 macOS 和 Windows 上用富文本编辑器读写普通的 <code>.md</code> 文件。</p>

<p align="center">
  <a href="https://github.com/zhenqiiii/znote/releases/latest"><strong>下载最新版</strong></a> ·
  <a href="#写下第一篇笔记">快速上手</a> ·
  <a href="#文件兼容性">文件兼容性</a> ·
  <a href="docs/development.md">开发与发布</a>
</p>

![Znote 编辑界面。左侧目录里有 Markdown 笔记、图片和 CSV 文件，右侧选中文字后，格式工具栏出现在选区上方。](docs/editor.png)

## 下载与安装

根据你的系统选择 Znote v0.1.1 的下载包。其他版本见[发布记录](https://github.com/zhenqiiii/znote/releases)。

| 系统 | 下载 | 打开方式 |
| --- | --- | --- |
| macOS 14 及以上 | [Mac 通用版（ZIP）](https://github.com/zhenqiiii/znote/releases/download/v0.1.1/Znote-v0.1.1-macOS-universal.zip) | 解压后打开 `Znote.app`。Apple 芯片和 Intel 芯片共用一个包。 |
| Windows x64 | [Windows 版（EXE）](https://github.com/zhenqiiii/znote/releases/download/v0.1.1/Znote-v0.1.1-Windows-x64.exe) | 双击运行。如果提示缺少 WebView2，先安装[微软 WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。 |

本版未使用开发者证书签名，也未经过 Apple 公证。首次打开时，系统可能提示无法验证开发者身份。

## 写下第一篇笔记

首次打开时，你可以用《京都散步计划》试写。要整理自己的笔记，直接打开本地文件夹或 Git 仓库。无需导入，Znote 会保留原有目录结构，也不会在里面创建数据库。

1. 点击左下角的 **打开文件夹**，选择你的笔记目录。左侧会列出笔记、图片、代码等文件。
2. 在 Mac 上按 `⌘ N`，在 Windows 上按 `Ctrl+N`。输入笔记名，点击 **创建**。如果已有笔记，也可以直接点击左侧的 `.md` 文件。
3. 在右侧输入「今天读完了第一章」。选中「第一章」，点击选区上方工具栏里的 **高亮**。按 `Esc` 可以收起工具栏。
4. 等右上角出现表示已保存的绿色对勾，点击右下角的 **源码**。你会看到 `今天读完了<mark>第一章</mark>`，文字和高亮样式都在同一个 `.md` 文件里。

停止输入约 0.7 秒后，Znote 会自动保存。如果其他程序改过这份文件，Znote 会暂停保存。点击 **另存副本** 可以保留两份内容，再对照修改。

## 常用操作

Mac 使用 `⌘` 键，Windows 使用 `Ctrl` 键。

| 操作 | macOS | Windows |
| --- | --- | --- |
| 打开文件夹 | `⌘ O` | `Ctrl+O` |
| 新建笔记 | `⌘ N` | `Ctrl+N` |
| 按文件名或路径搜索 | `⌘ P` | `Ctrl+P` |
| 立即保存 | `⌘ S` | `Ctrl+S` |

**编辑与阅读**　选中文字后，可以设置标题、加粗、颜色、列表或链接。点击右下角的 **插入** 添加图片、表格或代码块。点击书本图标进入 **阅读预览**。

**管理目录**　右击文件夹可以新建笔记或子文件夹。点击左下角的 **文件夹设置** 可以刷新目录或显示隐藏文件。下次启动时，Znote 会打开你上次使用的文件夹。

<details>
<summary>示例笔记保存在什么位置？</summary>

切换到自己的文件夹后，点击左上角的文件夹名称，选择 **打开示例笔记** 即可返回。示例保存在本机的应用数据目录中。

- macOS 使用 `~/Library/Application Support/Znote/我的笔记/`
- Windows 使用 `%LOCALAPPDATA%\Znote\我的笔记\`

</details>

## 文件兼容性

标题、列表和加粗使用 Markdown。文字颜色、高亮和下划线用内嵌 HTML 保存，例如 `<span style="color: red">红色</span>`、`<mark>高亮</mark>` 和 `<u>下划线</u>`。其他阅读器是否显示这些样式，取决于它们对 HTML 的支持。

**只浏览文件或切换模式不会改写原文。** 富文本编辑可能调整空行和列表符号。如果需要保留原有排版，使用 **源码** 模式编辑。

文件类型和大小决定了可以使用的编辑与预览功能。

| 文件 | 打开方式和限制 |
| --- | --- |
| Markdown 笔记 | 512 KB 及以上默认打开源码。含复杂 HTML、引用式链接或双链的笔记可能先进入阅读预览，可切换到源码编辑。 |
| 文本和代码 | 支持编辑 4 MB 以内的 UTF-8 文本，包括 Markdown、HTML、CSV、JSON 和代码文件。 |
| 本地图片 | 可预览 24 MB 以内的 JPEG、PNG、GIF、WebP、BMP 和 AVIF 图片。 |
| 其他文件 | 可以在目录中查看文件名，并在访达或文件资源管理器中定位。 |

插入本地图片时，Znote 会把图片复制到笔记所在的文件夹，用相对路径引用。移动笔记时记得一起移动图片。重命名文件后，需要手动更新指向它的链接。

阅读预览不会执行笔记里的脚本，也不会自动加载网络图片。
