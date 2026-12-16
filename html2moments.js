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
const { spawn } = require('child_process');

const ROOT = __dirname;
const INPUT_DIR = path.join(ROOT, 'input');          // 用户放置待转换 HTML
const OUTPUT_DIR = path.join(ROOT, 'output');        // 所有生成图片集中在此
const RUNTIME_DIR = path.join(ROOT, '.runtime');     // 运行时缓存（每次清理）
const PROFILE_DIR = path.join(RUNTIME_DIR, 'profile');
const SNAPSHOT_DIR = path.join(RUNTIME_DIR, 'snapshots');
const LOG = path.join(RUNTIME_DIR, 'log.txt');
const LONG_MAX_DEFAULT = 4000; // 单张长图高度阈值（待微信实测校准）
let logLines = [];
function log(s) { const line = new Date().toISOString() + '  ' + s; logLines.push(line); console.log(s); }
function flushLog() {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  fs.writeFileSync(LOG, logLines.join('\r\n') + '\r\n', 'utf8');
}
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
    out: null, chrome: null, bootstrap: false, doctor: false, tidy: false, apply: false, help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--bootstrap') o.bootstrap = true;
    else if (a === '--doctor') o.doctor = true;
    else if (a === '--tidy') o.tidy = true;
    else if (a === '--apply') o.apply = true;
    else if (a === '--shrink') o.shrink = true;
    else if (a === '--strict') o.strict = true;
    else if (a === '--no-theme') o.theme = null;
    else if (a === '--long') o.mode = 'long';
    else if (a === '--grid') o.mode = 'grid';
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
  --tidy [--apply]   整理目录：预览/执行清理（临时文件、快照、profile、根目录散落 HTML）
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
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id); this.pending.delete(m.id);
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
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

function escapeAttr(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }

function addFoot(html, foot) {
  return html.replace(/^<([a-zA-Z][^>]*)>/, (m, at) =>
    /data-foot=/.test(at) ? m : '<' + at + ' data-foot="' + foot + '">');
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
    const hd = raw.match(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i);
    let title = dt ? dt[1] : (hd ? hd[1].replace(/<[^>]+>/g, '') : '').trim();
    if (!title) {
      const later = after.match(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i);
      title = later ? later[1].replace(/<[^>]+>/g, '').trim() : '卡片' + (i + 1);
    }
    title = title.replace(/["<>]/g, '').slice(0, 40);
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
  for (let i = 0; i < 80; i++) {
    const r = await cdp.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true });
    if (r.result.value === 'complete') break;
    await sleep(100);
  }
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
    expression: '({title:document.title||"",len:(document.body&&document.body.innerText||"").trim().length})',
    returnByValue: true
  })).result.value;
  if (/登录|验证|login|sign in|access denied|禁止访问/i.test(guard.title)) DIE('页面需要登录或被拒绝访问：' + guard.title);
  if (guard.len < 40) DIE('页面内容过少（' + guard.len + ' 字符），可能是空页或加载失败。');
  return null;
}

async function detectSelector(cdp, strict) {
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
      if (top.length >= 2) {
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
    [data-card]::after{content:attr(data-foot);position:absolute;left:60px;right:60px;bottom:24px;
      border-top:1px solid #e3e6e9;padding-top:12px;font:16px/1.4 "Microsoft YaHei",sans-serif;color:#7d858d;}
  `;
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' + head +
         '<style>' + themeCss + '</style><style>' + css + '</style></head><body>' + body + '</body></html>';
}

async function writeDoc(cdp, doc) {
  await cdp.send('Runtime.evaluate', {
    expression: 'document.open();document.write(' + JSON.stringify(doc) + ');document.close();'
  });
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
      const css = await (await fetch(new URL(m[1], base).href)).text();
      html = html.replace(m[0], '<style>' + css + '</style>');
    } catch (_) {}
  }
  html = html.replace(/\b(src|href)=["']([^"']+)["']/gi, (all, attr, val) => {
    if (/^(data:|#|javascript:|mailto:)/i.test(val)) return all;
    try { return attr + '="' + new URL(val, base).href + '"'; } catch (_) { return all; }
  });
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  const p = path.join(SNAPSHOT_DIR, 'snapshot-' + Date.now() + '.html');
  fs.writeFileSync(p, html, 'utf8');
  log('  └ 已存抓取快照：' + path.basename(p) + '（离线可复现，铁律 3 审查范围内）');
  return p;
}

async function renderFile(cdp, file, o, outDir) {
  const themeCss = o.theme && fs.existsSync(o.theme) ? fs.readFileSync(o.theme, 'utf8') : '';
  const isURL = /^https?:\/\//i.test(file);
  let working = file, workingIsURL = isURL;
  let url = isURL ? file : 'file:///' + path.resolve(file).replace(/\\/g, '/');
  log('处理：' + (isURL ? file : path.basename(file)));
  const navErr = await navigate(cdp, url, isURL);
  if (navErr) {
    if (!isURL) DIE('页面无法打开：' + navErr);
    working = await fetchFallback(file);
    workingIsURL = false;
    url = 'file:///' + path.resolve(working).replace(/\\/g, '/');
    const err2 = await navigate(cdp, url, false);
    if (err2) DIE('抓取后的本地页面也无法打开：' + err2);
  } else if (isURL) {
    const snap = (await cdp.send('Runtime.evaluate', {
      expression: 'document.documentElement.outerHTML', returnByValue: true
    })).result.value;
    const snapPath = path.join(SNAPSHOT_DIR, 'snapshot-' + Date.now() + '.html');
    fs.mkdirSync(INPUT_DIR, { recursive: true });
    fs.writeFileSync(snapPath, snap, 'utf8');
    log('  └ 已存网页快照：' + path.basename(snapPath) + '（离线可复现，铁律 3 审查范围内）');
  }
  await cdp.send('Emulation.setDeviceMetricsOverride',
    { width: o.width, height: o.height, deviceScaleFactor: 1, mobile: false });

  const auto = o.selector === null;
  const detected = auto ? await detectSelector(cdp, o.strict) : { selector: o.selector, count: -1, score: 999 };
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
  if (!raw.found) DIE('页面内没有可处理的卡片内容。');
  let list = raw.list;
  if (o.limit > 0 && list.length > o.limit) { log('  └ 限制取前 ' + o.limit + ' 张'); list = list.slice(0, o.limit); }
  if (list.length === 0) DIE('没有可用卡片。');

  const base = isURL
    ? new URL(file).hostname.replace(/[^a-zA-Z0-9_-]/g, '_') + '_' +
      new URL(file).pathname.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60)
    : path.basename(file).replace(/\.html?$/i, '');
  const pad = (n) => String(n).padStart(2, '0');
  list = list.map((x, i) => ({ ...x,
    foot: escapeAttr(base + '  ·  ' + pad(i + 1) + ' / ' + pad(list.length)),
    html: addFoot(x.html, escapeAttr(base + '  ·  ' + pad(i + 1) + ' / ' + pad(list.length))),
  }));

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
  const manifest = {
    source: isURL ? file : path.resolve(file), auto: auto, detectedSelector: detected.selector,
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
        if (check.minFont < o.minFont) DIE('长图字号 ' + check.minFont.toFixed(1) + 'px 低于下限（' + check.who + '）');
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
    const full = await cdp.send('Page.captureScreenshot', {
      format: 'png', fromSurface: true, captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: o.width, height: totalH, scale: 1 }
    });
    fs.writeFileSync(path.join(outDir, 'long-image.png'), Buffer.from(full.data, 'base64'));
    manifest.cards.push({ file: 'long-image.png', title: '完整长图', count: list.length, scale: 1 });
    results.push({ file: 'long-image.png', title: '完整长图（' + list.length + ' 页）' });
    log('  ✓ long-image.png（' + o.width + '×' + totalH + '）');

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
      log('  ✓ ' + f + '  ' + list[i].title);
    }
  }

  manifest.warnings.push('自动识别置信来源：' +
    (detected.synthesized ? '纯文字合成（confidence: low，建议手工加 data-card）' :
     detected.fallback ? '兜底 body（confidence: low）' : detected.selector));
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(path.join(outDir, '预览.html'), makePreview(outDir, base, o, results), 'utf8');
  log('完成：' + outDir + '（' + results.length + ' 张输出）');
}

function tidy(o) {
  const KEEP = new Set(['.git', 'input', 'output', 'test', '.runtime']);
  const actions = [];
  const cutoff = Date.now() - 7 * 86400 * 1000;

  if (fs.existsSync(SNAPSHOT_DIR)) {
    for (const f of fs.readdirSync(SNAPSHOT_DIR)) {
      const p = path.join(SNAPSHOT_DIR, f);
      try { if (fs.statSync(p).mtimeMs < cutoff) actions.push(['删除过期快照', p, 'file']); } catch (_) {}
    }
  }
  if (fs.existsSync(PROFILE_DIR)) actions.push(['删除浏览器临时 profile', PROFILE_DIR, 'dir']);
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
  for (const [why, p, kind] of actions) log('  · ' + why + '：' + path.relative(ROOT, p));
  if (!o.apply) return;
  for (const [, p, kind] of actions) {
    try {
      if (kind === 'move') {
        fs.mkdirSync(INPUT_DIR, { recursive: true });
        fs.renameSync(p, path.join(INPUT_DIR, path.basename(p)));
      } else if (kind === 'dir') fs.rmSync(p, { recursive: true, force: true });
      else fs.unlinkSync(p);
    } catch (e) { log('  [跳过] ' + path.relative(ROOT, p) + '：' + e.message); }
  }
  log('[整理] 完成。新结构：input\\（输入）· output\\（输出）· .runtime\\（临时）· 根目录仅程序文件。');
}

async function doctor(o) {
  log('== 环境自检 ==');
  const chrome = findChrome(o.chrome);
  log('浏览器：' + chrome);
  log('Node：' + process.version + '，WebSocket：' + typeof WebSocket);
  if (typeof WebSocket === 'undefined') DIE('需要 Node 22+（原生 WebSocket）。');
  const port = await freePort();
  const profile = PROFILE_DIR;
  fs.mkdirSync(profile, { recursive: true });
  const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run',
    '--user-data-dir=' + profile, '--remote-debugging-port=' + port,
    '--window-size=1200,1600', 'about:blank'], { stdio: 'ignore' });
  let ok = false;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch('http://127.0.0.1:' + port + '/json/version'); if (r.ok) { ok = true; break; } } catch (_) {}
    await sleep(100);
  }
  child.kill();
  if (!ok) DIE('Chrome CDP 未能启动。');
  log('自检通过：本地 CDP 可用，无网络请求、无模型调用。');
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  try {
    if (o.help) { usage(); return; }
    if (o.tidy) { tidy(o); return; }
    if (o.doctor) { await doctor(o); return; }
    if (o.bootstrap) { o.files.forEach(bootstrap); return; }
    // 每次运行自动清掉超过 7 天的网页快照，避免工作盘堆积（铁律 1 / 4）
    if (fs.existsSync(SNAPSHOT_DIR)) {
      const cutoff = Date.now() - 7 * 86400 * 1000;
      for (const f of fs.readdirSync(SNAPSHOT_DIR)) {
        const p = path.join(SNAPSHOT_DIR, f);
        try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch (_) {}
      }
    }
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
    const chrome = findChrome(o.chrome);
    const port = await freePort();
    const profile = PROFILE_DIR;
    fs.mkdirSync(profile, { recursive: true });
    log('启动浏览器：' + chrome + '，端口 ' + port);
    const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars',
      '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--user-data-dir=' + profile, '--remote-debugging-port=' + port,
      '--window-size=1200,1600', 'about:blank'], { stdio: 'ignore' });
    let ver = null;
    for (let i = 0; i < 80; i++) {
      try { const r = await fetch('http://127.0.0.1:' + port + '/json/version'); if (r.ok) { ver = await r.json(); break; } } catch (_) {}
      await sleep(100);
    }
    if (!ver) { child.kill(); DIE('浏览器启动超时'); }
    log('CDP 就绪：' + (ver.Browser || ''));
    try {
      for (const file of o.files) {
        const isURLInput = /^https?:\/\//i.test(file);
        if (!isURLInput && !fs.existsSync(file)) DIE('文件不存在：' + file);
        let outDir = o.out;
        if (!outDir) {
          if (isURLInput) {
            const u = new URL(file);
            const slug = u.hostname.replace(/[^a-zA-Z0-9_-]/g, '_') + '_' +
              u.pathname.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
            outDir = path.join(OUTPUT_DIR, slug);
          } else {
            outDir = path.join(OUTPUT_DIR, path.basename(file).replace(/\.html?$/i, '') || 'input');
          }
        }
        const target = await fetch('http://127.0.0.1:' + port + '/json/new?' + encodeURIComponent('about:blank'), { method: 'PUT' });
        const t = await target.json();
        const cdp = await CDP.connect(t.webSocketDebuggerUrl);
        try { await renderFile(cdp, file, o, outDir); } finally { cdp.close(); }
      }
    } finally {
      child.kill();
      await sleep(300);
      try { fs.rmSync(PROFILE_DIR, { recursive: true, force: true }); } catch (_) {}
    }
  } catch (e) {
    console.error('\n[失败] ' + e.message);
    process.exitCode = 1;
  } finally { flushLog(); }
}
main();
