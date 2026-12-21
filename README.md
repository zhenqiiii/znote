<p align="center">
  <img src="assets/Znote.png" width="80" alt="Znote 应用图标">
</p>

<h1 align="center">Znote</h1>

<p align="center">把本地文件夹当作笔记本。在 macOS 和 Windows 上用富文本编辑器读写普通的 <code>.md</code> 文件。</p>

<p align="center">
  <a href="https://github.com/zhenqiiii/znote/releases/latest"><strong>下载最新版</strong></a> ·
  <a href="#写下第一篇笔记">快速上手</a> ·
  <a href="docs/guide.md">使用指南</a> ·
  <a href="docs/development.md">开发与发布</a>
</p>

直接打开一篇 Markdown 笔记，或把整个文件夹、Git 仓库作为笔记空间。Znote 把修改写回本地文件，无需导入、注册账号或连接云服务。

![Znote 编辑界面。左侧是收藏和文件目录，顶部并排打开《京都散步计划》和《行李清单》。选中文字后，浮动工具栏出现在正文上方。](docs/editor.png)

## 核心功能

- **写作和排版**　新建富文本笔记时，第一行默认为一级标题，按回车就能写正文。Znote 会用第一行生成文件名。悬停在标题上可以查看级别。在富文本的空白行输入 `》` 就能写引用。选中文字可以设置颜色和高亮，也可以切换到源码或阅读预览。
- **多标签页**　拖动标签调整顺序。下次启动时，Znote 会恢复标签、阅读位置和光标。每个笔记空间单独保存这些设置。
- **搜索和替换**　按文件名、路径或正文搜索。点击高亮片段就能跳到对应段落。文内查找支持区分大小写，富文本和源码模式都能单个或全部替换。
- **图片和链接**　粘贴或拖入本地图片，拖动图片边缘调整大小。在 Znote 中移动或重命名文件时，程序会重新计算链接。涉及其他笔记时，会先请你确认。
- **自动保存和刷新**　外部文件变化后，侧栏自动更新。当前笔记有未保存的修改时，Znote 会提示冲突并保留编辑内容。
- **外观和缩放**　可跟随系统切换深浅色。点右下角的加减号，侧栏、标签、菜单、工具栏和正文会一起缩放，范围为 70% 到 180%。
- **导出和打印**　从右上角「更多操作」导出 PDF 或打开系统打印窗口，输出只包含笔记正文。

## 下载并安装

根据你的操作系统下载 Znote v0.4.4 安装包。如需查看历史版本或 `SHA256SUMS.txt` 校验文件，见 [发布记录](https://github.com/zhenqiiii/znote/releases)。

| 系统要求 | 下载包 | 安装与启动方式 |
| --- | --- | --- |
| macOS 14 及以上（Apple 芯片 / Intel 芯片） | [Mac 通用版（ZIP）](https://github.com/zhenqiiii/znote/releases/download/v0.4.4/Znote-v0.4.4-macOS-universal.zip) | 解压后将 `Znote.app` 拖到 **应用程序** 文件夹中打开。 |
| Windows x64 | [Windows 版（EXE）](https://github.com/zhenqiiii/znote/releases/download/v0.4.4/Znote-v0.4.4-Windows-x64.exe) | 放入自己拥有写入权限的固定文件夹后双击运行。如果提示缺少 WebView2，先安装 [微软 WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。 |

> [!NOTE]
> 安装包未使用开发者证书签名，也未经过 Apple 公证。首次打开时，系统可能提示无法验证开发者身份。

如果你正在从旧版升级（特别是 Mac v0.2.0 至 v0.3.1 或任意平台的 v0.1.x），升级前先阅读 [升级旧版本](docs/guide.md#升级旧版本)。

## 写下第一篇笔记

首次启动时，可以用内置示例《京都散步计划》试写。也可以把一个 `.md` 文件拖进窗口，单独打开它，所在文件夹不会加入笔记空间。

1. 点击左上角的空间名称，选择 **打开文件夹…**，选中自己的本地笔记目录或 Git 仓库。
2. 在 macOS 上按 `⌘ N`，在 Windows 上按 `Ctrl+N`。Znote 会打开空白的「未命名笔记」。想跳过标题，可以先按一次回车。
3. 在第一行输入标题「读书记录」，按回车后写「今天读完了第一章」。选中「第一章」，点击浮动工具栏中的 **高亮**。
4. 停止输入约 0.7 秒后，Znote 会自动保存。文件名会变为「读书记录.md」。如果已有同名文件，Znote 会自动加上编号。手动改名后，文件名就由你决定。

想找回这句话，可以按 `⌘ Shift F` 或 `Ctrl+Shift+F` 搜索「第一章」。在当前笔记里查找和替换，按 `⌘ F` 或 `Ctrl+F`。

## 文件兼容性

- 标题、列表、加粗、斜体、表格和代码块使用标准 Markdown 语法。
- 图片宽度、文字颜色、高亮和下划线使用内嵌 HTML 保存，例如 `<span style="color: red">红色</span>`、`<mark>高亮</mark>`、`<u>下划线</u>` 和 `<img src="assets/image.png" alt="image.png" width="360">`。
- 只浏览文件或切换模式不会改写原文件。富文本编辑可能调整空行和列表符号，需要保留原有排版时使用 **源码** 模式编辑。
- 本地图片使用相对路径引用。用其他软件移动或重命名文件后，侧栏会刷新，笔记里的链接需要手动检查。
- 阅读预览不会执行笔记中的脚本，也不会自动加载网络图片。

| 文件类型 | 打开方式与限制 |
| --- | --- |
| Markdown 笔记 | 512 KB 及以上默认以源码打开。含复杂 HTML、引用式链接或双链的笔记可能先进入阅读预览，可切换到源码编辑。 |
| 文本与代码文件 | 支持编辑 4 MB 以内的 UTF-8 文本，包括 Markdown、HTML、CSV、JSON 和常见代码文件。 |
| 本地图片 | 支持预览 24 MB 以内的 JPEG、PNG、GIF、WebP、BMP 和 AVIF 图片。 |
| 其他文件 | 在左侧目录中显示文件名，并支持在系统文件管理器中定位。 |

关于附件目录设置和兼容性细节，见 [使用指南：文件兼容性](docs/guide.md#文件兼容性)。

## 更多文档

- [使用指南](docs/guide.md)　查看笔记空间、全部快捷键、目录与拖拽操作、图片缩放、外观切换、附件存放位置、自动更新、旧版升级和配置备份。
- [开发与发布](docs/development.md)　了解项目架构、本地开发运行、双端自动化测试、应用打包和 GitHub Actions 发布流程。
- [发布记录](https://github.com/zhenqiiii/znote/releases)　浏览历史版本的更新说明和安装包。
