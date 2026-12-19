# 开发与发布 Znote

macOS 和 Windows 共用 [`src/`](../src/) 中的界面、Markdown 编辑器和保存逻辑。桌面程序负责打开系统窗口和读写本地文件。Mac 端使用 [Swift 和 WebKit](../native/)，Windows 端使用 [C# 和 WebView2](../windows/)。

## 在本地运行

先安装 Node.js 24 或更新版本。如果要运行编辑器测试，还需要本机安装 Chrome。

1. 在仓库根目录运行 `npm ci`，按锁定的版本安装依赖。
2. 运行 `npm run dev`，用浏览器打开终端显示的本地地址。
3. 打开示例笔记《京都散步计划》，选中一段文字。确认选区上方出现格式工具栏。

浏览器预览版的示例数据保存在浏览器中，和桌面版的示例文件相互独立。

## 测试与打包

根据目标平台安装开发工具。Mac 需要 Apple 命令行开发工具。Windows 需要 .NET 10 SDK，运行桌面程序还需要 WebView2。

| 命令 | 用途 |
| --- | --- |
| `npm test` | 在独立的 Chrome 环境中测试编辑器，再测试当前平台的文件操作。 |
| `npm run test:win` | 单独测试 Windows 版的文件读写逻辑。 |
| `npm run app` | 在 Mac 上生成 `Znote.app`，同时打包支持 Apple 芯片和 Intel 芯片的通用版 ZIP。 |
| `npm run app:win` | 生成内含 .NET 运行库的 Windows x64 EXE。 |

在仓库根目录的 `release/` 中查看打包结果。两个应用都用 [`assets/Znote.png`](../assets/Znote.png) 生成图标。应用和下载文件名共用 [`package.json`](../package.json) 中的版本号。

## 发布同一版本的两个桌面程序

[GitHub Actions 发布流程](../.github/workflows/release.yml) 分别在 macOS 和 Windows 上构建和测试。Windows 还会运行打包后的 EXE，检查设置菜单、编辑示例笔记，并在窗口关闭后核对保存的内容。

1. 更新 `package.json` 和 `package-lock.json` 中的版本号。
2. 在[发布说明](../RELEASE.md)的第一行用 `# ` 加中文标题概括本次更新，其余内容作为发布正文。发布流程自动在标题前加上 Znote 和版本号。
3. 将改动推送到 `main`，在[构建记录](https://github.com/zhenqiiii/znote/actions/workflows/release.yml)中确认两端测试通过。
4. 在通过测试的提交上创建并推送对应的 Git 标签。标签由 `v` 和版本号组成，例如版本 `0.1.0` 对应 `v0.1.0`。
5. 在[最新发布页](https://github.com/zhenqiiii/znote/releases/latest)核对中文标题、版本号、Mac ZIP、Windows EXE 和校验文件 `SHA256SUMS.txt`。
6. 用已发布的下载链接更新 [README](../README.md) 中的安装表格和版本号。

推送标签后，GitHub Actions 会再次构建两个程序。只有两端都通过测试，且标签与项目版本号一致，发布流程才会公开两个下载包和 SHA-256 校验文件。
