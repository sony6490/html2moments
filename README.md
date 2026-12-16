# html2moments

**把 HTML 转成适合发微信朋友圈的图片卡 —— 全程本地、0 token。**

Purely local: no model calls, no cloud APIs, no network requests, no npm dependencies. Only Node 22+ (native `WebSocket`) and a local Chrome / Edge installation.

## 快速开始

1. 给源 HTML 的每个卡片容器加 `data-card` 标记：

   ```html
   <section data-card="三条结论"> ... </section>
   ```

   `data-card` 的值会作为卡片标题；不写则依次尝试 `data-title`、卡片内首个 `h1/h2`，最后用「卡片N」。

   脚本型页面（如幻灯片、SPA）会在运行时改写 DOM，可能把 `data-card` 剥掉。此时不要改源文件，直接用 `--selector` 指定稳定的选择器，例如：

   ```bash
   node html2moments.js --selector "section.slide" --limit 9 input.html
   ```

2. Windows 下把 html 文件拖到 `一键生成朋友圈图片.bat` 上（可拖多个文件）；或命令行运行：

   ```bash
   node html2moments.js input.html
   ```

3. 图片输出到 `<html所在目录>/moments-images/`，含 `card01.png` … 和 `预览.html`。

如果源 HTML 没有标记，先跑：

```bash
node html2moments.js --bootstrap input.html
```

生成 `input.cards.html`。**请人工确认标记位置后再用它作为输入**——自动标记只是省事，不保证语义正确。

## 参数

| 参数 | 含义 | 默认 |
|---|---|---|
| `--bootstrap` | 生成带 `data-card` 标记的副本，不直接出图 | — |
| `--selector CSS` | 指定卡片选择器；脚本型页面可用 `section.slide` 等 | `[data-card]` |
| `--limit N` | 只取前 N 张（如 14 页幻灯片取前 9 页做九宫格） | 全部 |
| `--long` | 输出一张完整长图 | — |
| `--grid` | 输出多张方图（上限 9 张） | 默认 |
| `--width N` / `--height N` | 卡片尺寸 | 1080 / 1080 |
| `--min-font N` | 手机可读字号下限 | 20 |
| `--theme PATH` / `--no-theme` | 可读性主题（默认 `theme.css`，只覆盖字号/行高）；`--no-theme` 保留原文样式 | 开启 |
| `--shrink` | 显式允许溢出时缩字号（默认硬失败） | 关 |
| `--out DIR` | 输出目录 | `<html目录>/moments-images` |
| `--chrome PATH` | 指定浏览器路径 | 自动探测 Chrome / Edge |
| `--doctor` | 环境自检 | — |
| `-h`, `--help` | 帮助 | — |

## 设计口径（为什么要这样）

- **只认明确标记，不自动猜**：JS 渲染页、CSS 多栏布局靠自动抽取必然错位，而且错得不明显。默认认 `[data-card]`；脚本型页面用 `--selector` 指定稳定选择器，无匹配则直接失败并提示 bootstrap。
- **渲染原始 HTML**：保留原 `<head>` 样式和相对路径，不抽取正文、不重写 CSS。脚本标签会被剥离以避免重入副作用。
- **方图 1080×1080**：朋友圈九宫格会把非方图居中裁成正方形，标题和页码正好被切掉；方图不会。超过 9 张直接失败并建议改 `--long`。
- **溢出硬失败**：静默缩字号会产出手机上根本看不清的图，用户却看不出来。`--shrink` 需显式开启，且受字号下限约束，每次缩放都写入 `manifest.json`。
- **诊断完整**：UTF-8 日志、非零退出码、`--doctor` 自检；浏览器路径自动探测、调试端口自动分配，避免「点了没反应」。

## 输出

- `card01.png` … `card09.png`，或 `--long` 的 `long-image.png`
- `manifest.json`：卡数、尺寸、每张的标题 / 溢出像素 / 缩放比例 / 最小字号
- `预览.html`：本地缩略图预览

## 故障排查

| 报错 | 处理 |
|---|---|
| `未找到匹配元素` | 先 `--bootstrap` 并人工确认；若页面脚本会改写 DOM，改用 `--selector`（如 `section.slide`） |
| `内容溢出 Npx` | 报错会列出撑高的子元素（如 `table:1156px`），据此拆分该卡；确需压缩用 `--shrink` |
| `字号低于下限` | 原文 12px 小字由默认 `theme.css` 提到可读区间；仍失败说明内容太密，精简文案 |
| `超过 9 张` | 精简到 9 张或改 `--long` |
| `Chrome CDP 未能启动` | 跑 `--doctor`，或用 `--chrome` 指定浏览器路径 |

日志写入仓库目录的 `运行日志.txt`，浏览器 profile 写入 `.profile/`（均已在 `.gitignore` 中）。

## 必须说清的取舍

「0 token」和「自动把长文压缩成 9 张可读方图」不可兼得——压缩需要语义判断。工具只做忠实渲染和硬闸门：内容过密的卡会被拒绝出图，并告诉你超了多少像素。解决办法只有三种：手工拆成更小的卡、用 `--height 1440`（非方图，九宫格会裁切）、或用 `--long` 出长图。这比静默出一张手机上没法看的图安全得多。

## 许可

MIT —— 见 [LICENSE](LICENSE)。
