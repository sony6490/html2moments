#!/usr/bin/env node
'use strict';
/**
 * html2moments — 本地 0 token：HTML -> 微信朋友圈图片卡
 * 契约：源 HTML 中必须有 <section data-card="标题"> 块。
 * 无标记 -> 硬失败；用 --bootstrap 生成带标记副本供人工确认。
 * 依赖：Node 25 原生 WebSocket + 本机 Chrome/Edge。无 npm 包、无网络请求。
 */
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const ROOT = __dirname;
const LOG = path.join(ROOT, '运行日志.txt');
let logLines = [];
function log(s) { const line = new Date().toISOString() + '  ' + s; logLines.push(line); console.log(s); }
function flushLog() { fs.writeFileSync(LOG, logLines.join('\r\n') + '\r\n', 'utf8'); }

const DIE = (msg) => { log('[错误] ' + msg); throw new Error(msg); };

const CHROME_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

function parseArgs(argv) {
  const o = { files: [], width: 1080, height: 1080, mode: 'grid', shrink: false,
              minFont: 20, limit: 0, selector: '[data-card]', theme: path.join(ROOT, 'theme.css'), out: null, chrome: null,
              bootstrap: false, doctor: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--bootstrap') o.bootstrap = true;
    else if (a === '--selector') { const v = argv[++i]; if (!v) DIE('--selector 缺少选择器'); o.selector = v; }
    else if (a === '--doctor') o.doctor = true;
    else if (a === '--shrink') o.shrink = true;
    else if (a === '--no-theme') o.theme = null;
    else if (a === '--theme') { const v = argv[++i]; if (!v) DIE('--theme 缺少路径'); o.theme = path.resolve(v); }
    else if (a === '--long') o.mode = 'long';
    else if (a === '--grid') o.mode = 'grid';
    else if (a === '--width' || a === '--height' || a === '--min-font' || a === '--limit' || a === '--out' || a === '--chrome') {
      const v = argv[++i];
      if (!v) DIE(a + ' 缺少参数值');
      if (a === '--width') o.width = +v;
      else if (a === '--height') o.height = +v;
      else if (a === '--min-font') o.minFont = +v;
      else if (a === '--limit') o.limit = +v;
      else if (a === '--out') o.out = path.resolve(v);
      else if (a === '--chrome') o.chrome = path.resolve(v);
    } else if (a.startsWith('-')) DIE('未知参数：' + a);
    else o.files.push(path.resolve(a));
  }
  return o;
}

function usage() {
  console.log(`
用法：
  一键生成朋友圈图片.bat  input.html [input2.html ...] [选项]

选项：
  --bootstrap        生成带 data-card 标记的副本（*.cards.html），需人工确认后再跑主流程
  --selector CSS     指定卡片选择器，默认 [data-card]；脚本型页面可用如 "section.slide"
  --long             输出一张完整长图（默认 --grid：多张方图，最多 9 张）
  --width N          卡片宽度，默认 1080
  --height N         卡片高度，默认 1080（九宫格用方图；非方图会被朋友圈裁切）
  --min-font N       字号下限，默认 20
  --limit N          只取前 N 张卡（如 14 页幻灯片取前 9 页做九宫格）
  --no-theme         关闭默认可读性主题（保留原始字号）
  --theme PATH       指定主题 CSS
  --shrink           显式允许溢出时缩字号（默认硬失败）
  --out DIR          输出目录，默认 <html所在目录>/moments-images
  --chrome PATH      指定 Chrome / Edge 路径
  --doctor           环境自检
  -h, --help         本说明

输入契约：HTML 中必须有 <section data-card="卡片标题"> ... </section>
  data-card 的值会作为卡片标题；未写则用「卡片N」。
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

function bootstrap(file) {
  let html = fs.readFileSync(file, 'utf8');
  const has = /<[a-zA-Z][^>]*\sdata-card\s*=/.test(html) || /<[a-zA-Z][^>]*\sdata-card\b(?![-\w])/.test(html);
  if (has) { log('已存在 data-card 标记，无需 bootstrap：' + file); return; }
  const secs = [...html.matchAll(/<section\b([^>]*)>/gi)];
  if (!secs.length) {
    DIE('未找到 <section> 且无 data-card 标记。请手动给每个卡片容器加 data-card="标题" 后重试。');
  }
  let out = html, shifted = 0;
  for (let i = 0; i < secs.length; i++) {
    const m = secs[i];
    const raw = out.slice(m.index + shifted, m.index + shifted + m[0].length);
    if (/\sdata-card\b/.test(raw)) continue;
    const after = out.slice(m.index + shifted + raw.length);
    const dt = raw.match(/\sdata-title\s*=\s*"([^"]*)"/i);
    const hd = raw.match(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i);
    let title = dt ? dt[1] : (hd ? hd[1].replace(/<[^>]+>/g, '') : '').trim();
    if (!title) {
      const later = after.match(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i);
      title = later ? later[1].replace(/<[^>]+>/g, '').trim() : '卡片' + (i + 1);
    }
    title = title.replace(/["<>]/g, '').slice(0, 40);
    out = out.slice(0, m.index + shifted) + raw.replace(/^<section/i, '<section data-card="' + title + '"') + after;
    shifted += (' data-card="' + title + '"').length;
  }
  const dest = file.replace(/\.html?$/i, '') + '.cards.html';
  fs.writeFileSync(dest, out, 'utf8');
  log('[bootstrap] 已生成：' + dest + '（共 ' + secs.length + ' 个标记，请人工确认后用它作为输入）');
}

function escapeAttr(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }

async function renderFile(cdp, file, o) {
  const themeCss = o.theme && fs.existsSync(o.theme) ? fs.readFileSync(o.theme, 'utf8') : '';
  const url = 'file:///' + path.resolve(file).replace(/\\/g, '/');
  log('处理：' + file);
  await cdp.send('Page.navigate', { url });
  for (let i = 0; i < 60; i++) {
    const r = await cdp.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true });
    if (r.result.value === 'complete') break;
    await sleep(100);
  }
  await cdp.send('Emulation.setDeviceMetricsOverride',
    { width: o.width, height: o.height, deviceScaleFactor: 1, mobile: false });

  const collect = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const cards = [...document.querySelectorAll(${JSON.stringify(o.selector)})];
      cards.forEach((c, i) => { if (!c.hasAttribute('data-card')) c.setAttribute('data-card',
        c.getAttribute('data-title') || ((c.querySelector('h1,h2') || {}).textContent || '').trim() || ('卡片' + (i + 1))); });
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
    })()`, returnByValue: true
  });
  const { head, found } = collect.result.value;
  let list = collect.result.value.list;
  if (!found) DIE('未找到匹配元素（' + o.selector + '）：' + file + '。请先跑 --bootstrap，或用 --selector 指定卡片选择器。');
  if (o.limit > 0 && list.length > o.limit) { log('  └ 限制取前 ' + o.limit + ' 张（原 ' + list.length + ' 张）'); list = list.slice(0, o.limit); }
  if (o.mode === 'grid' && list.length > 9) {
    DIE('检测到 ' + list.length + ' 张卡，超过朋友圈九宫格上限 9。请用 --limit 9 取前 9 张，或改用 --long 输出长图。');
  }

  const outDir = o.out || path.join(path.dirname(file), 'moments-images');
  fs.mkdirSync(outDir, { recursive: true });
  const base = path.basename(file).replace(/\.html?$/i, '');
  const manifest = { source: path.resolve(file), mode: o.mode, size: [o.width, o.height],
                     minFont: o.minFont, shrink: o.shrink, cards: [], warnings: [] };
  const previews = [];

  const items = o.mode === 'long' ? [{ title: '长图', html: list.map(x => x.html).join('\n') }] : list;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const foot = escapeAttr(base + '  ·  ' + String(i + 1).padStart(2, '0') + ' / ' + String(items.length).padStart(2, '0'));
    const cardHtml = item.html.replace(/^<([a-zA-Z][^>]*)>/, (m, at) => {
      return /data-foot=/.test(at) ? m : '<' + at + ' data-foot="' + foot + '">';
    });

    let scale = 1, doc = '', check = null;
    for (;;) {
      const css = `
        html,body{margin:0!important;padding:0!important;width:${o.width}px!important;
          height:${o.height}px!important;overflow:hidden!important;background:#fff!important;}
        [data-card]{position:relative!important;display:block!important;box-sizing:border-box!important;
          zoom:${scale}!important;width:${Math.round(o.width / scale)}px!important;
          height:${Math.round(o.height / scale)}px!important;max-width:none!important;max-height:none!important;
          margin:0!important;padding:${Math.round(56 / scale)}px ${Math.round(60 / scale)}px ${Math.round(76 / scale)}px!important;
          overflow:hidden!important;background:#fff!important;transform:none!important;}
        [data-card]::after{content:attr(data-foot);position:absolute;left:60px;right:60px;bottom:24px;
          border-top:1px solid #e3e6e9;padding-top:12px;font:16px/1.4 "Microsoft YaHei",sans-serif;color:#7d858d;}
        ${o.mode === 'long' ? `
        html,body{height:auto!important;overflow:visible!important;}
        [data-card]{height:auto!important;min-height:${o.height}px!important;overflow:visible!important;}
        ` : ''}
      `;
      doc = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' + head +
            '<style>' + themeCss + '</style><style>' + css + '</style></head><body>' + cardHtml + '</body></html>';
      await cdp.send('Runtime.evaluate', {
        expression: 'document.open();document.write(' + JSON.stringify(doc) + ');document.close();'
      });
      await cdp.send('Runtime.evaluate', {
        expression: 'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(1))))', awaitPromise: true
      });
      check = (await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const c = document.querySelector('[data-card]');
          let min = 1e9;
          document.querySelectorAll('[data-card] *').forEach(e => {
            if ([...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()))
              min = Math.min(min, parseFloat(getComputedStyle(e).fontSize) || 1e9);
          });
          return { scroll: c.scrollHeight, client: c.clientHeight, minFont: min === 1e9 ? 999 : min };
        })()`, returnByValue: true
      })).result.value;
      const effMin = check.minFont * scale;
      const over = check.scroll > check.client;
      if (!over) {
        if (effMin < o.minFont) {
          const who = (await cdp.send('Runtime.evaluate', {
            expression: `(() => { let best = null;
              document.querySelectorAll('[data-card] *').forEach(e => {
                if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) return;
                const s = parseFloat(getComputedStyle(e).fontSize) || 1e9;
                if (!best || s < best.s) best = { s, t: e.tagName.toLowerCase(), c: String(e.className).slice(0,30) };
              }); return best; })()`, returnByValue: true
            })).result.value;
          DIE('第 ' + (i + 1) + ' 张卡字号 ' + effMin.toFixed(1) + 'px 低于下限 ' + o.minFont + 'px（最小元素：' +
              (who ? who.t + (who.c ? '.' + who.c.split(' ')[0] : '') : '未知') + '）。请精简文案或用 --theme 指定主题。');
        }
        break;
      }
      if (!o.shrink) {
        const detail = (await cdp.send('Runtime.evaluate', {
          expression: `(() => { const c = document.querySelector('[data-card]');
            return [...c.children].map(e => ({ tag: e.tagName, cls: String(e.className).slice(0,30),
              h: e.scrollHeight, mt: getComputedStyle(e).marginTop })).sort((a,b)=>b.h-a.h).slice(0,6); })()`,
          returnByValue: true
        })).result.value;
        const brief = detail.map(d => d.tag.toLowerCase() + (d.cls ? '.' + d.cls.split(' ')[0] : '') + ':' + d.h + 'px').join('，');
        DIE('第 ' + (i + 1) + ' 张卡内容溢出 ' + (check.scroll - check.client) + 'px（' + item.title +
            '）。主要高度来源：' + brief + '。请拆分内容；如确需压缩请用 --shrink。');
      }
      const next = +(scale - 0.05).toFixed(2);
      if (next < 0.6) DIE('第 ' + (i + 1) + ' 张卡即使缩放到 60% 仍溢出，请拆分内容。');
      if (check.minFont * next < o.minFont) {
        DIE('第 ' + (i + 1) + ' 张卡缩放会跌破 ' + o.minFont + 'px 字号下限，停止压缩。请拆分内容。');
      }
      log('  └ 第 ' + (i + 1) + ' 张溢出 ' + (check.scroll - check.client) + 'px，缩放至 ' + next);
      scale = next;
    }

    let capture;
    if (o.mode === 'long') {
      const h = (await cdp.send('Runtime.evaluate', {
        expression: 'document.documentElement.scrollHeight', returnByValue: true
      })).result.value;
      await cdp.send('Emulation.setDeviceMetricsOverride',
        { width: o.width, height: Math.max(o.height, h), deviceScaleFactor: 1, mobile: false });
      await sleep(150);
      capture = await cdp.send('Page.captureScreenshot', {
        format: 'png', fromSurface: true, captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: o.width, height: Math.max(o.height, h), scale: 1 }
      });
    } else {
      capture = await cdp.send('Page.captureScreenshot', {
        format: 'png', fromSurface: true,
        clip: { x: 0, y: 0, width: o.width, height: o.height, scale: 1 }
      });
    }
    const fileOut = path.join(outDir, (o.mode === 'long' ? 'long-image.png'
      : 'card' + String(i + 1).padStart(2, '0') + '.png'));
    fs.writeFileSync(fileOut, Buffer.from(capture.data, 'base64'));
    manifest.cards.push({ file: path.basename(fileOut), title: item.title,
                          overflowPx: check.scroll - check.client, scale,
                          minFont: +(check.minFont * scale).toFixed(1) });
    previews.push({ file: path.basename(fileOut), title: item.title });
    log('  ✓ ' + path.basename(fileOut) + '  ' + item.title +
        (scale < 1 ? '  (缩放 ' + scale + ')' : ''));
  }

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  const thumbW = o.mode === 'long' ? 320 : 260;
  const preview = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>预览 · ' +
    escapeAttr(base) + '</title><style>body{font-family:"Microsoft YaHei",sans-serif;background:#eef1f4;margin:0;padding:28px}' +
    'h1{font-size:22px;margin:0 0 6px}p{color:#5b646d;font-size:14px;margin:0 0 20px}' +
    '.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(' + thumbW + 'px,1fr));gap:16px;max-width:1200px}' +
    '.i{background:#fff;border:1px solid #dfe4e9;border-radius:6px;padding:8px}img{width:100%;display:block}' +
    'span{display:block;text-align:center;font-size:13px;color:#6b747c;padding-top:6px}</style></head><body>' +
    '<h1>' + escapeAttr(base) + ' · 朋友圈图片预览</h1><p>' + items.length + ' 张 · ' + o.width + '×' + o.height +
    ' · 按编号顺序上传</p><div class="g">' + previews.map(p =>
      '<div class="i"><img src="' + p.file + '"><span>' + escapeAttr(p.title) + '</span></div>').join('') +
    '</div></body></html>';
  fs.writeFileSync(path.join(outDir, '预览.html'), preview, 'utf8');
  log('完成：' + outDir + '（manifest.json + 预览.html 已生成）');
}

async function doctor(o) {
  log('== 环境自检 ==');
  const chrome = findChrome(o.chrome);
  log('浏览器：' + chrome);
  log('Node：' + process.version + '，WebSocket：' + (typeof WebSocket));
  if (typeof WebSocket === 'undefined') DIE('Node 版本过低，需要 Node 22+（原生 WebSocket）。');
  const port = await freePort();
  const profile = path.join(ROOT, '.profile');
  fs.mkdirSync(profile, { recursive: true });
  const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run',
    '--user-data-dir=' + profile, '--remote-debugging-port=' + port,
    '--window-size=1200,1600', 'about:blank'], { stdio: 'ignore' });
  let ok = false;
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch('http://127.0.0.1:' + port + '/json/version'); if (r.ok) { ok = true; break; } } catch (_) {}
    await sleep(100);
  }
  child.kill();
  if (!ok) DIE('Chrome CDP 未能启动，检查防火墙或浏览器路径。');
  log('自检通过：本地 CDP 可用，全程无网络请求、无模型调用。');
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  try {
    if (o.help) { usage(); return; }
    if (o.doctor) { await doctor(o); return; }
    if (!o.files.length) { usage(); process.exitCode = 2; return; }
    if (o.bootstrap) { o.files.forEach(bootstrap); return; }
    if (!Number.isFinite(o.width) || !Number.isFinite(o.height) || o.width < 400 || o.height < 400) DIE('尺寸参数不合法');
    const chrome = findChrome(o.chrome);
    const port = await freePort();
    const profile = path.join(ROOT, '.profile');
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
        if (!fs.existsSync(file)) DIE('文件不存在：' + file);
        const target = await fetch('http://127.0.0.1:' + port + '/json/new?' + encodeURIComponent('about:blank'), { method: 'PUT' });
        const t = await target.json();
        const cdp = await CDP.connect(t.webSocketDebuggerUrl);
        try { await renderFile(cdp, file, o); } finally { cdp.close(); }
      }
    } finally { child.kill(); }
  } catch (e) {
    console.error('\n[失败] ' + e.message);
    process.exitCode = 1;
  } finally { flushLog(); }
}
main();
