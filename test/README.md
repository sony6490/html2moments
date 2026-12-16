# 测试样例（手工烟测）

- `input.html` —— 正常输入：3 个带 `data-card` 的卡片，应输出 3 张 1080×1080 PNG。
- `no-marker.html` —— 无标记输入：主流程应以 exit 1 拒绝，并提示 `--bootstrap`。
- `overflow.html` —— 内容溢出：主流程应以 exit 1 拒绝，并列出撑高元素。

手工验证：

```bash
node html2moments.js --doctor
node html2moments.js test/input.html
node html2moments.js test/no-marker.html        # 期望 exit 1
node html2moments.js test/overflow.html         # 期望 exit 1
node html2moments.js --long --out test/out-long test/input.html
```
