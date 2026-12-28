# Finch Shell

Open a real interactive terminal inside Finch. It starts in the current workspace and supports full-screen terminal programs, colors, keyboard input, and resize events.

## Usage

Open **Shell** from Finch's Panel launcher, or ask Finch to open a terminal. Every open creates an independent Panel tab and shell process. Use **New tab** to open another terminal tab, and the clear button to clear the visible terminal buffer. Dropping files onto the terminal pastes their paths so terminal apps can use them.

Use the font and theme menus on the right side of the toolbar to change the terminal appearance. Themes include **Follow app**, **Cursor Dark**, **Cursor Light**, **One Dark**, **One Light**, **Catppuccin Mocha**, and **Catppuccin Latte**. Fonts include **System default**, **Iosevka Term**, **JetBrains Mono**, **Cascadia Code**, and **Ubuntu Mono**. Your choices persist and apply to every open terminal panel. Ubuntu Mono uses the Ubuntu Font Licence 1.0. The other bundled fonts are licensed under the SIL Open Font License 1.1.

Select text with the mouse, then copy with `Ctrl+Shift+C` and paste with `Ctrl+Shift+V` (`Cmd+C` and `Cmd+V` on macOS). Plain `Ctrl+C` still sends an interrupt to the running program, as in any terminal.

Right-click a terminal for **Copy**, **Paste**, four-way splits (**Split Right**, **Split Left**, **Split Down**, **Split Up**), and **Close Split**. Every split runs an independent shell in the same working directory. Drag a divider to resize the neighboring terminals; closing a split exits only that split's shell. Press `Ctrl+Shift+X` (`Shift+Cmd+X` on macOS) to close the current split. The split layout and its sizes are restored the next time you open Shell.

Hold `Ctrl` (`Cmd` on macOS) to turn URLs, and local file paths in the output, into underlined links. Clicking a URL opens it in Finch's browser panel; clicking a file path opens the file in Finch's file preview (relative paths resolve against the shell's current directory, and `:line` / `:column` suffixes are ignored). Without the modifier held, the text behaves like ordinary output, so selecting and copying is unaffected.

When Finch opens a terminal for you, it can also type a command at the prompt. The command is left there unexecuted so you can read and edit it before pressing Enter; Finch only runs it immediately when you ask it to.

## Platform support

The package includes native runtimes for macOS (Apple Silicon and Intel), Windows (x64 and ARM64), and Linux (x64, ARM64, ARM, and ia32). Linux variants for both glibc and musl are bundled across supported Node/Electron ABIs, so no compiler or first-launch download is needed.

---

# Finch 终端

直接在 Finch 中打开真正的交互式终端。终端默认从当前工作区启动，支持全屏终端程序、彩色输出、键盘输入与窗口尺寸同步。

## 使用方式

从 Finch 的 Panel 启动器打开「终端」，也可以直接让 Finch 打开终端。每次打开都会新建独立的 Panel 标签和 shell 进程。使用「新建标签页」再打开一个终端标签，使用清空按钮清除当前可见缓冲区。把文件拖到终端上会把文件路径粘贴到输入中，供终端程序使用。

工具栏右侧的字体和主题菜单可以切换终端外观。主题包括**跟随应用**、**Cursor Dark**、**Cursor Light**、**One Dark**、**One Light**、**Catppuccin Mocha** 和 **Catppuccin Latte**；字体包括**系统默认**、**Iosevka Term**、**JetBrains Mono**、**Cascadia Code** 和 **Ubuntu Mono**。选择会保存，并对所有打开的终端面板生效。Ubuntu Mono 采用 Ubuntu Font Licence 1.0，其余随包字体采用 SIL Open Font License 1.1 授权。

用鼠标选中文本后，可用 `Ctrl+Shift+C` 复制、`Ctrl+Shift+V` 粘贴（macOS 为 `Cmd+C` 与 `Cmd+V`）。单独的 `Ctrl+C` 仍然向正在运行的程序发送中断信号，与常规终端一致。

右键终端可使用**复制**、**粘贴**、四向分屏（右、左、下、上）和**关闭分屏**。每个分屏都在同一工作目录中运行独立的 shell。拖动分隔线可调整相邻终端的大小；关闭分屏只会结束该分屏的 shell。按 `Ctrl+Shift+X`（macOS 为 `Shift+Cmd+X`）关闭当前分屏。分屏布局与大小会保存，下次打开终端时恢复。

按住 `Ctrl`（macOS 为 `Cmd`），输出中的网址和本地文件路径会变成带下划线的链接。点击网址在 Finch 的浏览器面板中打开；点击文件路径在 Finch 的文件预览中打开（相对路径按 shell 当前目录解析，`:行号` / `:列号` 后缀会被忽略）。不按修饰键时它与普通文本无异，不影响选中和复制。

Finch 为你打开终端时，还可以把一条命令直接敲在提示符上。命令默认不会执行，你可以先看清楚、改一改再回车；只有你明确要求时，Finch 才会直接运行它。

## 平台支持

安装包内置 macOS（Apple Silicon 与 Intel）、Windows（x64 与 ARM64）及 Linux（x64、ARM64、ARM、ia32）的原生运行时。Linux 同时包含 glibc 和 musl 版本以及受支持的 Node/Electron ABI，无需编译器，也不会在首次启动时下载依赖。
