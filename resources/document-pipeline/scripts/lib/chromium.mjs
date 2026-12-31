/**
 * Shared headless Chromium + CDP plumbing for the diagram renderers.
 *
 * Both `render-mermaid.mjs` and `render-plantuml.mjs` start one long-lived
 * browser, attach a page target over a hand-rolled CDP client, and tear the
 * process down reliably on normal exit and on failure. Keeping that in one
 * place stops the two renderers from drifting apart.
 *
 * No puppeteer: the extension ships a self-contained pipeline, and Node 22+
 * already provides the WebSocket the client needs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const NL = '\n';

/**
 * Flags shared by every Chromium we start.
 *
 * `--headless=new` and `--disable-gpu` keep rasterisation deterministic across
 * runs. Waiting is done through the page's own probe + `document.fonts`, not
 * `--virtual-time-budget`, which turns a wedged page into a hard hang.
 */
export const CHROME_ARGS = [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', '--disable-extensions', '--allow-file-access-from-files',
];

const BROWSER_PATHS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
  '/snap/bin/chromium',
  '/opt/google/chrome/chrome',
];

/** First existing browser from the named env vars, then the platform defaults. */
export function findBrowser(envNames = []) {
  const envs = [...envNames, 'CHROME_PATH', 'CHROME_BIN'];
  const candidates = [...envs.map(name => process.env[name]), ...BROWSER_PATHS].filter(Boolean);
  return candidates.find(candidate => fs.existsSync(candidate)) ?? null;
}

function launchChromium(browser, tmpDir) {
  const prof = fs.mkdtempSync(path.join(tmpDir, 'prof-'));
  // `--remote-debugging-port=0` lets Chrome pick a free port and publish it in
  // DevToolsActivePort; a hard-coded port collides with whatever else is running.
  const child = spawn(browser, [...CHROME_ARGS, '--user-data-dir=' + prof, '--remote-debugging-port=0', 'about:blank'], { windowsHide: true });
  child.stderr.on('data', () => {});   // Chrome is chatty on stderr and we do not surface it
  const portFile = path.join(prof, 'DevToolsActivePort');
  return new Promise((resolve, reject) => {
    let settled = false;
    const deadline = Date.now() + 60000;
    const timer = setInterval(() => {
      if (settled) return;
      if (fs.existsSync(portFile)) {
        const port = Number(fs.readFileSync(portFile, 'utf8').split(NL)[0].trim());
        if (port) { settled = true; clearInterval(timer); resolve({ child, port }); return; }
      }
      if (Date.now() > deadline) {
        settled = true; clearInterval(timer);
        try { child.kill(); } catch { /* already gone */ }
        reject(new Error('Chromium 启动超时（DevToolsActivePort 未出现）'));
      }
    }, 25);
    child.on('error', (e) => { if (!settled) { settled = true; clearInterval(timer); reject(e); } });
    child.on('close', () => { if (!settled) { settled = true; clearInterval(timer); reject(new Error('Chromium 提前退出')); } });
  });
}

/** Minimal CDP client over Node's global WebSocket. */
function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let nextId = 0;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      const slot = msg.id && pending.get(msg.id);
      if (!slot) return;
      pending.delete(msg.id);
      msg.error ? slot.reject(new Error(msg.error.message || JSON.stringify(msg.error))) : slot.resolve(msg.result);
    };
    ws.onerror = () => reject(new Error(`无法连接 Chromium 调试端口：${wsUrl}`));
    ws.onopen = () => resolve({
      send(method, params, sessionId) {
        const id = ++nextId;
        return new Promise((res, rej) => {
          pending.set(id, { resolve: res, reject: rej });
          ws.send(JSON.stringify({ id, method, params, sessionId }));
        });
      },
      close() { try { ws.close(); } catch { /* already closed */ } },
    });
  });
}

/** `rmSync` that tolerates the transient EPERM/EBUSY Windows hands out here. */
export function rmTemp(dir) {
  for (let attempt = 0; attempt < 10; attempt++) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { /* retry */ }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}

/**
 * Owns the one long-lived browser for a renderer run.
 *
 * `ensure()` is idempotent and returns the attached page state; `newPage()`
 * attaches another page target in the same browser for concurrent work.
 */
export function createChromium({ browser, tmpDir }) {
  let current = null;

  async function ensure() {
    if (current) return current;
    const { child, port } = await launchChromium(browser, tmpDir);
    const info = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    const cdp = await connectCdp(info.webSocketDebuggerUrl);
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    current = { child, cdp, sessionId, targetId };
    return current;
  }

  /**
   * Close the browser and wait for the process to actually be gone.
   *
   * Waiting matters: the `--user-data-dir` lives under our temp dir, and on
   * Windows a killed-but-not-yet-reaped Chrome still holds a lock on it, so the
   * subsequent `rmSync(tmp)` fails with EPERM.
   */
  async function close() {
    const c = current;
    current = null;
    if (!c) return;
    try { c.cdp.close(); } catch { /* already closed */ }
    if (c.child.exitCode !== null || c.child.signalCode !== null) return;
    await new Promise((resolve) => {
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(done, 10000);   // never hang the export on a stuck kill
      c.child.once('close', done);
      try { c.child.kill(); } catch { done(); }
    });
  }

  /** Attach another page target in the same browser; returns its session id. */
  async function newPage() {
    const c = await ensure();
    const { targetId } = await c.cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await c.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    return sessionId;
  }

  return {
    ensure,
    close,
    newPage,
    get cdp() { return current?.cdp; },
    get sessionId() { return current?.sessionId; },
  };
}

/** Tear the browser down on normal exit, signals and uncaught failures. */
export function installCleanup(close) {
  for (const sig of ['exit', 'SIGINT', 'SIGTERM']) {
    process.on(sig, () => { close(); if (sig !== 'exit') process.exit(sig === 'SIGINT' ? 130 : 143); });
  }
  process.on('uncaughtException', (e) => {
    console.error(String((e && e.stack) || e));
    close().finally(() => process.exit(1));
  });
  process.on('unhandledRejection', (e) => {
    console.error(String((e && e.stack) || e));
    close().finally(() => process.exit(1));
  });
}
