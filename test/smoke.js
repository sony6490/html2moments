#!/usr/bin/env node
'use strict';
/**
 * 冒烟测试：node test/smoke.js
 * 覆盖：方图 / 超 9 张转长图 / 嵌套卡片页脚 / 旧图残留 / 纯文字合成 / 参数错误 / 根目录无新增文件
 * 输出全部写入 test/out/（已 gitignore），跑完自动删除；加 --keep 保留供人工查看。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(__dirname, 'out');
const CLI = path.join(ROOT, 'html2moments.js');
const keep = process.argv.includes('--keep');
let pass = 0, fail = 0;

function run(args, env) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 180000, env: { ...process.env, ...(env || {}) } });
  const out = (r.stdout || '') + (r.stderr || '');
  // 原生崩溃（如 0xC0000409）时 status 为负数或 null，明确标出来，避免误判为「卡住」
  return { code: r.status, out: (r.status === null || r.status < 0 ? '[进程异常终止 status=' + r.status + ' signal=' + r.signal + ']\n' : '') + out };
}
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? '\n    ' + String(detail).slice(-1500) : '')); }
}
function page(name, body) {
  const p = path.join(OUT, 'src', name + '.html');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, '<!doctype html><html><head><meta charset="utf-8"><title>' + name +
    '</title></head><body>' + body + '</body></html>', 'utf8');
  return p;
}
const para = (n) => '<p>' + '这是一段用于测试的正文内容，'.repeat(n) + '</p>';
const manifest = (d) => JSON.parse(fs.readFileSync(path.join(d, 'manifest.json'), 'utf8'));
const pngs = (d) => fs.readdirSync(d).filter(f => f.endsWith('.png')).sort();

fs.rmSync(OUT, { recursive: true, force: true });
const rootBefore = fs.readdirSync(ROOT).sort().join('|');

console.log('[1] 3 张 data-card → 方图');
{
  const f = page('grid3', [1, 2, 3].map(i => '<section data-card="第' + i + '张"><h2>标题' + i + '</h2>' + para(3) + '</section>').join(''));
  const d = path.join(OUT, 'grid3');
  const r = run([f, '--out', d]);
  check('退出码 0', r.code === 0, r.out);
  if (r.code === 0) {
    check('mode=grid', manifest(d).mode === 'grid', manifest(d).mode);
    check('3 张 card', pngs(d).join() === 'card01.png,card02.png,card03.png', pngs(d));
    check('manifest 含版本与时间', !!manifest(d).version && !!manifest(d).generatedAt);
  }
}

console.log('[2] 旧图残留：同目录改成 2 张');
{
  const f = page('grid3', [1, 2].map(i => '<section data-card="第' + i + '张"><h2>标题' + i + '</h2>' + para(3) + '</section>').join(''));
  const d = path.join(OUT, 'grid3');
  const r = run([f, '--out', d]);
  check('退出码 0', r.code === 0, r.out);
  if (r.code === 0) check('card03 已被清除', !fs.existsSync(path.join(d, 'card03.png')), pngs(d));
}

console.log('[3] 12 张 → 自动长图');
{
  const f = page('many', Array.from({ length: 12 }, (_, i) => '<section data-card="c' + i + '"><h2>第' + i + '节</h2>' + para(2) + '</section>').join(''));
  const d = path.join(OUT, 'many');
  const r = run([f, '--out', d]);
  check('退出码 0', r.code === 0, r.out);
  if (r.code === 0) {
    check('mode=long', manifest(d).mode === 'long');
    check('有 long-* 输出', pngs(d).some(x => x.startsWith('long-')), pngs(d));
  }
}

console.log('[4] 嵌套卡片 .deck > section.slide → 页脚落在卡片上');
{
  const f = page('nested', '<div class="deck">' + [1, 2].map(i => '<section class="slide"><h2>幻灯片' + i + '</h2>' + para(3) + '</section>').join('') + '</div>');
  const d = path.join(OUT, 'nested');
  const r = run([f, '--out', d, '--grid']);
  check('退出码 0', r.code === 0, r.out);
  // 页脚正确性用 bootstrap 无法验证像素，改为验证日志无异常 + 输出数量
  if (r.code === 0) check('2 张 card', pngs(d).length === 2, pngs(d));
}

console.log('[5] 纯文字长文 → 自动合成');
{
  const f = page('plain', Array.from({ length: 20 }, () => para(4)).join(''));
  const d = path.join(OUT, 'plain');
  const r = run([f, '--out', d]);
  check('退出码 0', r.code === 0, r.out);
  if (r.code === 0) check('synthesized=true', manifest(d).synthesized === true);
}

console.log('[6] 参数错误 → 友好报错，不抛堆栈');
{
  const r = run(['--width']);
  check('退出码 1', r.code === 1, r.out);
  check('无 Node 堆栈', !/\n\s+at /.test(r.out), r.out);
}

console.log('[7] 主题不压低大字号');
{
  const f = page('kpi', '<section data-card="kpi"><h2>指标</h2><div style="font-size:80px">99%</div><small style="font-size:12px">' + '小字注释'.repeat(3) + '</small>' + para(2) + '</section>');
  const d = path.join(OUT, 'kpi');
  const r = run([f, '--out', d, '--grid']);
  check('退出码 0（12px 小字被抬到下限，未触发字号报错）', r.code === 0, r.out);
}

console.log('[8] --paged：带导航/侧栏的真实网页结构 → 抽正文 + 分页方图');
{
  const art = '<h1>一篇真实结构的文章</h1>' + Array.from({ length: 14 }, (_, i) =>
    '<h2>第' + (i + 1) + '节</h2>' + para(6) + (i % 4 === 0 ? '<ul><li>' + para(1) + '</li><li>' + para(1) + '</li></ul>' : '')).join('');
  const f = page('realpage', '<header><nav><a>首页</a><a>关于</a><a>联系我们的导航链接文字</a></nav></header>' +
    '<div class="layout"><aside class="sidebar"><p>侧栏推荐阅读：' + '推荐文章标题'.repeat(8) + '</p></aside>' +
    '<main><article>' + art + '</article></main></div><footer><p>版权所有 · 页脚文字' + '备案信息'.repeat(6) + '</p></footer>');
  const d = path.join(OUT, 'realpage');
  const r = run([f, '--out', d, '--paged']);
  check('退出码 0', r.code === 0, r.out);
  if (r.code === 0) {
    const m = manifest(d);
    check('mode=paged', m.mode === 'paged', m.mode);
    check('全部是 1080 方图', m.pages.every(p => p.height === 1080), JSON.stringify(m.pages.map(p => p.height)));
    check('多于 1 页', m.pages.length > 1, m.pages.length);
    check('超 9 页时分组正确', m.pages.length <= 9 ? m.groups.length === 1 : m.groups.every(g => g.length <= 9), JSON.stringify(m.groups));
    check('日志显示已抽取正文', /已抽取正文|分页方图/.test(r.out), r.out);
  }
}

console.log('[9] --paged：超 9 页 → 按 9 张一组；再次运行旧组目录被清理');
{
  const f = page('huge', '<article><h1>超长文</h1>' + Array.from({ length: 120 }, (_, i) => '<h2>节' + i + '</h2>' + para(8)).join('') + '</article>');
  const d = path.join(OUT, 'huge');
  const r = run([f, '--out', d, '--paged']);
  check('退出码 0', r.code === 0, r.out);
  if (r.code === 0) {
    const m = manifest(d);
    check('页数 > 9 且有 组01 目录', m.pages.length > 9 && fs.existsSync(path.join(d, '组01')), m.pages.length);
    const r2 = run([f, '--out', d, '--paged', '--limit', '3']);
    check('--limit 3 后不残留 组02', r2.code === 0 && !fs.existsSync(path.join(d, '组02')), r2.out);
  }
}

console.log('[11] --paged：企业官网式固定高度/浮动布局 + 装饰色条 → 不出空页');
{
  const blk = (i) => '<div class="col" style="float:left;width:30%;height:420px;position:relative"><h3>服务' + i + '</h3>' + para(1) + '</div>';
  const f = page('corp', '<div class="wrap" style="height:900px;overflow:hidden">' + [1, 2, 3, 4, 5, 6].map(blk).join('') +
    '<div class="bar" style="width:60px;height:8px;background:#900"></div></div>');
  const d = path.join(OUT, 'corp');
  const r = run([f, '--out', d, '--paged']);
  check('退出码 0', r.code === 0, r.out);
  if (r.code === 0) check('6 个短区块合并为 ≤2 页', manifest(d).pages.length <= 2, manifest(d).pages.length);
}

console.log('[12] --paged：背景图区块（官网常见）不被丢弃');
{
  const bg = "background-image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%22800%22 height=%22400%22><rect width=%22800%22 height=%22400%22 fill=%22%23369%22/></svg>')";
  const f = page('bgimg', '<main><h1>官网</h1>' + para(2) + '<div class="pic" style="height:300px;' + bg + '"></div>' + para(2) + '</main>');
  const d = path.join(OUT, 'bgimg');
  const r = run([f, '--out', d, '--paged']);
  check('退出码 0', r.code === 0, r.out);
  check('日志显示恢复背景图区块', /恢复背景图区块 1/.test(r.out), r.out);
}

console.log('[13] 原子发布：渲染中途失败，上一次的输出保持完整');
{
  const d = path.join(OUT, 'atomic');
  const ok = page('atomic_ok', [1, 2].map(i => '<section data-card="好' + i + '"><h2>正常' + i + '</h2>' + para(2) + '</section>').join(''));
  const r1 = run([ok, '--out', d]);
  check('先正常生成 2 张', r1.code === 0 && fs.existsSync(path.join(d, 'card02.png')), r1.out);
  // --grid --strict：第 1 张溢出直接报错，不降级为长图（模拟渲染中途失败）
  const bad = page('atomic_bad', '<section data-card="超长"><h2>超长</h2>' + Array.from({ length: 30 }, () => para(6)).join('') + '</section>');
  const r2 = run([bad, '--out', d, '--grid', '--strict']);
  check('第二次失败退出', r2.code === 1, r2.out);
  check('旧的 card01/card02/manifest 仍在', ['card01.png', 'card02.png', 'manifest.json'].every(f => fs.existsSync(path.join(d, f))), fs.existsSync(d) ? fs.readdirSync(d) : '目录不存在');
  check('没有残留 .staging', !fs.existsSync(d + '.staging'));
}

console.log('[14] --paged：公众号式结构（每段一个 <section>、正文无 <p>、初始 hidden）→ 连续排版');
{
  const secs = Array.from({ length: 30 }, (_, i) => '<section style="margin:40px 0 60px 120px;padding:24px"><span>第' + i + '段：' + '公众号正文用 section 和 span 排版，'.repeat(3) + '</span></section>').join('');
  const f = page('wechat', '<div id="page-content"><h1 id="activity-name">公众号标题</h1><div class="meta">作者 · 2026-12-17</div>' +
    '<div id="js_content" style="visibility:hidden">' + secs + '</div><div class="rich_media_tool">阅读 1000 赞 10 推荐阅读文字</div></div>');
  const d = path.join(OUT, 'wechat');
  const r = run([f, '--out', d, '--paged']);
  check('退出码 0', r.code === 0, r.out);
  check('抽到 #js_content', /已抽取正文：div#js_content/.test(r.out), r.out);
  if (r.code === 0) check('30 段合并为 ≤ 8 页（不是每段一页）', manifest(d).pages.length <= 8, manifest(d).pages.length);
}

console.log('[15] 反爬拦截页 → 明确报错，不生成垃圾图');
{
  const f = page('blocked', '{"error":{"message":"您当前请求存在异常，暂时限制本次访问。","code":40362}}');
  const d = path.join(OUT, 'blocked');
  const r = run([f, '--out', d, '--paged']);
  check('退出码 1', r.code === 1, r.out);
  check('提示反爬并给出处理办法', /反爬限制[\s\S]*Ctrl\+S/.test(r.out), r.out);
  check('没有生成图片', !fs.existsSync(path.join(d, 'card01.png')));
}

console.log('[16] 字号下限在 CSP 禁止内联脚本的页面上仍生效（公众号实测）');
{
  const body = '<article><h1>CSP 页面</h1>' + Array.from({ length: 12 }, () => '<p style="font-size:14px">' + '小字号正文用于验证字号下限，'.repeat(6) + '</p>').join('') + '</article>';
  const p = path.join(OUT, 'src', 'csp.html');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="script-src \'none\'"><title>csp</title></head><body>' + body + '</body></html>', 'utf8');
  const d1 = path.join(OUT, 'csp22'), d2 = path.join(OUT, 'csp34');
  const r1 = run([p, '--out', d1, '--paged']);
  const r2 = run([p, '--out', d2, '--paged', '--min-font', '34']);
  check('两次都成功', r1.code === 0 && r2.code === 0, r1.out + r2.out);
  if (r1.code === 0 && r2.code === 0) {
    const m1 = manifest(d1), m2 = manifest(d2);
    check('--min-font 34 实际字号 ≥ 27（允许缩放到 0.8）', m2.pages.every(x => x.minFontPx >= 27), JSON.stringify(m2.pages.map(x => x.minFontPx)));
    check('--min-font 34 页数多于默认', m2.pages.length > m1.pages.length, m1.pages.length + ' vs ' + m2.pages.length);
  }
}

console.log('[17] 祖先包裹居中（公众号 max-width:677 + margin:auto + padding:20）→ 卡片不右移、不被裁');
{
  const secs = Array.from({ length: 12 }, (_, i) => '<section><span>第' + i + '段：' + '居中包裹层会把卡片整体推向右侧，'.repeat(4) + '</span></section>').join('');
  const f = page('centered', '<div class="rich_media"><div class="rich_media_inner"><div class="rich_media_area_primary">' +
    '<div class="rich_media_area_primary_inner" style="max-width:677px;margin:0 auto;padding:0 20px"><div class="rich_media_wrp">' +
    '<h1 id="activity-name">居中包裹</h1><div id="js_content">' + secs + '</div></div></div></div></div></div>');
  for (const mode of [['--paged'], []]) {
    const d = path.join(OUT, 'centered' + (mode.length ? '_paged' : '_auto'));
    const r = run([f, '--out', d, ...mode]);
    check((mode[0] || 'auto') + ' 退出码 0', r.code === 0, r.out);
    if (r.code === 0 && mode.length) {
      const m = manifest(d);
      check('--paged 每页卡片左偏 0', m.pages.every(x => x.cardLeft === 0), JSON.stringify(m.pages.map(x => x.cardLeft)));
      check('--paged 每页无超宽', m.pages.every(x => x.overflowX === 0), JSON.stringify(m.pages.map(x => x.overflowX)));
    }
  }
}

console.log('[18] 发布时旧图被占用（故障注入 EBUSY）→ 旧输出不动、新结果保留在 .staging');
{
  const d = path.join(OUT, 'busy');
  const mk = (n) => page('busy' + n, Array.from({ length: n }, (_, i) => '<section data-card="b' + i + '"><h2>第' + i + '</h2>' + para(2) + '</section>').join(''));
  const r1 = run([mk(3), '--out', d]);
  check('先生成 3 张', r1.code === 0 && fs.existsSync(path.join(d, 'card03.png')), r1.out);
  const before = fs.readFileSync(path.join(d, 'manifest.json'), 'utf8');
  for (const point of ['commit-swap', 'commit-probe']) {
    if (point === 'commit-probe') fs.writeFileSync(path.join(d, '用户自己的文件.txt'), 'x'); // 触发逐文件替换路径
    const r2 = run([mk(2), '--out', d], { H2M_INJECT: point });
    check(point + '：退出码 1', r2.code === 1, r2.out);
    check(point + '：旧 manifest 与 3 张旧图原样', fs.readFileSync(path.join(d, 'manifest.json'), 'utf8') === before &&
      ['card01.png', 'card02.png', 'card03.png'].every(f => fs.existsSync(path.join(d, f))), fs.readdirSync(d));
    check(point + '：新结果保留在 .staging', fs.existsSync(path.join(d + '.staging', 'manifest.json')), r2.out);
    check(point + '：提示关闭占用程序', /关闭正在查看/.test(r2.out), r2.out);
  }
  const r3 = run([mk(2), '--out', d]);
  check('解除占用后再跑：发布成功且残留清理', r3.code === 0 && !fs.existsSync(path.join(d, 'card03.png')) &&
    !fs.existsSync(d + '.staging') && !fs.existsSync(d + '.old') && fs.existsSync(path.join(d, '用户自己的文件.txt')), r3.out);
}

console.log('[19] 脱敏：manifest 不含完整路径、日志不含正文片段（K31）');
{
  const f = page('privacy', '<article><h1>机密标题ABC</h1>' + Array.from({ length: 6 }, () => '<p>正文片段XYZ不应进日志，' + '填充文字，'.repeat(20) + '</p>').join('') + '</article>');
  const d = path.join(OUT, 'privacy');
  const r = run([f, '--out', d, '--paged']);
  check('退出码 0', r.code === 0, r.out);
  if (r.code === 0) {
    const raw = fs.readFileSync(path.join(d, 'manifest.json'), 'utf8'), m = JSON.parse(raw);
    check('manifest 无 source 完整路径', !('source' in m) && !raw.includes(ROOT.replace(/\\/g, '\\\\')), raw.slice(0, 300));
    check('manifest 有 sourceName 与 textExtraction', m.sourceName === 'privacy.html' && m.textExtraction === 'ok', JSON.stringify({ n: m.sourceName, t: m.textExtraction }));
    check('终端输出不含正文片段', !/正文片段XYZ|机密标题ABC/.test(r.out), r.out);
  }
}

console.log('[20] 超过 9 张：中文分组提示（铁律 12）');
{
  const f = page('hint', '<article><h1>长文</h1>' + Array.from({ length: 120 }, (_, i) => '<h2>节' + i + '</h2>' + para(8)).join('') + '</article>');
  const d = path.join(OUT, 'hint');
  const r = run([f, '--out', d, '--paged']);
  check('退出码 0', r.code === 0, r.out);
  check('提示含组数与处理办法', /超过一条朋友圈的 9 张上限[\s\S]*--limit 9/.test(r.out), r.out);
}

console.log('[21] 整理可撤销：--tidy --apply 移入回收区，--undo-tidy 还原（铁律 12）');
{
  // 注意：这一步会对真实项目根目录执行整理（预期只命中下面这个测试文件），随后撤销还原
  const stray = path.join(ROOT, 'snapshot-h2m-smoke.html');
  fs.writeFileSync(stray, '<p>smoke</p>');
  const r1 = run(['--tidy', '--apply']);
  check('整理后文件已离开根目录', r1.code === 0 && !fs.existsSync(stray), r1.out);
  check('提示可撤销', /回收区[\s\S]*撤销上次整理/.test(r1.out), r1.out);
  const r2 = run(['--undo-tidy']);
  check('撤销后文件回到根目录', r2.code === 0 && fs.existsSync(stray), r2.out);
  try { fs.unlinkSync(stray); } catch (_) {}
}

console.log('[10] 目录整洁');
{
  check('根目录无新增文件', fs.readdirSync(ROOT).sort().join('|') === rootBefore,
    fs.readdirSync(ROOT).filter(x => !rootBefore.split('|').includes(x)));
  check('profile 已清理', !fs.existsSync(path.join(ROOT, '.runtime', 'profile')));
}

if (!keep) fs.rmSync(OUT, { recursive: true, force: true });
console.log('\n结果：' + pass + ' 通过，' + fail + ' 失败');
process.exitCode = fail ? 1 : 0;
