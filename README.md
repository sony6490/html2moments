# html2moments

**把任意 HTML 一键转成适合发微信朋友圈的图片卡 —— 本地运行、0 token、无需选模式。**

Purely local: no model calls, no cloud APIs, no npm dependencies. Only Node 22+ (native `WebSocket`) and a local Chrome / Edge installation. 唯一的网络用途是**抓取你指定的目标网页**；本地文件转换完全离线。

## 一键用法

1. 把 HTML 文件放进 `input\` 目录（可放多个），**双击 `一键生成朋友圈图片.bat`**。
2. 或者直接把 HTML 文件**拖到 bat 图标上**。
3. 想转网址：双击 `用网址生成图片.bat`，粘贴 `http://` 或 `https://` 地址即可；也可命令行 `node html2moments.js https://example.com/page`。
4. 纯文字、无标记的页面也能直接丢进来，后台会自动切成卡片。

图片统一生成在 `output\<文件名>\`，含 `cardNN.png` 或 `long-image.png` / `long-partNN.png`、`manifest.json` 和 `预览.html`。根目录只放程序文件，不再散落生成物。

## 后台自动做什么（你不用管）

1. **识别结构**：按置信度依次尝试 `[data-card]` → 幻灯片 `.slide` / `data-title` → `section` / `article` / `.card`；脚本改写过 DOM 的页面也能识别。都识别不出就把整页当一张卡，不报错。
2. **选输出方式**：≤9 张且方图放得下 → 1080×1080 九宫格；>9 张或内容过密 → 自动出长图。
3. **可读性保障**：自动注入 `theme.css` 提升原文小字号；溢出时先尝试缩字号，跌破下限就整批转长图；决策与缩放比例写入 `manifest.json`。
4. **长图分段**：长图超过阈值（默认 4000px）时，按**卡片边界**重渲染成 `long-partNN.png`，避免在像素上硬切把文字行切断；完整 `long-image.png` 保留作为回退。分段超过 9 张时 manifest 标 `needsSelection`。
5. **留痕与整洁**：所有运行时产物集中在 `.runtime\`（日志、网页快照、浏览器 profile），每次运行结束自动删除 profile，超过 7 天的快照自动清理；网址快照供离线复现（属于铁律 3 审查范围，不会自动上传）。
6. **目录不堆积**：根目录只保留程序文件；输入放 `input\`，输出放 `output\<文件名>\`。双击 `整理文件夹.bat` 可预览并执行清理：过期快照、临时 profile、根目录散落 HTML（移到 `input\`）、空目录。

## 目录结构

```
html2moments\
├─ 一键生成朋友圈图片.bat      ← 本地 HTML 一键入口
├─ 用网址生成图片.bat          ← 网址入口
├─ 整理文件夹.bat              ← 清理/归位（默认预览，输 y 才执行）
├─ html2moments.js             ← 核心程序
├─ theme.css / README.md / LICENSE / .gitignore
├─ input\                      ← 放待转换 HTML（已 gitignore）
├─ output\<文件名>\            ← 生成图片（已 gitignore）
├─ .runtime\                   ← 日志 / 快照 / 浏览器 profile（已 gitignore，自动清理）
├─ dashboard\                  ← 全景看板（与 Patent-KB 总看板双向超链接）
└─ test\                       ← 烟测样例
```

## 高级选项（一般不用）

| 参数 | 含义 | 默认 |
|---|---|---|
| `--grid` / `--long` | 强制输出模式 | 自动判断 |
| `--selector CSS` | 强制卡片选择器 | 自动识别 |
| `--limit N` | 只取前 N 张 | 全部 |
| `--shrink` | 允许缩字号（自动模式已会先转长图） | 关 |
| `--min-font N` | 字号下限 | 20 |
| `--long-max N` | 长图分段阈值（待微信实测校准） | 4000 |
| `--strict` | 禁用兜底与自动降级，识别不出就报错 | 关 |
| `--width N` / `--height N` | 卡片尺寸 | 1080 / 1080 |
| `--theme PATH` / `--no-theme` | 可读性主题 | 开启 |
| `--out DIR` / `--chrome PATH` | 输出目录 / 浏览器路径 | 自动 |
| `--bootstrap` | 生成带 `data-card` 标记的副本供人工确认 | — |
| `--doctor` | 环境自检 | — |
| `-h`, `--help` | 帮助 | — |

## 设计口径

- **使用者导向**：默认零参数，用户只负责「放文件、双击」；所有技术判断在后台完成。
- **不静默产出废图**：自动模式遇到放不下的内容会改为长图而不是硬塞；`--strict` 可恢复严格失败。
- **保留原 HTML**：不抽取正文、不重写 CSS，只注入字号主题与卡片尺寸样式，避免相对路径和样式失效。
- **方图优先**：非方图在朋友圈九宫格会被裁掉标题和页码，所以默认 1080×1080。
- **可回退**：显式 `--grid` / `--long` / `--selector` 可覆盖自动判断；代码在 Git 历史中可回退。

## 故障排查

| 现象 | 处理 |
|---|---|
| 输出是一张长图而不是九张方图 | 内容过密或超过 9 张，自动降级；想强制方图用 `--grid --limit 9 --shrink` |
| 识别到了错误的元素 | 用 `--selector` 显式指定，如 `--selector "section.slide"` |
| 字号太小 / 内容被裁 | 精简源 HTML，或调低 `--min-font`（不建议低于 18） |
| `Chrome CDP 未能启动` | 跑 `--doctor`，或用 `--chrome` 指定浏览器路径 |
| 没有反应 | 确认 HTML 已放入 `input\`，或把文件直接拖到 bat 上 |
| 网址报 `ERR_BLOCKED_BY_CLIENT` | 浏览器侧拦截时自动改用 HTTP 抓取 + 内联 CSS + 本地渲染；若图片资源仍被拦，可把页面另存为 HTML 再拖进 `input\` |
| 只截到页面一小部分 | 候选块正文覆盖率低于 50% 时会自动退回整页长图；也可 `--selector body` 强制整页 |
| 纯文字识别成 1 张大长图 | 用 `--selector` 手工指定，或在源 HTML 里加 `data-card` 提高准确度 |
| 分段超过 9 张 | manifest 标 `needsSelection`，用 `--long-max` 调阈值或挑部分分段发布 |

日志：`.runtime\log.txt`（每次运行覆盖，不增长）。浏览器 profile 每次运行后删除。`input\*.html`、`output\`、`.runtime\` 均已在 `.gitignore` 中，不会误传到 GitHub。

## 许可

MIT —— 见 [LICENSE](LICENSE)。
