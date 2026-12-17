# html2moments

**把任意 HTML 一键转成适合发微信朋友圈的图片卡 —— 本地运行、0 token、无需选模式。**

Purely local: no model calls, no cloud APIs, no npm dependencies. Only Node 22+ (native `WebSocket`; 实测 v25.2.1) and a local Chrome / Edge installation (实测 Chrome 158). 唯一的网络用途是**抓取你指定的目标网页**；本地文件转换完全离线。目前仅支持 Windows。

> 当前版本 v0.2.14 · 交接与已知问题见 [`AGENTS.md`](AGENTS.md)（唯一事实源）

## 一键用法

1. 把 HTML 文件放进 `input\` 目录（可放多个），**双击 `一键生成朋友圈图片.bat`**。
2. 或者直接把 HTML 文件**拖到 bat 图标上**。
3. 想转网址：双击 `用网址生成图片.bat`，粘贴 `http://` 或 `https://` 地址即可。
4. **转公众号 / 博客 / 新闻等文章：双击 `文章转朋友圈方图.bat`**，粘贴网址或把 HTML 拖上去。会抽出正文、按 1080 方图分页，字号 28px（见下节）。
5. 整理多余文件：双击 `整理文件夹.bat`，先预览再确认；后悔了就双击 `撤销上次整理.bat`（7 天内有效）。

图片统一生成在 `output\<文件名>\`，含 `cardNN.png`（超过 9 张时分到 `组01\`、`组02\`…）、`manifest.json` 和 `预览.html`。根目录只放程序文件。

## 文章类网页：分页方图（`文章转朋友圈方图.bat` / `--paged`）

```powershell
node html2moments.js "https://mp.weixin.qq.com/s/xxxx" --paged
node html2moments.js "https://mp.weixin.qq.com/s/xxxx" --paged --min-font 28   # 字号更大，页数更多
```

默认模式只会在「页面本身已按卡片排版」时出方图；真实文章几乎都会退化成长图。`--paged` 的做法：

1. **抽正文**：优先公众号 `#js_content`、`article`、`main`、知乎 `.RichText` 等，否则按文字密度下钻；去掉导航、侧栏、页脚、评论、广告。
2. **按真实排版装页**：段落、图片、表格不拆开；标题不落在页底；有序列表跨页续号；原站的大边距、缩进、固定高度被拉平。
3. **放不下的单个元素**（超长表格等）先缩到 0.8，仍放不下则该页单独出长图并在 manifest 记 warning。
4. **超过 9 页**按 9 张一组分目录，方便分几条朋友圈发；`--limit 9` 只取前 9 页。

**字号参考**（实测公众号 3721 字）：

| `--min-font` | 页数 | 朋友圈 |
|---|---|---|
| 22（默认） | 6 | 1 条 |
| 28 | 9 | 1 条（恰好） |
| 34 | 13 | 2 条 |

`文章转朋友圈方图.bat` 使用 28；其他入口仍为 22。是否改全局默认见 [`docs/decision-K12-K7.md`](docs/decision-K12-K7.md)（结论：暂不改）。超过 9 张时会用中文提示分了几组、怎么处理。

## 后台自动做什么（你不用管）

1. **识别结构**：按置信度依次尝试 `[data-card]` → 幻灯片 `.slide` / `data-title` → `section` / `article` / `.card`；都识别不出就把整页当一张卡。
2. **选输出方式**（默认模式）：≤9 张且方图放得下 → 1080×1080 九宫格；>9 张或内容过密 → 长图。
3. **可读性保障**：小于下限的文字自动抬到下限，大字号原样保留；下限通过浏览器调试通道执行，不受网站安全策略（CSP）拦截。
4. **不出废图**：反爬拦截页、登录页直接报错并给出处理办法，不生成错误内容的图；内容超出画面时写警告。
5. **原子发布**：先生成到 `output\<名字>.staging\`，全部成功才替换正式目录。中途失败或图片正被别的程序打开时，**上一次的完整结果不动**，新结果保留在 `.staging`。
6. **留痕与整洁**：日志、网页快照、浏览器 profile 集中在 `.runtime\`；profile 每次运行后删除，快照 7 天后自动清理（`--no-snapshot` 不保存）；日志追加写、上限 1MB。
7. **脱敏**：manifest 只记站点名和哈希、本地文件名，不记完整网址；日志不记正文内容。网页快照含整页内容，属敏感级，只在本机。

## 目录结构

```
html2moments\
├─ 一键生成朋友圈图片.bat      ← 本地 HTML 一键入口
├─ 用网址生成图片.bat          ← 网址入口
├─ 文章转朋友圈方图.bat        ← 文章入口（分页方图，28px）
├─ 整理文件夹.bat              ← 清理/归位（默认预览，输 y 才执行，可撤销）
├─ 撤销上次整理.bat            ← 从回收区还原（7 天内）
├─ html2moments.js             ← 核心程序
├─ theme.css                   ← 可读性主题（只抬字号下限）
├─ README.md / LICENSE / AGENTS.md / package.json
├─ .gitignore / .gitattributes / .pre-commit-config.yaml
├─ docs\                       ← 审查与决策记录（decision-K12-K7.md 等）
├─ dashboard\                  ← 全景看板（只放状态指针，内容以 AGENTS.md 为准）
├─ test\smoke.js               ← 冒烟测试（npm test）
├─ input\                      ← 放待转换 HTML（已 gitignore）
├─ output\<文件名>\            ← 生成图片（已 gitignore）
└─ .runtime\                   ← 日志 / 快照 / profile（已 gitignore，自动清理）
```

## 高级选项

| 参数 | 含义 | 默认 |
|---|---|---|
| `--paged` | 分页方图：抽正文、按 1080×1080 重新分页（推荐用于文章） | 关 |
| `--grid` / `--long` | 强制方图 / 长图 | 自动判断 |
| `--selector CSS` | 强制卡片选择器 | 自动识别 |
| `--limit N` | 只取前 N 张 / 页 | 全部 |
| `--min-font N` | 字号下限（px，1080 宽画布上） | 22 |
| `--shrink` | 允许溢出时缩字号 | 关 |
| `--long-max N` | 长图分段阈值（待微信实测校准） | 4000 |
| `--strict` | 禁用兜底与自动降级，识别不出就报错 | 关 |
| `--width N` / `--height N` | 卡片尺寸 | 1080 / 1080 |
| `--theme PATH` / `--no-theme` | 可读性主题（`--no-theme` 同时关闭字号下限） | 开启 |
| `--out DIR` / `--chrome PATH` | 输出目录 / 浏览器路径 | 自动 |
| `--bootstrap` | 生成带 `data-card` 标记的副本供人工确认 | — |
| `--doctor` | 环境自检 | — |
| `--tidy [--apply]` | 整理目录（默认只预览；删除项进回收区 7 天） | — |
| `--undo-tidy` | 撤销上次整理 | — |
| `--no-snapshot` | 不保存网页快照 | 保存 7 天 |

## 故障排查

| 现象 | 处理 |
|---|---|
| 文章输出成一张长图 | 改用 `文章转朋友圈方图.bat`（或命令行加 `--paged`） |
| 报「网站拒绝了自动访问（反爬限制）」 | 知乎等站点会拦截自动访问。在浏览器打开文章，`Ctrl+S` 选「网页，全部」保存到 `input\`，再双击 bat。**本工具不做反爬绕过** |
| 报「发布失败：图片正被其他程序打开」 | 关闭看图软件 / 微信里打开的图片，再运行一次。新结果在 `output\<名字>.staging\`，旧结果未改动 |
| 字太小 | 用 `文章转朋友圈方图.bat`（28px）；更大可命令行 `--paged --min-font 34`，页数会增加 |
| 超过 9 张、被分成了组01/组02 | 一条朋友圈最多 9 张，按组分几条发；想一条发完用 `一键生成朋友圈图片.bat`（字小）或 `--limit 9` |
| 整理时误删了文件 | 双击 `撤销上次整理.bat`（7 天内） |
| 「程序意外退出（退出码 …）」 | 再运行一次；仍失败把 `.runtime\log.txt` 最后 20 行发给维护者 |
| 官网首页留白多、页数少 | 官网首页文字少、以装饰排版为主，不是本工具的主要场景 |
| 识别到了错误的元素 | 用 `--selector` 显式指定，如 `--selector "section.slide"` |
| `Chrome CDP 未能启动` | 跑 `--doctor`，或用 `--chrome` 指定浏览器路径 |
| 没有反应 | 确认 HTML 已放入 `input\`，或把文件直接拖到 bat 上 |
| 分段 / 分页超过 9 张 | `--paged` 自动按 9 张分组；或 `--limit 9` 只取前 9 页 |

日志：`.runtime\log.txt`（追加写，上限 1MB，崩溃时也会留下最后一步）。每张输出的实际字号、是否超出画面等记录在对应的 `manifest.json`。

## 开发

```powershell
node --check html2moments.js
npm test                    # 冒烟测试，当前 67 项（[21] 会对根目录执行一次整理并立即撤销）
pre-commit run --all-files  # 推送前密钥扫描（gitleaks）
```

故障注入：设置环境变量 `H2M_INJECT=commit-swap` 或 `commit-probe` 可模拟发布时文件被占用（仅测试用）。
