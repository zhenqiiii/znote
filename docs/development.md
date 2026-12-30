# 开发与发布 Znote

macOS 和 Windows 共用 [`src/`](../src/) 中的界面、Markdown 编辑器和保存逻辑。桌面程序负责打开系统窗口和读写本地文件。Mac 端使用 [Swift 和 WebKit](../native/)，Windows 端使用 [C# 和 WebView2](../windows/)。

## 在本地运行

先安装 Node.js 24 或更新版本。如果要运行编辑器测试，还需要本机安装 Chrome。

1. 在仓库根目录运行 `npm ci`，按锁定的版本安装依赖。
2. 运行 `npm run dev`，用浏览器打开终端显示的本地地址。
3. 打开示例笔记《京都散步计划》，选中一段文字。确认选区上方出现格式工具栏。

浏览器预览版的示例数据保存在浏览器中，和桌面版的示例文件相互独立。浏览器无法读取文件创建时间，按创建时间排序、笔记空间和软件更新请在桌面版测试。

## 测试与打包

两端都需要 Git 和 Go 1.25 或更新版本，发布流程使用 Go 1.26。Mac 需要 Apple 命令行开发工具。Windows 需要 .NET 10 SDK，运行桌面程序还需要 WebView2。

| 命令 | 用途 |
| --- | --- |
| `npm test` | 在独立的 Chrome 环境中测试编辑器、空间切换和更新开关，再测试当前平台的本地读写、空间列表、更新包校验和 Git 同步。 |
| `npm run test:sync` | 用两个临时笔记目录和一个独立的本地 Git 仓库测试双向同步、冲突、离线重试、异常回滚及计时规则，无需 GitHub 账号。 |
| `npm run test:win` | 测试 Windows 的文件读写、空间列表、更新包校验和替换失败后的恢复。 |
| `npm run app` | 在 Mac 上生成 `Znote.app`，同时打包支持 Apple 芯片和 Intel 芯片的通用版 ZIP。 |
| `npm run app:win` | 生成内含 .NET 运行库的 Windows x64 EXE。 |

在仓库根目录的 `release/` 中查看打包结果。两个应用都用 [`assets/Znote.png`](../assets/Znote.png) 生成图标。应用和下载文件名共用 [`package.json`](../package.json) 中的版本号。

两端共用 [`sync/`](../sync/) 中的 Go 程序，通过系统 Git 同步。Mac 包内的 `Contents/Helpers/ZnoteSync` 同时支持两种芯片。Windows 将工具嵌入 EXE，运行时解压到应用配置目录的 `sync/bin/`，每次使用前核对 SHA-256。GitHub 授权交给系统 Git 管理。桌面程序通过已打开的空间定位本地目录，界面只能请求预先定义的操作。

## 配置与笔记空间

Mac 使用 `~/Library/Application Support/Znote/`，Windows 使用 `%LOCALAPPDATA%\Znote\`。两端的 [Swift](../native/AppData.swift) 和 [C#](../windows/AppData.cs) 代码使用相同的 JSON 结构。

| 文件 | 保存内容 |
| --- | --- |
| `settings.json` | 配置格式版本、空间显示名、上次打开的空间、自动更新开关和检查时间、侧栏宽度、缩放、隐藏文件选项和通过系统打开的单文件路径。Mac 还会保存窗口位置。 |
| `workspaces.json` | 用户添加的目录绝对路径，按添加顺序排列。示例笔记有独立入口。 |
| `workspaces/<标识>.json` | 单个空间的路径、附件位置、文件排序、收藏、标签顺序、分屏布局、待命名笔记和光标、滚动位置。标识由空间路径的 UTF-8 字节计算 SHA-256 得到，同名目录各自独立。 |
| `sync/<标识>/settings.json` | 当前设备上该空间的仓库地址、分支、同步间隔、暂停状态、最近同步的版本和时间，以及最近 30 条记录。 |

`settings.json` 中的 `theme` 对所有笔记空间生效。可选值为 `light`（浅色）、`dark`（深色）和 `system`（跟随系统）。旧配置没有这一项时，Znote 会跟随系统。切换外观不会改写 Markdown 中的颜色。

`workspaceNames` 按目录绝对路径记录自定义显示名。没有对应记录时，界面使用文件夹原名。切换空间和读写文件始终使用原路径。

首次启动先读取 Mac 的旧系统偏好或 Windows 的 `last-folder.txt` 和 `updates-disabled`。Windows 沿用原来的 `workspaces.json`。[界面启动代码](../src/preferences.ts) 再导入旧版网页存储中的偏好、收藏和上次打开的文件，包括当前没有挂载的空间。迁移只复制记录，只有系统文件夹选择器和原来的空间列表可以授权访问目录。

所有记录写入成功后，程序在 `settings.json` 中写入 `storageVersion: 1`。迁移中断后，程序下次启动会补齐尚未写入的记录。测试时使用独立的临时目录，运行 `npm test` 和 `npm run test:win` 可检查迁移、重复启动和损坏文件保护。

选择已添加的空间时，界面通过 `newWindow` 把路径交给桌面端，由桌面端查找已有窗口或打开新窗口。只有尚未载入空间且没有标签页的空白窗口会通过 `workspace` 直接载入所选目录。在当前窗口换目录或退出之前，界面会等待笔记和配置写入完成。

## 自动更新

两端使用 [GitHub 最新正式版接口](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)，只接受本仓库中版本更高的正式版。请保留 `v主版本.次版本.修订号` 标签和两个文件名格式。例如 `v0.2.0` 对应 `Znote-v0.2.0-macOS-universal.zip` 和 `Znote-v0.2.0-Windows-x64.exe`。

应用会比对 [GitHub 提供的文件大小和 SHA-256 校验值](https://docs.github.com/en/rest/releases/assets)，再核对程序身份和版本。发布包和校验值都来自 GitHub，当前没有独立的开发者签名。自动更新要求程序所在目录可写。Mac 在同一磁盘上交换应用，Windows 在 EXE 旁保留一份以 `.znote-previous` 结尾的上一版备份。

## 发布同一版本的两个桌面程序

[GitHub Actions 发布流程](../.github/workflows/release.yml) 分别在 macOS 和 Windows 上构建和测试。Windows 还会运行 EXE 的临时副本，测试外观切换、软件更新、拖动文件、编辑示例笔记、插入图片和拖动缩放。退出后再核对保存结果和程序校验值。

1. 更新 `package.json` 和 `package-lock.json` 中的版本号。
2. 在[发布说明](../RELEASE.md)的第一行用 `# ` 加中文标题概括本次更新，其余内容作为发布正文。发布流程自动在标题前加上 Znote 和版本号。
3. 将改动推送到 `main`，在[构建记录](https://github.com/zhenqiiii/znote/actions/workflows/release.yml)中确认两端测试通过。
4. 在通过测试的提交上创建并推送对应的 Git 标签。标签由 `v` 和版本号组成，例如版本 `0.1.0` 对应 `v0.1.0`。
5. 在[最新发布页](https://github.com/zhenqiiii/znote/releases/latest)核对中文标题、版本号、Mac ZIP、Windows EXE 和校验文件 `SHA256SUMS.txt`。
6. 用已发布的下载链接更新 [README](../README.md) 中的安装表格和版本号。

推送标签后，GitHub Actions 会再次构建两个程序。只有两端都通过测试，且标签与项目版本号一致，发布流程才会公开两个下载包和 SHA-256 校验文件。
