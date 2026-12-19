<img src="assets/Znote.png" width="88" alt="Znote 图标">

# Znote

在 macOS 和 Windows 上直接打开本地文件夹或 Git 仓库。左侧浏览目录，右侧编辑 Markdown 笔记。笔记、图片、代码和其他文件可以放在一起，打开时无需导入或转换，也不会往目录里添加数据库。

[下载最新版](https://github.com/zhenqiiii/znote/releases/latest) · [查看构建结果](https://github.com/zhenqiiii/znote/actions/workflows/release.yml)

## 下载与开始使用

| 系统 | 下载文件 | 打开方式 |
| --- | --- | --- |
| macOS 14 及以上，Apple 芯片和 Intel | 文件名以 `macOS-universal.zip` 结尾 | 解压后打开 `Znote.app` |
| Windows x64 | 文件名以 `Windows-x64.exe` 结尾 | 直接运行。若系统提示缺少 WebView2，请安装[微软 WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/) |

首版没有使用开发者证书签名，macOS 也未做 Apple 公证，系统可能显示来源提示。

首次打开可以试写示例，点左下角「打开文件夹」切换到自己的笔记。应用会记住上次打开的文件夹。示例保存在 Mac 的 `~/Library/Application Support/Znote/我的笔记/` 或 Windows 的 `%LOCALAPPDATA%\Znote\我的笔记\`。

| 操作 | Mac | Windows |
| --- | --- | --- |
| 打开文件夹 | ⌘ O | Ctrl+O |
| 新建 Markdown 笔记 | ⌘ N | Ctrl+N |
| 按文件名或路径搜索 | ⌘ P | Ctrl+P |
| 立即保存 | ⌘ S | Ctrl+S |

- **调整格式**　选中文字后，横栏会出现在选区附近。可以设置标题、加粗、颜色、高亮、列表和链接。按 Esc 收起。
- **插入内容**　右下角「插入」可以添加图片、表格和代码块。图片副本保存在笔记旁边，用相对路径引用。
- **查看原文**　点「源码」查看或编辑 Markdown。点书本图标切换阅读预览。
- **管理文件**　右击文件夹可以新建子目录和笔记。左下角的设置可以刷新目录、显示隐藏文件。
- **保存**　停止输入约 0.7 秒后自动保存。文件已被其他程序修改时会暂停保存，可以另存副本后再比较。

## 文件兼容性

普通格式使用 Markdown。文字颜色、高亮和下划线用 `<span style="color: red">`、`<mark>`、`<u>` 写在同一个 `.md` 文件内。其他阅读器能否显示样式取决于其对内嵌 HTML 的支持。

- 浏览或切换模式不会改写文件。富文本编辑会重新生成 Markdown，列表符号、空行等排版细节可能变化。要精确保留源文件格式，请用源码模式。
- 部分复杂 HTML、引用式链接和双链笔记会先进入阅读预览，可以切换到源码编辑。预览不会执行笔记里的脚本，也不会自动加载网络图片。
- 可编辑 4 MB 以内的 UTF-8 文本，512 KB 及以上的 Markdown 默认用源码打开。HTML、CSV、JSON 和代码按文本编辑。
- 可预览 24 MB 以内的 JPEG、PNG、GIF、WebP、BMP 和 AVIF 图片。其他二进制文件可以在系统文件管理器中定位。重命名后，文中的相对链接需要手动更新。

## 开发与发布

两端共用 `src/` 中的界面、编辑器、Markdown 处理和保存逻辑。Mac 通过 Swift 和 WebKit 访问本地文件，Windows 使用 C# 和 WebView2。`package.json` 中的版本号用于两个应用和下载文件名，图标统一由 `assets/Znote.png` 生成。

先安装 Node.js 24 或更新版本，在仓库根目录运行 `npm ci`。

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 本地浏览器预览，示例数据保存在浏览器中 |
| `npm test` | 用本机 Chrome 的独立环境测试编辑器，再测试当前平台的文件操作 |
| `npm run app` | Mac 上安装 Apple 命令行开发工具后，构建通用版应用和 ZIP |
| `npm run app:win` | 安装 .NET 10 SDK 后，生成内含 .NET 运行库的 Windows x64 EXE |
| `npm run test:win` | 测试 Windows 版的文件读写逻辑 |

构建产物位于 `release/`。推送到 `main` 时，GitHub Actions 会分别在 macOS 和 Windows 上构建、测试。正式发布前更新版本号和 `RELEASE.md`，再推送与版本号匹配的标签，例如 `v0.1.0`。两端通过后，发布流程才会把两个程序和 SHA-256 校验文件一起公开。
