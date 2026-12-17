#!/usr/bin/env node
'use strict';
/**
 * html2moments — 本地 0 token：HTML -> 微信朋友圈图片卡
 *
 * 默认一键模式：自动识别页面里的卡片结构（含脚本改写型幻灯片），
 * 自动判断出方图九宫格还是长图，失败时自动降级并留痕。
 * 显式参数只作为高级选项，不改变默认行为。
 */
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const VERSION = '0.2.14b';

const ROOT = __dirname;
const INPUT_DIR = path.join(ROOT, 'input');          // 用户放置待转换 HTML
const OUTPUT_DIR = path.join(ROOT, 'output');        // 所有生成图片集中在此
const RUNTIME_DIR = path.join(ROOT, '.runtime');     // 运行时缓存（每次清理）
const PROFILE_DIR = path.join(RUNTIME_DIR, 'profile');
const SNAPSHOT_DIR = path.join(RUNTIME_DIR, 'snapshots');
const LOG = path.join(RUNTIME_DIR, 'log.txt');
const TRASH_DIR = path.join(RUNTIME_DIR, 'trash');
const CHROME_TMP = path.join(RUNTIME_DIR, 'tmp');      // Chrome 临时文件不落 C 盘 %TEMP%（铁律 1）
const LOG_MAX_BYTES = 1024 * 1024;                     // 日志追加写，超 1MB 只保留后半段
const SNAPSHOT_TTL_MS = 7 * 86400 * 1000;
const CDP_TIMEOUT_MS = 30000;
const SCREENSHOT_MAX_H = 16000; // Chrome 单张截图高度经验上限，超出易空白
const LONG_MAX_DEFAULT = 4000; // 单张长图高度阈值（待微信实测校准）
let logLines = [];
let logStarted = false;
function log(s) {
  const line = new Date().toISOString() + '  ' + s; logLines.push(line); console.log(s);
  // 每行立即落盘：原生崩溃时 finally 不会执行，旧的「结束时统一写」会丢掉整次运行的记录
  try {
    if (!logStarted) {
      fs.mkdirSync(RUNTIME_DIR, { recursive: true });
      if (fs.existsSync(LOG) && fs.statSync(LOG).size > LOG_MAX_BYTES) {
        const old = fs.readFileSync(LOG, 'utf8'); fs.writeFileSync(LOG, old.slice(old.length >> 1), 'utf8');
      }
      fs.appendFileSync(LOG, '==== run v' + VERSION + ' pid ' + process.pid + ' ====\r\n', 'utf8');
      logStarted = true;
    }
    fs.appendFileSync(LOG, line + '\r\n', 'utf8');
  } catch (_) {}
}
function flushLog() { if (logStarted) try { fs.appendFileSync(LOG, '==== end exit ' + (process.exitCode || 0) + ' ====\r\n', 'utf8'); } catch (_) {} }
const DIE = (msg) => { log('[错误] ' + msg); throw new Error(msg); };

const CHROME_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

function parseArgs(argv) {
  const o = {
    files: [], width: 1080, height: 1080, mode: 'auto', shrink: false, strict: false,
    minFont: 20, limit: 0, longMax: LONG_MAX_DEFAULT, selector: null, theme: path.join(ROOT, 'theme.css'),
    out: null, chrome: null, bootstrap: false, doctor: false, tidy: false, apply: false, undo: false, help: false, snapshot: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--bootstrap') o.bootstrap = true;
    else if (a === '--doctor') o.doctor = true;
    else if (a === '--tidy') o.tidy = true;
    else if (a === '--apply') o.apply = true;
    else if (a === '--undo-tidy') o.undo = true;
    else if (a === '--no-snapshot') o.snapshot = false;
    else if (a === '--shrink') o.shrink = true;
    else if (a === '--strict') o.strict = true;
    else if (a === '--no-theme') o.theme = null;
    else if (a === '--long') o.mode = 'long';
    else if (a === '--grid') o.mode = 'grid';
    else if (a === '--paged') o.mode = 'paged';
    else if (a === '--selector') { const v = argv[++i]; if (!v) DIE('--selector 缺少选择器'); o.selector = v; }
    else if (a === '--theme') { const v = argv[++i]; if (!v) DIE('--theme 缺少路径'); o.theme = path.resolve(v); }
    else if (a === '--width' || a === '--height' || a === '--min-font' || a === '--limit' ||
             a === '--long-max' || a === '--out' || a === '--chrome') {
      const v = argv[++i];
      if (!v) DIE(a + ' 缺少参数值');
      if (a === '--width') o.width = +v;
      else if (a === '--height') o.height = +v;
      else if (a === '--min-font') o.minFont = +v;
      else if (a === '--limit') o.limit = +v;
      else if (a === '--long-max') o.longMax = +v;
      else if (a === '--out') o.out = path.resolve(v);
      else if (a === '--chrome') o.chrome = path.resolve(v);
    } else if (a.startsWith('-')) DIE('未知参数：' + a);
    else o.files.push(/^https?:\/\//i.test(a) ? a : path.resolve(a));
  }
  return o;
}

function usage() {
  console.log(`
一键用法：
  把 HTML 拖到 一键生成朋友圈图片.bat 上；或不带参数双击 bat，
  自动处理 input\\ 目录里的所有 HTML。

  node html2moments.js input.html        # 同上，命令行版

后台自动做什么：
  1. 识别卡片结构（data-card / 幻灯片 / section / article / 纯长文）
  2. 自动判断出方图九宫格（≤9 张且放得下）或长图
  3. 自动提升小字号、检测溢出并降级；全程写入 manifest.json

高级选项（一般不用）：
  --paged            分页方图（实验）：抽正文，按 1080×1080 重新分页；超 9 页按 9 张一组
  --grid / --long    强制输出模式
  --selector CSS     强制卡片选择器
  --limit N          只取前 N 张
  --shrink           允许溢出时缩字号（默认改为自动出长图）
  --min-font N       字号下限，默认 20
  --long-max N       长图分段高度阈值，默认 4000
  --strict           禁用兜底/自动合成，识别不出就报错
  --width N / --height N   卡片尺寸，默认 1080 / 1080
  --theme PATH / --no-theme
  --out DIR / --chrome PATH
  --bootstrap        生成带 data-card 标记的副本（人工确认）
  --doctor           环境自检
  --tidy [--apply]   整理目录：预览/执行清理；删除项先进回收区，保留 7 天
  --undo-tidy        撤销上一次整理（从回收区还原）
  --no-snapshot      不保存网页快照（默认保存 7 天，供离线复现）
  -h, --help
`);
}

function findChrome(explicit) {
  if (explicit) { if (!fs.existsSync(explicit)) DIE('指定的浏览器不存在：' + explicit); return explicit; }
  for (const p of CHROME_PATHS) if (fs.existsSync(p)) return p;
  DIE('未找到 Chrome / Edge。请用 --chrome 指定路径。');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const port = srv.address().port; srv.close(() => resolve(port)); });
  });
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map();
    const failAll = (why) => {
      for (const [, p] of this.pending) p.reject(new Error(why));
      this.pending.clear();
    };
    ws.onclose = () => failAll('浏览器连接已断开（可能崩溃或被关闭）');
    ws.onerror = () => failAll('浏览器连接出错');
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id); this.pending.delete(m.id); clearTimeout(p.timer);
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
      }
    };
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    return new CDP(ws);
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error('浏览器响应超时（' + method + '，' + CDP_TIMEOUT_MS / 1000 + 's）'));
      }, CDP_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      try { this.ws.send(JSON.stringify({ id, method, params })); }
      catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

function escapeAttr(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }

// collect() 在卡片元素本身打占位符，嵌套在祖先包裹里也能定位到正确元素（修复页脚为空）
const FOOT_PH = '__H2M_FOOT__';
function addFoot(html, foot) {
  // 只给最外层第一个卡片填页脚，其余残留占位（嵌套卡片、兜底 body）清空
  return html.replace('data-foot="' + FOOT_PH + '"', () => 'data-foot="' + foot + '"')
             .split('data-foot="' + FOOT_PH + '"').join('data-foot=""');
}
// 脱敏（铁律 3，K31）：manifest/日志只记站点与哈希，不记完整 URL 路径参数与正文片段
function sourceInfo(file) {
  if (/^https?:\/\//i.test(file)) {
    const u = new URL(file);
    return { sourceType: 'url', sourceHost: u.hostname, sourceHash: crypto.createHash('sha256').update(file).digest('hex').slice(0, 16) };
  }
  return { sourceType: 'file', sourceName: path.basename(file) };
}
function shownSource(file) { return /^https?:\/\//i.test(file) ? new URL(file).hostname + '/…' : path.basename(file); }
function slugOf(file) {
  if (/^https?:\/\//i.test(file)) {
    const u = new URL(file);
    const h = crypto.createHash('sha1').update(file).digest('hex').slice(0, 6); // 防同路径不同参数的网址互相覆盖
    return (u.hostname + '_' + u.pathname).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60) + '_' + h;
  }
  return path.basename(file).replace(/\.html?$/i, '') || 'input';
}
function pruneSnapshots(apply) {
  const old = [];
  if (!fs.existsSync(SNAPSHOT_DIR)) return old;
  const cutoff = Date.now() - SNAPSHOT_TTL_MS;
  for (const f of fs.readdirSync(SNAPSHOT_DIR)) {
    const p = path.join(SNAPSHOT_DIR, f);
    try { if (fs.statSync(p).mtimeMs < cutoff) { old.push(p); if (apply) fs.unlinkSync(p); } }
    catch (e) { log('  [跳过快照] ' + f + '：' + e.message); }
  }
  return old;
}
// 自实现递归删除：Node 23+ 在 Windows 上对含中文路径的 fs.rmSync({recursive}) 可能原生崩溃
// （退出码 0xC0000409，JS 无法捕获，用户实测 Node v25.2.1）。只用 readdir/unlink/rmdir 这些基础调用。
function rmTree(p) {
  let st;
  try { st = fs.lstatSync(p); } catch (_) { return; }
  if (st.isDirectory()) {
    for (const f of fs.readdirSync(p)) rmTree(path.join(p, f));
    for (let i = 0; ; i++) {
      try { fs.rmdirSync(p); return; }
      catch (e) { if (i >= 10 || !/EBUSY|EPERM|ENOTEMPTY/.test(e.code || '')) throw e; sleepSync(300); }
    }
  }
  fs.unlinkSync(p);
}
function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function uniquePath(p) {
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(p), stem = p.slice(0, -ext.length || undefined);
  for (let i = 1; ; i++) { const q = stem + '-' + i + ext; if (!fs.existsSync(q)) return q; }
}
// 只清理本工具生成的文件名，避免 --out 指向用户目录时误删（修复旧图残留）
const OWN_OUTPUT = /^(card\d+\.png|long-image\.png|long-part\d+\.png|manifest\.json|预览\.html)$/;
function clearOldOutputs(outDir) {
  if (!fs.existsSync(outDir)) return 0;
  let n = 0;
  for (const f of fs.readdirSync(outDir)) {
    const p = path.join(outDir, f);
    if (OWN_OUTPUT.test(f)) { fs.unlinkSync(p); n++; }
    else if (/^组\d+$/.test(f) && fs.statSync(p).isDirectory()) { rmTree(p); n++; }
  }
  return n;
}
// 原子发布（铁律 9）：先渲染到同级 .staging 目录，全部成功后才替换正式输出。
// 中途失败或原生崩溃时，正式目录里上一次的完整结果保持不动，不会出现「旧图删了、新图只出一半」。
function stagingOf(outDir) { return outDir.replace(/[\\/]+$/, '') + '.staging'; }
// 提交分两种：
//  A. 目录整体交换（输出目录只含本工具文件时）：outDir → .old，stage → outDir，再删 .old。
//     Windows 上目录内有文件被占用时第一步 rename 就会失败，此时什么都没改，旧输出完好。
//  B. 逐文件替换（--out 指向含用户文件的目录）：先逐个确认旧文件可删，全部可删才动手。
// 任何失败都保留 .staging（新结果不丢），并如实报告旧输出状态（K28：v0.2.12 曾在删到一半时失败、又删掉新结果）。
function onlyOwnFiles(dir) {
  return fs.readdirSync(dir).every(f => OWN_OUTPUT.test(f) || /^组\d+$/.test(f));
}
function inject(point) {
  if (process.env.H2M_INJECT === point) { const e = new Error('故障注入：' + point); e.code = 'EBUSY'; throw e; }
}
function commitOutput(stage, outDir) {
  if (!fs.existsSync(outDir)) { fs.renameSync(stage, outDir); return; }
  if (onlyOwnFiles(outDir)) {
    const old = outDir.replace(/[\\/]+$/, '') + '.old';
    rmTree(old);
    inject('commit-swap');
    fs.renameSync(outDir, old);                 // 失败 → 旧输出原样、stage 原样
    try { fs.renameSync(stage, outDir); }
    catch (e) { fs.renameSync(old, outDir); throw e; }  // 回滚
    try { rmTree(old); } catch (e) { log('  └ [警告] 旧输出暂未删除（文件被占用），下次「整理文件夹」会清理：' + path.basename(old)); }
    return;
  }
  // B：先探测，全部可删才删
  const victims = fs.readdirSync(outDir).filter(f => OWN_OUTPUT.test(f) || /^组\d+$/.test(f)).map(f => path.join(outDir, f));
  for (const p of victims) {
    if (fs.statSync(p).isDirectory()) continue;
    const probe = p + '.h2m-probe';
    inject('commit-probe');
    fs.renameSync(p, probe); fs.renameSync(probe, p);   // 被占用的文件 rename 会失败
  }
  for (const p of victims) rmTree(p);
  for (const f of fs.readdirSync(stage)) fs.renameSync(path.join(stage, f), path.join(outDir, f));
  rmTree(stage);
}
async function launchChrome(chrome, extra) {
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  fs.mkdirSync(CHROME_TMP, { recursive: true });
  const port = await freePort();
  const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--user-data-dir=' + PROFILE_DIR, '--remote-debugging-port=' + port, '--window-size=1200,1600',
    ...extra, 'about:blank'], { stdio: 'ignore', env: { ...process.env, TEMP: CHROME_TMP, TMP: CHROME_TMP } });
  let ver = null;
  for (let i = 0; i < 80 && !ver; i++) {
    try { const r = await fetch('http://127.0.0.1:' + port + '/json/version'); if (r.ok) ver = await r.json(); } catch (_) {}
    if (!ver) await sleep(100);
  }
  return { child, port, ver };
}
async function stopChrome(child) {
  try { child.kill(); } catch (e) { log('  [警告] 结束浏览器失败：' + e.message); }
  if (process.platform === 'win32' && child.pid) {
    // Windows 下 kill 只结束主进程，用 taskkill /T 清掉子进程，否则 profile 删不掉
    await new Promise(r => spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).on('exit', r).on('error', r));
  }
  await sleep(300);
  for (const d of [PROFILE_DIR, CHROME_TMP]) {
    try { rmTree(d); }
    catch (e) { log('  [警告] 临时目录未能删除，下次「整理文件夹」会处理：' + path.relative(ROOT, d) + '（' + e.message + '）'); }
  }
}

function bootstrap(file) {
  let html = fs.readFileSync(file, 'utf8');
  if (/<[a-zA-Z][^>]*\sdata-card\b(?![-\w])/.test(html)) { log('已有 data-card 标记：' + file); return; }
  const secs = [...html.matchAll(/<section\b([^>]*)>/gi)];
  if (!secs.length) DIE('未找到 <section> 且无 data-card 标记。请手动加 data-card 后重试。');
  let out = html, shifted = 0;
  for (let i = 0; i < secs.length; i++) {
    const raw = out.slice(secs[i].index + shifted, secs[i].index + shifted + secs[i][0].length);
    if (/\sdata-card\b/.test(raw)) continue;
    const after = out.slice(secs[i].index + shifted + raw.length);
    const dt = raw.match(/\sdata-title\s*=\s*"([^"]*)"/i);
    // 标题只在本 section 内查找（到下一个 <section 或 </section> 为止），避免借用后面卡片的标题
    const own = after.split(/<\/?section\b/i)[0];
    const hd = own.match(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i);
    let title = (dt ? dt[1] : hd ? hd[1].replace(/<[^>]+>/g, '') : '').trim() || '卡片' + (i + 1);
    title = escapeAttr(title.replace(/["<>]/g, '').slice(0, 40));
    out = out.slice(0, secs[i].index + shifted) + raw.replace(/^<section/i, '<section data-card="' + title + '"') + after;
    shifted += (' data-card="' + title + '"').length;
  }
  const dest = file.replace(/\.html?$/i, '') + '.cards.html';
  fs.writeFileSync(dest, out, 'utf8');
  log('[bootstrap] 已生成：' + dest + '（' + secs.length + ' 个标记，请人工确认）');
}

async function navigate(cdp, url, isURL) {
  const nav = await cdp.send('Page.navigate', { url });
  if (nav && nav.errorText) return nav.errorText;
  let ready = false;
  for (let i = 0; i < 80 && !ready; i++) {
    const r = await cdp.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true });
    ready = r.result.value === 'complete';
    if (!ready) await sleep(100);
  }
  if (!ready) log('  └ [警告] 页面 8 秒内未加载完成，按当前状态继续（可能缺图）');
  if (isURL) {
    let prev = -1, stable = 0;
    for (let i = 0; i < 16; i++) {
      const n = (await cdp.send('Runtime.evaluate', {
        expression: 'performance.getEntriesByType("resource").length', returnByValue: true
      })).result.value;
      if (n === prev) { if (++stable >= 2) break; } else { stable = 0; prev = n; }
      await sleep(250);
    }
  }
  const guard = (await cdp.send('Runtime.evaluate', {
    expression: '({title:document.title||"",len:(document.body&&document.body.innerText||"").trim().length,' +
      'raw:(document.body&&document.body.textContent||"").trim().length,state:document.readyState,href:location.host,' +
      'head:(document.body&&document.body.innerText||"").trim().slice(0,300)})',
    returnByValue: true
  })).result.value;
  // 正文很少且标题像登录/拦截页才判定拦截，避免误杀标题里恰好含「验证」的正常文章
  if (guard.len < 300 && /登录|验证|login|sign in|access denied|禁止访问/i.test(guard.title)) DIE('页面需要登录或被拒绝访问：' + guard.title);
  // 反爬拦截页：正文很短且是错误 JSON 或拦截提示（知乎实测返回 code 40362）。不尝试绕过，提示用户手动保存
  if (guard.len < 2000 && /^\s*\{\s*"error"|请求存在异常|限制本次访问|访问过于频繁|环境异常|安全验证/.test(guard.head))
    DIE('网站拒绝了自动访问（反爬限制）' +
        '\n  处理办法：在浏览器里打开这篇文章，按 Ctrl+S 选「网页，全部」保存到 input\\，再把文件拖到「文章转朋友圈方图.bat」上');
  if (guard.len < 40 && isURL) {
    // 只记结构信息，不记正文（K31）；innerText 不含隐藏元素，raw(textContent) 可区分「真空页」与「内容被隐藏/验证页」
    log('  └ [诊断] 可见文字 ' + guard.len + '，全部文字 ' + guard.raw + '，readyState ' + guard.state + '，实际站点 ' + guard.href + '，标题长度 ' + guard.title.length);
    DIE('页面没有可见内容（' + guard.len + ' 字），可能是网站临时返回了验证页、空页，或加载未完成。' +
        '\n  处理办法：① 稍等 1–2 分钟再试一次；② 在浏览器里打开这个网址，看是否要求验证；' +
        '\n           ③ 仍不行：浏览器里 Ctrl+S 选「网页，全部」保存到 input\\，再把文件拖到「文章转朋友圈方图.bat」上');
  }
  return null;
}

async function detectSelector(cdp, strict, noSynth) {
  const expr = `(() => {
    const SPEC = [
      ['[data-card]',100],['[data-slide]',95],['section.slide',90],['.slide',85],
      ['section[data-title]',90],['[data-title]',70],['article',60],['section',55],
      ['.card',50],['.panel',45],['main > div',30]
    ];
    let best = null;
    for (const [sel, w] of SPEC) {
      let els = [...document.querySelectorAll(sel)];
      els = els.filter(e => (e.textContent || '').trim().length >= 30);
      if (!els.length) continue;
      let score = w;
      if (els.length >= 2 && els.length <= 9) score += 20;
      if (els.length > 15) score -= 15;
      // 轮播图、卡片这类选择器只出现一次时，多半是页面里的一个组件而不是卡片结构
      if (els.length === 1 && /^(\.slide|\[data-slide\]|\.card|\.panel|main > div)$/.test(sel)) score -= 60;
      if (els.length > 1 && els.every(e => e.hasAttribute('data-title'))) score += 10;
      if (!best || score > best.score) best = { selector: sel, score, count: els.length };
    }
    if (!best || best.score === 0) {
      if (${strict ? 'true' : 'false'}) return { selector:'', score:0, strictFail:true };
      const TAGS = /^(H1|H2|H3|H4|P|LI|TABLE|BLOCKQUOTE|PRE)$/;
      const blocks = [...document.querySelectorAll('h1,h2,h3,h4,p,li,table,blockquote,pre,div')].filter(e => {
        const own = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join('');
        return (e.textContent || '').trim().length >= 20 && (TAGS.test(e.tagName) || own.length >= 10);
      });
      const top = blocks.filter(b => !blocks.some(o => o !== b && b.contains(o)));
      // --paged 自带按真实排版分页，不走纯文字合成：合成只保留文字块，会丢掉图片和背景图区块
      if (!${noSynth ? 'true' : 'false'} && top.length >= 2) {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;left:-99999px;top:0;width:960px;font-size:24px;line-height:1.5;';
        probe.innerHTML = '<style>h1,h2,h3,h4,p,li,div,table,blockquote,pre{font-size:24px!important;line-height:1.5!important}</style>';
        document.body.appendChild(probe);
        const heights = top.map(el => {
          const c = el.cloneNode(true); probe.appendChild(c);
          const h = c.getBoundingClientRect().height; probe.removeChild(c); return h || 40;
        });
        probe.remove();
        const groups = []; let cur = [], curH = 0, curTitle = '';
        top.forEach((el, i) => {
          const h = heights[i];
          if (cur.length && curH + h > 700) {
            groups.push({ html: cur.join('\\n'), title: curTitle });
            cur = []; curH = 0; curTitle = '';
          }
          if (!cur.length) {
            const hd = el.querySelector ? el.querySelector('h1,h2,h3,h4') : null;
            curTitle = ((hd || el).textContent || '').trim().slice(0, 40) || ('文字卡 ' + (groups.length + 1));
          }
          cur.push(el.outerHTML); curH += h;
        });
        if (cur.length) groups.push({ html: cur.join('\\n'), title: curTitle });
        if (groups.length) {
          const cards = groups.map((g, i) =>
            '<section data-card="' + (g.title || ('文字卡 ' + (i + 1))).replace(/"/g, '&quot;') + '">' +
            g.html + '</section>').join('\\n');
          document.body.innerHTML = '<div class="wrap">' + cards + '</div>';
          return { selector: '[data-card]', score: 50, count: groups.length, synthesized: true };
        }
      }
      return { selector: 'body', score: 0, count: 1, fallback: true };
    }
    return best;
  })()`;
  return (await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;
}

async function collect(cdp, selector) {
  const expr = `(() => {
    const cards = [...document.querySelectorAll(${JSON.stringify(selector)})];
    cards.forEach((c, i) => { if (!c.hasAttribute('data-card')) c.setAttribute('data-card',
      c.getAttribute('data-title') || ((c.querySelector('h1,h2') || {}).textContent || '').trim() ||
      ((c.textContent || '').trim().slice(0, 30)) || ('卡片' + (i + 1))); });
    const head = document.head.innerHTML.replace(/<script[\\s\\S]*?<\\/script>/gi, '');
    const list = cards.map((c, i) => {
      let el = c, chain = [];
      while (el && el !== document.body) { chain.unshift(el); el = el.parentElement; }
      if (!c.hasAttribute('data-foot')) c.setAttribute('data-foot', '__H2M_FOOT__');
      let html = c.outerHTML;
      for (let k = chain.length - 2; k >= 0; k--) {
        const a = chain[k], tag = a.tagName.toLowerCase();
        const attrs = [...a.attributes].filter(x => !/^(data-|id$)/i.test(x.name))
          .map(x => x.name + '="' + x.value.replace(/"/g, '&quot;') + '"').join(' ');
        html = '<' + tag + (attrs ? ' ' + attrs : '') + '>' + html + '</' + tag + '>';
      }
      return { title: c.getAttribute('data-card') || ('卡片' + (i + 1)), html };
    });
    return { head, list, found: cards.length };
  })()`;
  return (await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;
}

let PENDING_FLOOR = 0;
function buildDoc(head, themeCss, body, o, scale, mode) {
  const css = `
    html,body{margin:0!important;padding:0!important;width:${o.width}px!important;
      height:${mode === 'long' ? 'auto' : o.height + 'px'}!important;
      overflow:${mode === 'long' ? 'visible' : 'hidden'}!important;background:#fff!important;}
    [data-card]{position:relative!important;display:block!important;box-sizing:border-box!important;
      zoom:${scale}!important;width:${Math.round(o.width / scale)}px!important;
      height:${mode === 'long' ? 'auto' : Math.round(o.height / scale) + 'px'}!important;
      min-height:${mode === 'long' ? Math.round(o.height / scale) + 'px' : '0'}!important;
      max-width:none!important;max-height:none!important;margin:0 0 24px!important;
      padding:${Math.round(56 / scale)}px ${Math.round(60 / scale)}px ${Math.round(76 / scale)}px!important;
      overflow:${mode === 'long' ? 'visible' : 'hidden'}!important;background:#fff!important;transform:none!important;}
    /* 卡片的祖先包裹（原站 .rich_media_area_primary_inner 等）常有 max-width + margin:auto 居中 + padding，
       会把强制 ${o.width}px 宽的卡片整体右移、被 body overflow:hidden 裁掉（K25：公众号实测右移 222px）。
       祖先只为保留选择器上下文，不应参与布局。 */
    body :has([data-card]):not([data-card]){width:auto!important;max-width:none!important;min-width:0!important;
      margin:0!important;padding:0!important;border:0!important;left:auto!important;right:auto!important;
      position:static!important;transform:none!important;float:none!important;}
    [data-card]::after{content:attr(data-foot);position:absolute;left:60px;right:60px;bottom:24px;
      border-top:1px solid #e3e6e9;padding-top:12px;font:16px/1.4 "Microsoft YaHei",sans-serif;color:#7d858d;}
  `;
  // 字号下限：只把计算后小于 floor 的文字元素抬到 floor，大字号原样保留（替代旧 theme.css 的 * 一刀切）
  const floor = themeCss ? Math.max(o.minFont, 22) : 0;
  // 字号下限不再用页内 <script>：原站 CSP（如公众号）会拦截内联脚本，document.write 后限制仍在，导致 --min-font 无效
  // （v0.2.10 实测：默认与 --min-font 34 输出完全相同）。改由 writeDoc 通过 CDP 执行，CDP 不受页面 CSP 约束。
  PENDING_FLOOR = floor;
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' + head +
         '<style>' + themeCss + '</style><style>' + css + '</style></head><body>' + body + '</body></html>';
}

async function writeDoc(cdp, doc) {
  await cdp.send('Runtime.evaluate', {
    expression: 'document.open();document.write(' + JSON.stringify(doc) + ');document.close();'
  });
  if (PENDING_FLOOR) {
    const r = await cdp.send('Runtime.evaluate', { returnByValue: true, expression: `(() => { let n = 0;
      document.querySelectorAll('[data-card] *').forEach(e => {
        if (![...e.childNodes].some(t => t.nodeType === 3 && t.textContent.trim())) return;
        if (parseFloat(getComputedStyle(e).fontSize) < ${PENDING_FLOOR}) { e.style.setProperty('font-size', '${PENDING_FLOOR}px', 'important'); n++; }
      }); return n; })()` });
    if (r.exceptionDetails) log('  └ [警告] 字号下限未能应用：' + (r.exceptionDetails.text || ''));
  }
  await cdp.send('Runtime.evaluate', {
    expression: 'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(1))))', awaitPromise: true
  });
}

async function measure(cdp) {
  const expr = `(() => {
    const c = document.querySelector('[data-card]');
    let min = 1e9, who = null;
    document.querySelectorAll('[data-card] *').forEach(e => {
      if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) return;
      const s = parseFloat(getComputedStyle(e).fontSize) || 1e9;
      if (s < min) { min = s; who = e.tagName.toLowerCase() + (String(e.className).split(' ')[0] ? '.' + String(e.className).split(' ')[0] : ''); }
    });
    return { scroll: c.scrollHeight, client: c.clientHeight, minFont: min === 1e9 ? 999 : min,
             docH: document.documentElement.scrollHeight, who };
  })()`;
  return (await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;
}

function makePreview(outDir, base, o, results) {
  const thumbW = o.width > o.height ? 320 : 260;
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>预览 · ' +
    escapeAttr(base) + '</title><style>body{font-family:"Microsoft YaHei",sans-serif;background:#eef1f4;margin:0;padding:28px}' +
    'h1{font-size:22px;margin:0 0 6px}p{color:#5b646d;font-size:14px;margin:0 0 20px}' +
    '.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(' + thumbW + 'px,1fr));gap:16px;max-width:1200px}' +
    '.i{background:#fff;border:1px solid #dfe4e9;border-radius:6px;padding:8px}img{width:100%;display:block}' +
    'span{display:block;text-align:center;font-size:13px;color:#6b747c;padding-top:6px}</style></head><body>' +
    '<h1>' + escapeAttr(base) + ' · 朋友圈图片预览</h1><p>' + results.length + ' 张输出 · ' +
    o.width + '×' + o.height + ' · 按编号顺序上传</p><div class="g">' + results.map(p =>
      '<div class="i"><img src="' + p.file + '"><span>' + escapeAttr(p.title) + '</span></div>').join('') +
    '</div></body></html>';
}

let SNAPSHOT_ON = true;
async function fetchFallback(url) {
  log('  └ 浏览器被拦，改用 HTTP 抓取 + 本地渲染');
  let res;
  try {
    res = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36' },
    });
  } catch (e) { DIE('HTTP 抓取也失败：' + e.message); }
  if (!res.ok) DIE('HTTP 抓取失败：HTTP ' + res.status);
  let html = await res.text();
  const base = new URL(url);
  // 内联外部样式表，避免 file:// 下相对路径失效；相对资源改绝对 URL
  for (const m of [...html.matchAll(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*href=["']([^"']+)["'][^>]*>/gi)]) {
    try {
      const cssURL = new URL(m[1], base).href;
      let css = await (await fetch(cssURL)).text();
      // CSS 内 url() 以样式表自身为基准，内联后须改为绝对地址；替换用函数，避免 $& 等被当作替换模式
      css = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (all, q, v) => {
        if (/^(data:|#)/i.test(v)) return all;
        try { return 'url("' + new URL(v, cssURL).href + '")'; } catch (_) { return all; }
      });
      html = html.replace(m[0], () => '<style>' + css + '</style>');
    } catch (e) { log('  └ [警告] 样式表抓取失败：' + m[1] + '（' + e.message + '）'); }
  }
  html = html.replace(/\b(src|href)=["']([^"']+)["']/gi, (all, attr, val) => {
    if (/^(data:|#|javascript:|mailto:)/i.test(val)) return all;
    try { return attr + '="' + new URL(val, base).href + '"'; } catch (_) { return all; }
  });
  // 回退渲染必须落一个本地文件；--no-snapshot 时用完即删（见 renderFile 末尾）
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  const p = path.join(SNAPSHOT_DIR, (SNAPSHOT_ON ? 'snapshot-' : 'tmp-') + Date.now() + '.html');
  fs.writeFileSync(p, html, 'utf8');
  if (SNAPSHOT_ON) log('  └ 已存抓取快照：' + path.basename(p) + '（敏感级，仅本机，7 天后自动删除）');
  return p;
}


// ===================== 分页方图（--paged，实验） =====================
// 以下三个函数在浏览器页面内执行（通过 toString 注入），不在 Node 中调用。

/* 等待图片加载；顺带处理懒加载（data-src / loading=lazy），最多等 5 秒 */
function waitImagesInPage() {
  document.querySelectorAll('img').forEach(function (i) {
    var ds = i.getAttribute('data-src') || i.getAttribute('data-original');
    if (ds && (!i.getAttribute('src') || /^data:/i.test(i.getAttribute('src')))) i.setAttribute('src', ds);
    if (i.loading === 'lazy') i.loading = 'eager';
  });
  return new Promise(function (res) {
    var imgs = [].filter.call(document.images, function (i) { return !i.complete; });
    var n = imgs.length; if (!n) return res(0);
    var done = function () { if (--n <= 0) res(1); };
    imgs.forEach(function (i) { i.addEventListener('load', done, { once: true }); i.addEventListener('error', done, { once: true }); });
    setTimeout(function () { res(2); }, 5000);
  });
}

/* 正文抽取：优先已知正文容器，否则从 body 逐层下钻到「承载 ≥80% 正文」的最深节点。
   只做删除（导航/侧栏/页脚/表单/广告），不改写正文与样式。 */
function extractMainInPage() {
  // 按文本节点计数，跳过 script/style：公众号正文多为 <section><span>，没有 <p>；且 #js_content 初始 visibility:hidden，innerText 为空
  var textLen = function (e) {
    var n = 0, w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT, {
      acceptNode: function (t) { return /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(t.parentNode.nodeName) ? 2 : 1; }
    });
    while (w.nextNode()) n += w.currentNode.nodeValue.trim().length;
    return n;
  };
  var total = textLen(document.body);
  if (total < 200) return null;
  var PREF = ['#js_content', '.rich_media_content', 'article', 'main', '[role=main]', '.post-content',
    '.entry-content', '.article-content', '.markdown-body', '.RichContent-inner', '.RichText', '.Post-RichText', '#content'];
  var root = null, how = '';
  for (var i = 0; i < PREF.length && !root; i++) {
    var el = document.querySelector(PREF[i]);
    if (el && textLen(el) >= total * 0.5) { root = el; how = PREF[i]; }
  }
  if (!root) { root = document.body; how = '下钻'; }
  for (;;) {
    var cur = textLen(root), next = null;
    for (var k = 0; k < root.children.length; k++) {
      if (textLen(root.children[k]) >= cur * 0.8) { next = root.children[k]; break; }
    }
    if (!next) break;
    root = next;
  }
  if (root === document.body) return null;
  root.querySelectorAll('nav,aside,footer,form,iframe,script,noscript,[role=navigation],[role=complementary],' +
    '.share,.comment,.comments,#comments,.sidebar,.ad,.ads,.advert,.related,.recommend').forEach(function (x) { x.remove(); });
  root.style.setProperty('visibility', 'visible', 'important');   // 公众号正文初始为 hidden
  root.style.setProperty('opacity', '1', 'important');
  if (!root.querySelector('h1')) {
    var t = document.querySelector('#activity-name, h1');
    var title = ((t && t.textContent) || document.title || '').trim();
    if (title) { var h = document.createElement('h1'); h.textContent = title; root.insertBefore(h, root.firstChild); }
  }
  var cardTitle = ((root.querySelector('h1') || {}).textContent || document.title || '正文').trim().slice(0, 40);
  root.setAttribute('data-h2m-root', '');
  root.setAttribute('data-card', cardTitle);
  return { how: how, tag: root.tagName.toLowerCase() + (root.id ? '#' + root.id : ''), text: textLen(root) };
}

/* 在真实排版中逐块装页：把块克隆进一张同样式的测试卡，溢出即换页。
   规则：P、H1-H6、LI、IMG、TABLE、PRE 等不拆；容器高于可用高度 40% 且子元素全为块级时才下钻；
   页尾标题移到下一页；单块本身超高则独占一页（Node 侧再缩放或转长图）。 */
function paginateInPage() {
  var card = document.querySelector('[data-card]');
  if (!card) return { pages: [] };
  var cs0 = getComputedStyle(card);
  var avail = card.clientHeight - parseFloat(cs0.paddingTop) - parseFloat(cs0.paddingBottom);
  var ATOM = /^(P|H[1-6]|LI|IMG|TABLE|PRE|FIGURE|SVG|VIDEO|BLOCKQUOTE|HR|PICTURE|CANVAS|DL|IFRAME)$/;
  // 3) 原图够大但被原站固定成小尺寸的图片，放大到卡片宽度
  [].forEach.call(card.querySelectorAll('img'), function (i) {
    if (i.naturalWidth >= 400) { i.style.setProperty('width', '100%', 'important'); i.style.setProperty('height', 'auto', 'important'); }
  });
  // 背景图区块：拉平高度后会塌成 0，被当成装饰丢掉（v0.2.2 回归，用户截图 2026-12-17）。
  // 按背景图原始宽高比恢复高度，上限为可用高度的 60%。
  var bgUrl = function (e) { var m = /url\(["']?([^"')]+)/.exec(getComputedStyle(e).backgroundImage || ''); return m ? m[1] : ''; };
  var bgEls = [].filter.call(card.querySelectorAll('*'), function (e) { return bgUrl(e) && e.getBoundingClientRect().height < 80; });
  var waits = bgEls.map(function (e) {
    return new Promise(function (res) {
      var im = new Image(), done = false;
      var fin = function () {
        if (done) return; done = true;
        // 原图宽 < 300px 视为图标/纹理/色块，不恢复（v0.2.5 截图：深色小横条被当成配图）
        if (!(im.naturalWidth >= 300)) { res(); return; }
        var w = card.clientWidth, ratio = im.naturalHeight / im.naturalWidth;
        // 占满卡片宽度、高度上限 45%：一页能放下「图 + 文」或两张图，避免每张图独占一页
        var h = Math.round(Math.min(avail * 0.45, Math.max(160, w * ratio)));
        // 只设 width:100% 时，原站的左边距/缩进会把区块整体推出卡片右侧（v0.2.7 截图：配图右侧被裁）
        e.style.setProperty('box-sizing', 'border-box', 'important');
        e.style.setProperty('width', '100%', 'important');
        e.style.setProperty('max-width', '100%', 'important');
        e.style.setProperty('margin-left', '0', 'important');
        e.style.setProperty('margin-right', '0', 'important');
        e.style.setProperty('left', 'auto', 'important');
        e.style.setProperty('min-height', h + 'px', 'important');
        e.style.setProperty('background-size', 'cover', 'important');
        e.style.setProperty('background-position', 'center', 'important');
        e.setAttribute('data-h2m-bg', '');
        res();
      };
      im.onload = fin; im.onerror = fin; setTimeout(fin, 3000); im.src = bgUrl(e);
    });
  });
  return Promise.all(waits).then(function () { return layout(); });
  function layout() {
  // 无文字、无媒体、无背景图的纯装饰块（色条、分隔、空容器）不单独占位
  var decor = function (n) {
    return !/^(IMG|SVG|VIDEO|CANVAS|PICTURE|TABLE)$/.test(n.tagName) && !(n.textContent || '').trim() &&
      !n.hasAttribute('data-h2m-bg') && !n.querySelector('img,svg,video,canvas,picture,table,[data-h2m-bg]');
  };
  var blocks = [];
  var walk = function (el, chain) {
    [].slice.call(el.childNodes).forEach(function (n) {
      if (n.nodeType === 3) { if (n.textContent.trim()) blocks.push({ node: n, chain: chain }); return; }
      if (n.nodeType !== 1) return;
      var cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.position === 'fixed') return;
      var h = n.getBoundingClientRect().height;
      var kids = [].slice.call(n.childNodes);
      var split = !ATOM.test(n.tagName) && h > avail * 0.4 &&
        kids.some(function (k) { return k.nodeType === 1; }) &&
        kids.every(function (k) {
          return k.nodeType === 1 ? getComputedStyle(k).display.indexOf('inline') !== 0
                                  : (k.nodeType !== 3 || !k.textContent.trim());
        });
      if (split) walk(n, chain.concat([n]));
      else if (!decor(n)) blocks.push({ node: n, chain: chain });
    });
  };
  walk(card, []);

  var test = card.cloneNode(false);
  card.parentNode.insertBefore(test, card.nextSibling);
  card.style.setProperty('display', 'none', 'important');
  var stack, placed, pages = [];
  var reset = function () { test.innerHTML = ''; stack = [{ orig: card, clone: test }]; placed = []; };
  var over = function () { return test.scrollHeight > test.clientHeight + 1; };
  var isHead = function (b) { return b.node.nodeType === 1 && /^H[1-6]$/.test(b.node.tagName); };
  var place = function (b) {
    var k = 0;
    while (k < b.chain.length && k + 1 < stack.length && stack[k + 1].orig === b.chain[k]) k++;
    stack.length = k + 1;
    var top = null;
    for (var j = k; j < b.chain.length; j++) {
      var o = b.chain[j], c = o.cloneNode(false);
      if (o.tagName === 'OL') {   // 跨页的有序列表续号
        var lis = [].filter.call(o.children, function (x) { return x.tagName === 'LI'; });
        var idx = lis.indexOf(j + 1 < b.chain.length ? b.chain[j + 1] : b.node);
        if (idx > 0) c.setAttribute('start', String(parseInt(o.getAttribute('start') || '1', 10) + idx));
      }
      stack[stack.length - 1].clone.appendChild(c);
      stack.push({ orig: o, clone: c });
      if (!top) top = c;
    }
    var nn = b.node.cloneNode(true);
    stack[stack.length - 1].clone.appendChild(nn);
    return top || nn;
  };
  var wrapAnc = function (html) {
    for (var a = card.parentElement; a && a !== document.body; a = a.parentElement) {
      var c = a.cloneNode(false); c.innerHTML = html; html = c.outerHTML;
    }
    return html;
  };
  var flush = function (oversize) {
    var h = test.querySelector('h1,h2,h3');
    var title = h ? h.textContent.trim() : (test.textContent || '').replace(/\s+/g, ' ').trim();
    pages.push({ html: wrapAnc(test.outerHTML), title: title.slice(0, 24), oversize: !!oversize });
  };
  reset();
  var queue = blocks.slice();
  while (queue.length) {
    var b = queue.shift();
    var top = place(b);
    placed.push({ b: b, top: top });
    if (!over()) continue;
    if (placed.length === 1) { flush(true); reset(); continue; }
    top.remove(); placed.pop();
    var carry = [];
    while (placed.length > 1 && isHead(placed[placed.length - 1].b)) {
      var p = placed.pop(); p.top.remove(); carry.unshift(p.b);
    }
    flush(false); reset();
    queue = carry.concat([b], queue);
  }
  if (placed.length) flush(false);
  return { pages: pages, blocks: blocks.length, avail: Math.round(avail), bg: card.querySelectorAll('[data-h2m-bg]').length };
  }
}

async function evalInPage(cdp, fn) {
  const r = await cdp.send('Runtime.evaluate', { expression: '(' + fn.toString() + ')()', returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) DIE('页面脚本出错（' + fn.name + '）：' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
  return r.result.value;
}

async function shoot(cdp, o, file, height) {
  const long = height > o.height;
  if (long) await cdp.send('Emulation.setDeviceMetricsOverride', { width: o.width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(long ? 120 : 0);
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png', fromSurface: true, captureBeyondViewport: long,
    clip: { x: 0, y: 0, width: o.width, height, scale: 1 }
  });
  fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
  if (long) await cdp.send('Emulation.setDeviceMetricsOverride', { width: o.width, height: o.height, deviceScaleFactor: 1, mobile: false });
}

async function renderPaged(cdp, head, themeCss, cards, o, outDir, base, info) {
  const pad = (n) => String(n).padStart(2, '0');
  const avail = o.height - 160;
  // 分页模式下限制媒体高度，避免一张大图独占多页
  const css = themeCss + '\n[data-card] img,[data-card] video,[data-card] svg,[data-card] canvas{max-width:100%!important;' +
    'max-height:' + avail + 'px!important;height:auto;object-fit:contain}' +
    // 企业官网常用固定高度、绝对定位、浮动、轮播位移布局：分页时会让每块独占一页。仅在 --paged 下拉平（已知取舍，见 AGENTS K9）
    '\n[data-card] *:not(img):not(svg):not(video):not(canvas):not(picture){height:auto!important;min-height:0!important;' +
    'max-height:none!important;position:static!important;float:none!important;transform:none!important;max-width:100%!important;box-sizing:border-box!important;' +
    // 公众号等站点用大段 margin/padding 和左缩进排版：方图里变成大片留白、文字被推出右侧（v0.2.9 截图）
    'margin-left:0!important;margin-right:0!important;padding-left:0!important;padding-right:0!important;' +
    'margin-top:0!important;margin-bottom:0!important;padding-top:0!important;padding-bottom:0!important;}' +
    '\n[data-card] p,[data-card] li,[data-card] h1,[data-card] h2,[data-card] h3,[data-card] h4,[data-card] blockquote,' +
    '[data-card] pre,[data-card] table,[data-card] figure,[data-card] img{margin-bottom:0.6em!important;}' +
    '\n[data-card] li{margin-left:1.4em!important;}';
  let pages = [];
  for (const card of cards) {
    await writeDoc(cdp, buildDoc(head, css, card.html, o, 1, 'grid'));
    await evalInPage(cdp, waitImagesInPage);
    const r = await evalInPage(cdp, paginateInPage);
    if (r.bg) log('  └ 恢复背景图区块 ' + r.bg + ' 个');
    for (const p of r.pages) pages.push({ ...p, title: p.title || card.title });
  }
  if (!pages.length) DIE('分页后没有内容。');
  log('  └ 分页方图：' + cards.length + ' 段内容 → ' + pages.length + ' 页');
  if (o.limit > 0 && pages.length > o.limit) { log('  └ 限制取前 ' + o.limit + ' 页'); pages = pages.slice(0, o.limit); }

  fs.mkdirSync(outDir, { recursive: true });
  log('  └ 清理上次输出…');
  const cleared = clearOldOutputs(outDir);
  if (cleared) log('  └ 已清除上次生成的 ' + cleared + ' 项旧输出，避免误发旧图');
  const grouped = pages.length > 9;
  const manifest = {
    tool: 'html2moments', version: VERSION, generatedAt: new Date().toISOString(),
    ...info.src, sourceSha256: info.sha, mode: 'paged', detectedSelector: info.selector,
    textExtraction: info.extraction, size: [o.width, o.height], minFont: o.minFont,
    pages: [], groups: [], warnings: [],
  };
  const results = [];
  for (let i = 0; i < pages.length; i++) {
    const g = Math.floor(i / 9), local = i % 9;
    const dir = grouped ? path.join(outDir, '组' + pad(g + 1)) : outDir;
    fs.mkdirSync(dir, { recursive: true });
    const rel = (grouped ? '组' + pad(g + 1) + '/' : '') + 'card' + pad(local + 1) + '.png';
    const html = addFoot(pages[i].html, escapeAttr(base + '  ·  ' + pad(i + 1) + ' / ' + pad(pages.length)));
    let scale = 1, c;
    for (;;) {
      await writeDoc(cdp, buildDoc(head, css, html, o, scale, 'grid'));
      await evalInPage(cdp, waitImagesInPage);
      c = await measure(cdp);
      if (c.scroll <= c.client) break;
      const next = +(scale - 0.05).toFixed(2);
      if (next < 0.8 || c.minFont * next < o.minFont) break;
      scale = next;
    }
    // 诊断（K25）：找出右边界超出卡片内容区的元素，写日志与 manifest，只读不改
    const wide = (await cdp.send('Runtime.evaluate', { returnByValue: true, expression: `(() => {
      const card = document.querySelector('[data-card]'); if (!card) return null;
      const cr = card.getBoundingClientRect(), cs = getComputedStyle(card);
      const z = parseFloat(cs.zoom) || 1, limit = Math.min(cr.right - parseFloat(cs.paddingRight) * z, innerWidth) + 1;
      const out = [];
      card.querySelectorAll('*').forEach(e => {
        const r = e.getBoundingClientRect();
        if (r.width === 0 || r.right <= limit) return;
        if (e.parentElement && e.parentElement !== card && e.parentElement.getBoundingClientRect().right > limit) return; // 只报最外层
        const st = getComputedStyle(e);
        out.push({ tag: e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.split(' ')[0] : ''),
          over: Math.round(r.right - limit), w: Math.round(r.width), left: Math.round(r.left - cr.left),
          css: 'width:' + st.width + ' minW:' + st.minWidth + ' ml:' + st.marginLeft + ' pl:' + st.paddingLeft +
               ' ti:' + st.textIndent + ' ws:' + st.whiteSpace + ' disp:' + st.display + ' inlineW:' + (e.style.width || '-') });
      });
      // 第二层：逐个文本节点量实际排版行（元素盒子没超，但文字本身溢出盒子的情况，v0.2.12-diag 实测元素级为 0 而截图仍被裁）
      const tw = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      const txt = []; let maxRight = 0;
      while (tw.nextNode()) {
        const t = tw.currentNode; if (!t.nodeValue.trim()) continue;
        const rg = document.createRange(); rg.selectNodeContents(t);
        for (const r of rg.getClientRects()) {
          maxRight = Math.max(maxRight, r.right);
          if (r.right > limit && txt.length < 5) {
            const p = t.parentElement, st = getComputedStyle(p);
            txt.push({ tag: 'TEXT@' + p.tagName.toLowerCase() + (typeof p.className === 'string' && p.className ? '.' + p.className.split(' ')[0] : ''),
              over: Math.round(r.right - limit), w: Math.round(r.width), left: Math.round(r.left - cr.left),
              css: 'parentW:' + Math.round(p.getBoundingClientRect().width) + ' ws:' + st.whiteSpace + ' wb:' + st.wordBreak +
                   ' ow:' + st.overflowWrap + ' ls:' + st.letterSpacing + ' ti:' + st.textIndent + ' disp:' + st.display +
                   ' text:' + t.nodeValue.trim().slice(0, 12) });
          }
        }
      }
      // 第三层：卡片的祖先包裹（wrapAnc 保留了原站 #page-content / .rich_media_area 等）若更窄且 overflow:hidden，会把整张卡裁掉，
      // 而卡片内元素相对卡片并不超宽 —— 这正是元素级测量为 0 的可能原因
      const anc = [];
      for (let a = card.parentElement; a && a !== document.documentElement; a = a.parentElement) {
        const st = getComputedStyle(a), r = a.getBoundingClientRect();
        anc.push(a.tagName.toLowerCase() + (a.id ? '#' + a.id : '') + (typeof a.className === 'string' && a.className ? '.' + a.className.split(' ')[0] : '') +
          '[w=' + Math.round(r.width) + ' left=' + Math.round(r.left) + ' ov=' + st.overflowX + ' maxW=' + st.maxWidth + ' pl=' + st.paddingLeft + ']');
      }
      const items = out.slice(0, 5).concat(txt);
      return { cardW: Math.round(cr.width), zoom: z, limit: Math.round(limit - cr.left), maxTextRight: Math.round(maxRight - cr.left),
        vw: innerWidth, docW: document.documentElement.scrollWidth, anc: anc.join(' > '), cardLeft: Math.round(cr.left), items, total: out.length + txt.length };
    })()` })).result.value;
    if (wide && (wide.total || wide.cardLeft)) {
      log('  └ [警告] 第 ' + (i + 1) + ' 页内容超出画面：卡片左偏 ' + wide.cardLeft + 'px，祖先链 ' + (wide.anc || '(无)'));
      manifest.warnings.push('第 ' + (i + 1) + ' 页内容超出画面（卡片左偏 ' + wide.cardLeft + 'px，超宽 ' + wide.total + ' 处）');
      for (const x of wide.items) log('      超宽 +' + x.over + 'px  ' + x.tag + '  w=' + x.w + ' left=' + x.left + '  ' + x.css);
    }
    let height = o.height;
    if (c.scroll > c.client) {
      // 单个元素（大表格、超长段落）方图放不下：这一页单独出长图并留痕
      await writeDoc(cdp, buildDoc(head, css, html, o, 1, 'long'));
      await evalInPage(cdp, waitImagesInPage);
      height = Math.min(SCREENSHOT_MAX_H, Math.max(o.height, (await measure(cdp)).docH));
      const msg = '第 ' + (i + 1) + ' 页有单个元素放不下方图，已输出为长图 ' + rel + '（' + height + 'px）';
      log('  └ [警告] ' + msg); manifest.warnings.push(msg); scale = 1;
    }
    await shoot(cdp, o, path.join(dir, path.basename(rel)), height);
    manifest.pages.push({ file: rel, title: pages[i].title, scale, height, group: g + 1, minFontPx: +(c.minFont * scale).toFixed(1), overflowX: wide ? wide.total : null, cardLeft: wide ? wide.cardLeft : null });
    if (!manifest.groups[g]) manifest.groups[g] = [];
    manifest.groups[g].push(rel);
    results.push({ file: rel, title: (grouped ? '组' + (g + 1) + ' · ' : '') + pad(i + 1) + ' ' + pages[i].title });
    log('  ✓ ' + rel + (scale < 1 ? '（缩放 ' + scale + '）' : ''));   // 不记正文片段（K31）
  }
  if (grouped) {
    const hint = '共 ' + pages.length + ' 张，超过一条朋友圈的 9 张上限，已分成 ' + manifest.groups.length + ' 组（组01、组02…），可分几条发。' +
      '想一条发完：改用「一键生成朋友圈图片」（字号更小），或命令行加 --limit 9 只取前 9 张';
    log('  └ [提示] ' + hint); manifest.warnings.push(hint);
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(path.join(outDir, '预览.html'), makePreview(outDir, base, o, results), 'utf8');
  log('完成：' + outDir + '（' + results.length + ' 张分页方图）');
}

async function renderFile(cdp, file, o, outDir) {
  SNAPSHOT_ON = o.snapshot;
  try { return await renderFileInner(cdp, file, o, outDir); }
  finally {
    if (!o.snapshot && fs.existsSync(SNAPSHOT_DIR))
      for (const f of fs.readdirSync(SNAPSHOT_DIR)) if (/^tmp-/.test(f)) { try { fs.unlinkSync(path.join(SNAPSHOT_DIR, f)); } catch (_) {} }
  }
}
async function renderFileInner(cdp, file, o, outDir) {
  const themeCss = o.theme && fs.existsSync(o.theme) ? fs.readFileSync(o.theme, 'utf8') : '';
  const isURL = /^https?:\/\//i.test(file);
  let working = file, workingIsURL = isURL;
  let url = isURL ? file : 'file:///' + path.resolve(file).replace(/\\/g, '/');
  log('处理：' + shownSource(file));
  const navErr = await navigate(cdp, url, isURL);
  if (navErr) {
    if (!isURL) DIE('页面无法打开：' + navErr);
    working = await fetchFallback(file);
    workingIsURL = false;
    url = 'file:///' + path.resolve(working).replace(/\\/g, '/');
    const err2 = await navigate(cdp, url, false);
    if (err2) DIE('抓取后的本地页面也无法打开：' + err2);
  } else if (isURL && o.snapshot) {
    const snap = (await cdp.send('Runtime.evaluate', {
      expression: 'document.documentElement.outerHTML', returnByValue: true
    })).result.value;
    const snapPath = path.join(SNAPSHOT_DIR, 'snapshot-' + Date.now() + '.html');
    fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
    fs.writeFileSync(snapPath, snap, 'utf8');
    log('  └ 已存网页快照：' + path.basename(snapPath) + '（敏感级，仅本机，7 天后自动删除）');
  }
  await cdp.send('Emulation.setDeviceMetricsOverride',
    { width: o.width, height: o.height, deviceScaleFactor: 1, mobile: false });

  const auto = o.selector === null;
  const detected = auto ? await detectSelector(cdp, o.strict, o.mode === 'paged') : { selector: o.selector, count: -1, score: 999 };
  if (detected.strictFail) DIE('只识别到纯文字，--strict 下不自动合成卡片。');
  if (auto) log('  └ 自动识别：' + detected.selector + '（' +
    (detected.synthesized ? '纯文字自动合成 ' + detected.count + ' 张' :
     detected.fallback ? '兜底单卡' : detected.count + ' 个候选') + '）');
  let raw = await collect(cdp, detected.selector);
  if (auto && !detected.synthesized && detected.selector !== 'body') {
    const cov = (await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const body = (document.body.innerText || '').trim().length;
        const cards = [...document.querySelectorAll(${JSON.stringify(detected.selector)})]
          .reduce((n, e) => n + (e.textContent || '').trim().length, 0);
        return { body, cards };
      })()`, returnByValue: true
    })).result.value;
    if (cov.body > 200 && cov.cards < cov.body * 0.5) {
      log('  └ 候选仅覆盖 ' + Math.round(cov.cards / cov.body * 100) + '% 正文，改用整页');
      detected.selector = 'body'; detected.fallback = true;
      raw = await collect(cdp, 'body');
    }
  }
  const paged = o.mode === 'paged';
  // 作者显式标了 data-card 才按卡分页；其余自动识别（如公众号每段一个 <section>，37 个候选 → 42 页）一律先抽正文、连续排版
  if (paged && auto && !o.strict && detected.selector !== '[data-card]') {
    const ex = await evalInPage(cdp, extractMainInPage);
    if (ex) {
      raw = await collect(cdp, '[data-h2m-root]');
      detected.selector = '正文抽取 ' + ex.tag + '（' + ex.how + '）'; detected.extracted = true;
      log('  └ 已抽取正文：' + ex.tag + '，约 ' + ex.text + ' 字（去掉导航/侧栏/页脚）');
    } else if (detected.fallback) {
      // body 不能作为卡片（写入新文档时 <body> 标签会被合并丢失属性），包一层 div
      await cdp.send('Runtime.evaluate', { expression: `(() => { const d = document.createElement('div');
        d.setAttribute('data-h2m-root', ''); d.setAttribute('data-card', (document.title || '正文').slice(0, 40));
        while (document.body.firstChild) d.appendChild(document.body.firstChild); document.body.appendChild(d); })()` });
      raw = await collect(cdp, '[data-h2m-root]');
      log('  └ 未找到明显正文容器，按整页分页');
    } else log('  └ 未找到明显正文容器，沿用自动识别的 ' + detected.selector + ' 分页');
  }
  if (!raw.found) DIE('页面内没有可处理的卡片内容。');
  let list = raw.list;
  if (o.limit > 0 && list.length > o.limit) { log('  └ 限制取前 ' + o.limit + ' 张'); list = list.slice(0, o.limit); }
  if (list.length === 0) DIE('没有可用卡片。');

  const base = slugOf(file);
  const pad = (n) => String(n).padStart(2, '0');
  list = list.map((x, i) => ({ ...x,
    foot: escapeAttr(base + '  ·  ' + pad(i + 1) + ' / ' + pad(list.length)),
    html: addFoot(x.html, escapeAttr(base + '  ·  ' + pad(i + 1) + ' / ' + pad(list.length))),
  }));

  if (paged) {
    return renderPaged(cdp, raw.head, themeCss, raw.list, o, outDir, base, {
      src: sourceInfo(file), selector: detected.selector,
      extraction: detected.extracted ? 'ok' : detected.fallback ? 'fallback' : 'n/a',
      sha: workingIsURL ? null : crypto.createHash('sha256').update(fs.readFileSync(working)).digest('hex'),
    });
  }
  // 自动决定出图模式：>9 张或方图放不下 -> 长图
  let mode = o.mode;
  if (mode === 'auto') {
    if (list.length > 9) {
      mode = 'long';
      log('  └ 共 ' + list.length + ' 张，超过九宫格上限 → 自动改长图');
    } else {
      let bad = null;
      for (let i = 0; i < list.length; i++) {
        await writeDoc(cdp, buildDoc(raw.head, themeCss, list[i].html, o, 1, 'grid'));
        const c = await measure(cdp);
        if (c.scroll > c.client) { bad = '第 ' + (i + 1) + ' 张溢出 ' + (c.scroll - c.client) + 'px'; break; }
        if (c.minFont < o.minFont) { bad = '第 ' + (i + 1) + ' 张字号 ' + c.minFont.toFixed(1) + 'px'; break; }
      }
      mode = bad ? 'long' : 'grid';
      log('  └ 自动选 ' + (mode === 'grid' ? '方图九宫格' : '长图') + (bad ? '（' + bad + '）' : ''));
      if (o.strict && bad) DIE(bad + '（--strict 禁止降级）');
    }
  }

  fs.mkdirSync(outDir, { recursive: true });
  const cleared = clearOldOutputs(outDir);
  if (cleared) log('  └ 已清除上次生成的 ' + cleared + ' 个旧文件，避免误发旧图');
  const manifest = {
    tool: 'html2moments', version: VERSION, generatedAt: new Date().toISOString(),
    ...sourceInfo(file),
    sourceSha256: workingIsURL ? null : crypto.createHash('sha256').update(fs.readFileSync(working)).digest('hex'),
    auto: auto, detectedSelector: detected.selector,
    detectedCount: detected.count, fallback: !!detected.fallback, synthesized: !!detected.synthesized,
    mode, size: [o.width, o.height], minFont: o.minFont, shrink: o.shrink,
    longMax: o.longMax, cards: [], parts: [], needsSelection: false, warnings: [],
  };
  const results = [];
  const scales = [];

  const bodies = mode === 'long' ? [list.map(x => x.html).join('\n')] : list.map(x => x.html);
  for (let i = 0; i < bodies.length; i++) {
    const title = mode === 'long' ? '完整长图' : list[i].title;
    let scale = 1, check = null;
    for (;;) {
      await writeDoc(cdp, buildDoc(raw.head, themeCss, bodies[i], o, scale, mode));
      check = await measure(cdp);
      if (mode === 'long') {
        if (check.minFont < o.minFont) {
          const msg = '长图字号 ' + check.minFont.toFixed(1) + 'px 低于下限（' + check.who + '）';
          if (o.strict || !auto) DIE(msg);
          log('  └ [警告] ' + msg + '，已照常出图'); manifest.warnings.push(msg);
        }
        break;
      }
      const effMin = check.minFont * scale;
      const over = check.scroll > check.client;
      if (!over) {
        if (effMin < o.minFont) {
          if (auto && !o.strict) { mode = 'long'; log('  └ 字号不足，整批转长图'); break; }
          DIE('字号 ' + effMin.toFixed(1) + 'px 低于下限（' + check.who + '）');
        }
        break;
      }
      if (!o.shrink) {
        if (auto && !o.strict) { mode = 'long'; log('  └ 第 ' + (i + 1) + ' 张溢出，整批转长图'); break; }
        DIE('第 ' + (i + 1) + ' 张溢出 ' + (check.scroll - check.client) + 'px，请拆分或用 --shrink');
      }
      const next = +(scale - 0.05).toFixed(2);
      if (next < 0.6 || check.minFont * next < o.minFont) DIE('第 ' + (i + 1) + ' 张压缩会跌破字号下限，请拆分');
      log('  └ 第 ' + (i + 1) + ' 张缩放至 ' + next);
      scale = next;
    }
    scales[i] = scale;
    if (mode === 'long' && bodies.length > 1 && i === 0) {
      // 整批转长图：把剩余卡片并进当前文档
      await writeDoc(cdp, buildDoc(raw.head, themeCss, bodies.join('\n'), o, 1, 'long'));
      check = await measure(cdp);
    }
  }

  if (mode === 'long') {
    await writeDoc(cdp, buildDoc(raw.head, themeCss, bodies.join('\n'), o, 1, 'long'));
    const h = (await measure(cdp)).docH;
    const totalH = Math.max(o.height, h);
    await cdp.send('Emulation.setDeviceMetricsOverride',
      { width: o.width, height: totalH, deviceScaleFactor: 1, mobile: false });
    await sleep(150);
    if (totalH > SCREENSHOT_MAX_H) {
      const msg = '完整长图高 ' + totalH + 'px 超过截图上限 ' + SCREENSHOT_MAX_H + 'px，只输出分段';
      log('  └ [警告] ' + msg); manifest.warnings.push(msg);
      if (list.length <= 1) DIE('单张卡片过长（' + totalH + 'px），请拆分内容');
    } else {
      const full = await cdp.send('Page.captureScreenshot', {
        format: 'png', fromSurface: true, captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: o.width, height: totalH, scale: 1 }
      });
      fs.writeFileSync(path.join(outDir, 'long-image.png'), Buffer.from(full.data, 'base64'));
      manifest.cards.push({ file: 'long-image.png', title: '完整长图', count: list.length, scale: 1 });
      results.push({ file: 'long-image.png', title: '完整长图（' + list.length + ' 页）' });
      log('  ✓ long-image.png（' + o.width + '×' + totalH + '）');
    }

    // 按卡片分组重新渲染分段，而不是按像素硬切：脚本型页面的 offsetTop 不可信
    if (totalH > o.longMax && list.length > 1) {
      // 先把视口恢复成卡片高度，否则 scrollHeight 会等于上次的长图高度
      await cdp.send('Emulation.setDeviceMetricsOverride',
        { width: o.width, height: o.height, deviceScaleFactor: 1, mobile: false });
      const heights = [];
      for (const x of list) {
        await writeDoc(cdp, buildDoc(raw.head, themeCss, x.html, o, 1, 'long'));
        heights.push((await measure(cdp)).docH || o.height);
      }
      const groups = []; let cur = [], curH = 0;
      for (let i = 0; i < list.length; i++) {
        const hh = heights[i] || o.height;
        if (cur.length && curH + hh + 24 > o.longMax) { groups.push(cur); cur = []; curH = 0; }
        cur.push(i); curH += hh + 24;
      }
      if (cur.length) groups.push(cur);
      for (let gi = 0; gi < groups.length; gi++) {
        const segBody = groups[gi].map(i => list[i].html).join('\n');
        await cdp.send('Emulation.setDeviceMetricsOverride',
          { width: o.width, height: o.height, deviceScaleFactor: 1, mobile: false });
        await writeDoc(cdp, buildDoc(raw.head, themeCss, segBody, o, 1, 'long'));
        const ph = Math.max(o.height, (await measure(cdp)).docH);
        await cdp.send('Emulation.setDeviceMetricsOverride',
          { width: o.width, height: ph, deviceScaleFactor: 1, mobile: false });
        await sleep(120);
        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'png', fromSurface: true, captureBeyondViewport: true,
          clip: { x: 0, y: 0, width: o.width, height: ph, scale: 1 }
        });
        const f = 'long-part' + pad(gi + 1) + '.png';
        fs.writeFileSync(path.join(outDir, f), Buffer.from(shot.data, 'base64'));
        manifest.parts.push({ file: f, cards: groups[gi].map(i => i + 1), height: ph });
        results.push({ file: f, title: '长图分段 ' + pad(gi + 1) + '（' + ph + 'px）' });
        log('  ✓ ' + f + '（' + o.width + '×' + ph + '）');
      }
      manifest.needsSelection = groups.length > 9;
      if (manifest.needsSelection) log('  └ 分段超过 9 张，已标记 needsSelection');
    }
  } else {
    for (let i = 0; i < bodies.length; i++) {
      await writeDoc(cdp, buildDoc(raw.head, themeCss, bodies[i], o, scales[i] || 1, 'grid'));
      const shot = await cdp.send('Page.captureScreenshot', {
        format: 'png', fromSurface: true,
        clip: { x: 0, y: 0, width: o.width, height: o.height, scale: 1 }
      });
      const f = 'card' + pad(i + 1) + '.png';
      fs.writeFileSync(path.join(outDir, f), Buffer.from(shot.data, 'base64'));
      manifest.cards.push({ file: f, title: list[i].title, scale: scales[i] || 1 });
      results.push({ file: f, title: list[i].title });
      log('  ✓ ' + f);
    }
  }

  manifest.warnings.push('自动识别置信来源：' +
    (detected.synthesized ? '纯文字合成（confidence: low，建议手工加 data-card）' :
     detected.fallback ? '兜底 body（confidence: low）' : detected.selector));
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(path.join(outDir, '预览.html'), makePreview(outDir, base, o, results), 'utf8');
  log('完成：' + outDir + '（' + results.length + ' 张输出）');
}

function pruneTrash() {
  if (!fs.existsSync(TRASH_DIR)) return;
  const cutoff = Date.now() - SNAPSHOT_TTL_MS;
  for (const d of fs.readdirSync(TRASH_DIR)) {
    const p = path.join(TRASH_DIR, d);
    try { if (fs.statSync(p).mtimeMs < cutoff) rmTree(p); } catch (e) { log('  [跳过回收区] ' + d + '：' + e.message); }
  }
}
function undoTidy() {
  const dirs = fs.existsSync(TRASH_DIR) ? fs.readdirSync(TRASH_DIR).filter(d => fs.existsSync(path.join(TRASH_DIR, d, 'journal.json'))).sort() : [];
  if (!dirs.length) { log('[撤销] 没有可撤销的整理记录（回收区为空或已超过 7 天）。'); return; }
  const dir = path.join(TRASH_DIR, dirs[dirs.length - 1]);
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'journal.json'), 'utf8'));
  let ok = 0, skip = 0;
  for (const it of j.items.slice().reverse()) {
    const src = path.join(ROOT, it.to), dst = path.join(ROOT, it.from);
    try {
      if (!fs.existsSync(src)) { skip++; log('  [跳过] 已不存在：' + it.to); continue; }
      if (fs.existsSync(dst)) { skip++; log('  [跳过] 原位置已有同名文件，未覆盖：' + it.from); continue; }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.renameSync(src, dst); ok++;
    } catch (e) { skip++; log('  [跳过] ' + it.from + '：' + e.message); }
  }
  if (!skip) rmTree(dir);
  log('[撤销] 已还原 ' + ok + ' 项' + (skip ? '，跳过 ' + skip + ' 项（回收区保留，未删除）' : '') + '：整理时间 ' + j.at);
}
function tidy(o) {
  pruneTrash();
  const KEEP = new Set(['.git', 'input', 'output', 'test', '.runtime']);
  const actions = [];
  for (const p of pruneSnapshots(false)) actions.push(['删除过期快照', p, 'file']);
  if (fs.existsSync(PROFILE_DIR)) actions.push(['删除浏览器临时 profile', PROFILE_DIR, 'dir']);
  if (fs.existsSync(CHROME_TMP)) actions.push(['删除浏览器临时文件', CHROME_TMP, 'dir']);
  if (fs.existsSync(OUTPUT_DIR)) for (const d of fs.readdirSync(OUTPUT_DIR))
    if (/\.(staging|old)$/.test(d)) actions.push(['删除中断留下的临时目录', path.join(OUTPUT_DIR, d), 'dir']);
  for (const name of ['运行日志.txt', '.profile']) {
    const p = path.join(ROOT, name);
    if (fs.existsSync(p)) actions.push(['删除根目录遗留临时文件', p, fs.statSync(p).isDirectory() ? 'dir' : 'file']);
  }
  for (const f of fs.readdirSync(ROOT)) {
    const p = path.join(ROOT, f);
    if (KEEP.has(f) || !fs.statSync(p).isFile()) continue;
    if (/^snapshot-.*\.html$/i.test(f)) actions.push(['删除根目录快照', p, 'file']);
    else if (/\.html?$/i.test(f)) actions.push(['移动散落 HTML 到 input\\', p, 'move']);
  }
  if (fs.existsSync(OUTPUT_DIR)) {
    for (const d of fs.readdirSync(OUTPUT_DIR)) {
      const p = path.join(OUTPUT_DIR, d);
      try { if (fs.statSync(p).isDirectory() && fs.readdirSync(p).length === 0) actions.push(['删除空输出目录', p, 'dir']); } catch (_) {}
    }
  }
  for (const f of fs.readdirSync(ROOT)) {
    const p = path.join(ROOT, f);
    if (KEEP.has(f) || !fs.statSync(p).isDirectory()) continue;
    try { if (fs.readdirSync(p).length === 0) actions.push(['删除根目录空目录', p, 'dir']); } catch (_) {}
  }

  if (!actions.length) { log('[整理] 目录已整齐，无需处理。'); return; }
  log('[整理] ' + (o.apply ? '执行' : '预览（加 --apply 才执行）') + '，共 ' + actions.length + ' 项：');
  for (const [why, p] of actions) log('  · ' + why + '：' + path.relative(ROOT, p));
  if (!o.apply) return;
  // 铁律 12：高风险操作可撤销 —— 删除项先移入回收区，保留 7 天，--undo-tidy 还原
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const trash = path.join(TRASH_DIR, stamp);
  const journal = [];
  for (const [, p, kind] of actions) {
    try {
      if (kind !== 'move') {
        const dest = path.join(trash, path.relative(ROOT, p));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.renameSync(p, dest);
        journal.push({ from: path.relative(ROOT, p), to: path.relative(ROOT, dest) });
        continue;
      }
      if (kind === 'move') {
        fs.mkdirSync(INPUT_DIR, { recursive: true });
        const dest = uniquePath(path.join(INPUT_DIR, path.basename(p))); // 同名不覆盖，自动加 -1 后缀
        fs.renameSync(p, dest);
        if (path.basename(dest) !== path.basename(p)) log('  · 重名，已改名为 ' + path.basename(dest));
        journal.push({ from: path.relative(ROOT, p), to: path.relative(ROOT, dest) });
      }
    } catch (e) { log('  [跳过] ' + path.relative(ROOT, p) + '：' + e.message); }
  }
  if (journal.length) {
    fs.mkdirSync(trash, { recursive: true });
    fs.writeFileSync(path.join(trash, 'journal.json'), JSON.stringify({ at: new Date().toISOString(), items: journal }, null, 2), 'utf8');
    log('[整理] 已移入回收区：.runtime\\trash\\' + stamp + '（7 天后自动删除；双击「撤销上次整理.bat」可还原）');
  }
  log('[整理] 完成。新结构：input\\（输入）· output\\（输出）· .runtime\\（临时）· 根目录仅程序文件。');
}

async function doctor(o) {
  log('== 环境自检 ==');
  const chrome = findChrome(o.chrome);
  log('浏览器：' + chrome);
  log('Node：' + process.version + '，WebSocket：' + typeof WebSocket);
  if (typeof WebSocket === 'undefined') DIE('需要 Node 22+（原生 WebSocket）。');
  const { child, ver } = await launchChrome(chrome, []);
  await stopChrome(child);
  if (!ver) DIE('Chrome CDP 未能启动。');
  log('自检通过：本地 CDP 可用，无网络请求、无模型调用。');
}

async function main() {
  try {
    const o = parseArgs(process.argv.slice(2)); // 放进 try：参数错误也给友好提示并写日志
    if (o.help) { usage(); return; }
    if (o.undo) { undoTidy(); return; }
    if (o.tidy) { tidy(o); return; }
    if (o.doctor) { await doctor(o); return; }
    if (o.bootstrap) { o.files.forEach(bootstrap); return; }
    // 每次运行自动清掉超过 7 天的网页快照，避免工作盘堆积（铁律 1 / 4）
    pruneSnapshots(true);
    if (!o.files.length) {
      if (fs.existsSync(INPUT_DIR)) {
        o.files = fs.readdirSync(INPUT_DIR)
          .filter(f => /\.html?$/i.test(f))
          .map(f => path.join(INPUT_DIR, f));
      }
      if (!o.files.length) { usage(); process.exitCode = 2; return; }
      log('未指定文件，自动处理 input\\ 目录：' + o.files.length + ' 个 HTML');
    }
    if (!Number.isFinite(o.width) || !Number.isFinite(o.height) || o.width < 400 || o.height < 400) DIE('尺寸参数不合法');
    for (const k of ['minFont', 'limit', 'longMax']) if (!Number.isFinite(o[k]) || o[k] < 0) DIE('参数 ' + k + ' 不是合法数字');
    const chrome = findChrome(o.chrome);
    log('启动浏览器：' + chrome);
    const { child, port, ver } = await launchChrome(chrome, ['--hide-scrollbars', '--disable-extensions']);
    if (!ver) { await stopChrome(child); DIE('浏览器启动超时'); }
    log('CDP 就绪：' + (ver.Browser || ''));
    try {
      for (const file of o.files) {
        const isURLInput = /^https?:\/\//i.test(file);
        if (!isURLInput && !fs.existsSync(file)) DIE('文件不存在：' + file);
        // 多文件 + --out 时按文件名分子目录，避免互相覆盖
        const outDir = o.out ? (o.files.length > 1 ? path.join(o.out, slugOf(file)) : o.out) : path.join(OUTPUT_DIR, slugOf(file));
        const target = await fetch('http://127.0.0.1:' + port + '/json/new?' + encodeURIComponent('about:blank'), { method: 'PUT' });
        const t = await target.json();
        const cdp = await CDP.connect(t.webSocketDebuggerUrl);
        await cdp.send('Page.setBypassCSP', { enabled: true }).catch(() => {});
        const stage = stagingOf(outDir);
        rmTree(stage);                               // 上次崩溃留下的半成品
        fs.mkdirSync(stage, { recursive: true });
        try {
          await renderFile(cdp, file, o, stage);
          commitOutput(stage, outDir);
          log('已发布到：' + outDir);
        } catch (e) {
          if (fs.existsSync(path.join(stage, 'manifest.json'))) {
            // 渲染已完成、只是发布失败：保留新结果，绝不删除
            const busy = /EBUSY|EPERM|EACCES/.test(e.code || e.message);
            log('  └ [发布失败] ' + (busy ? '输出目录里有图片正被其他程序打开（看图软件、微信等）' : e.message));
            log('  └ 新生成的图片完好，在：' + stage);
            log('  └ 上一次的输出' + (fs.existsSync(path.join(outDir, 'manifest.json')) ? '未被改动' : '可能不完整，请以 .staging 为准') + '：' + outDir);
            log('  └ 处理办法：关闭正在查看这些图片的程序，再运行一次即可');
          } else {
            try { rmTree(stage); } catch (_) {}
            if (fs.existsSync(outDir)) log('  └ 生成失败，上一次的输出未被改动：' + outDir);
          }
          throw e;
        } finally { cdp.close(); }
      }
    } finally {
      await stopChrome(child);
    }
  } catch (e) {
    console.error('\n[失败] ' + e.message);
    process.exitCode = 1;
  } finally { flushLog(); }
}
main();
