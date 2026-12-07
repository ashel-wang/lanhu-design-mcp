import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Candidate DevToolsActivePort paths across Windows, macOS, and Linux.
 * @param {string} [customDir]
 */
export function getCandidateDevToolsPortFiles(customDir) {
  const candidates = [];
  if (customDir) {
    candidates.push(path.join(customDir, 'DevToolsActivePort'));
    return candidates;
  }

  const platform = process.platform;
  const home = os.homedir();

  if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    candidates.push(
      path.join(localAppData, 'Google', 'Chrome', 'User Data', 'DevToolsActivePort'),
      path.join(localAppData, 'Google', 'Chrome SxS', 'User Data', 'DevToolsActivePort'),
      path.join(localAppData, 'Microsoft', 'Edge', 'User Data', 'DevToolsActivePort'),
      path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'User Data', 'DevToolsActivePort'),
      path.join(localAppData, 'Chromium', 'User Data', 'DevToolsActivePort')
    );
  } else if (platform === 'darwin') {
    const appSupport = path.join(home, 'Library', 'Application Support');
    candidates.push(
      path.join(appSupport, 'Google', 'Chrome', 'DevToolsActivePort'),
      path.join(appSupport, 'Google', 'Chrome Canary', 'DevToolsActivePort'),
      path.join(appSupport, 'Microsoft Edge', 'DevToolsActivePort'),
      path.join(appSupport, 'Arc', 'User Data', 'DevToolsActivePort'),
      path.join(appSupport, 'Dia', 'User Data', 'DevToolsActivePort'),
      path.join(appSupport, 'BraveSoftware', 'Brave-Browser', 'DevToolsActivePort'),
      path.join(appSupport, 'Chromium', 'DevToolsActivePort')
    );
  } else {
    const cfg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    candidates.push(
      path.join(cfg, 'google-chrome', 'DevToolsActivePort'),
      path.join(cfg, 'microsoft-edge', 'DevToolsActivePort'),
      path.join(cfg, 'chromium', 'DevToolsActivePort'),
      path.join(cfg, 'BraveSoftware', 'Brave-Browser', 'DevToolsActivePort')
    );
  }

  return candidates;
}

/**
 * Discover Chrome CDP WebSocket URL from --cdp-url or DevToolsActivePort.
 * @param {{ cdpUrl?: string, browserDataDir?: string }} [opts]
 */
export async function discoverCdpEndpoint(opts = {}) {
  if (opts.cdpUrl) {
    const raw = opts.cdpUrl.trim().replace(/\/+$/, '');
    if (raw.startsWith('ws://') || raw.startsWith('wss://')) {
      return { wsUrl: raw, source: 'cdpUrl', httpBase: null };
    }
    const res = await fetch(`${raw}/json/version`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) {
      throw new Error(`CDP HTTP endpoint ${raw}/json/version returned ${res.status}`);
    }
    const info = await res.json();
    if (!info.webSocketDebuggerUrl) {
      throw new Error(`CDP endpoint ${raw}/json/version did not return webSocketDebuggerUrl`);
    }
    return { wsUrl: info.webSocketDebuggerUrl, source: 'cdpUrl', httpBase: raw };
  }

  const checked = getCandidateDevToolsPortFiles(opts.browserDataDir);
  for (const filePath of checked) {
    if (!fs.existsSync(filePath)) continue;
    const lines = fs
      .readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length >= 2 && /^\d+$/.test(lines[0])) {
      const port = lines[0];
      const wsPath = lines[1].startsWith('/') ? lines[1] : `/${lines[1]}`;
      return {
        wsUrl: `ws://127.0.0.1:${port}${wsPath}`,
        source: `DevToolsActivePort (${filePath})`,
        httpBase: `http://127.0.0.1:${port}`,
      };
    }
  }

  // Fallback to default local debugging port 9222 if active
  try {
    const res = await fetch('http://127.0.0.1:9222/json/version', {
      signal: AbortSignal.timeout(1200),
    });
    if (res.ok) {
      const info = await res.json();
      if (info.webSocketDebuggerUrl) {
        return {
          wsUrl: info.webSocketDebuggerUrl,
          source: 'http://127.0.0.1:9222',
          httpBase: 'http://127.0.0.1:9222',
        };
      }
    }
  } catch {
    // ignore fallback probe failure
  }

  throw new Error(
    `No Chrome CDP endpoint found. Checked DevToolsActivePort in ${checked.length} locations and http://127.0.0.1:9222.`
  );
}

/**
 * Minimal zero-dependency CDP JSON-RPC client over Node 22 native WebSocket.
 */
export class CdpClient {
  #ws;
  #nextId = 1;
  #pending = new Map();

  constructor(wsUrl, timeoutMs = 5000) {
    this.wsUrl = wsUrl;
    this.timeoutMs = timeoutMs;
  }

  async connect() {
    if (typeof WebSocket === 'undefined') {
      throw new Error('Node.js 22+ native WebSocket is required.');
    }
    this.#ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          this.#ws?.close();
        } catch {
          // ignore close errors during timeout
        }
        reject(
          new Error(
            `Timed out connecting to Chrome CDP (${this.wsUrl}). If Chrome prompted "Allow remote debugging?", click Allow or pass --cookie / LANHU_COOKIE.`
          )
        );
      }, this.timeoutMs);

      this.#ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
      this.#ws.addEventListener(
        'error',
        (err) => {
          clearTimeout(timer);
          reject(new Error(`WebSocket connection failed: ${err.message || 'error'}`));
        },
        { once: true }
      );
    });

    this.#ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.id && this.#pending.has(msg.id)) {
          const { resolve, reject, timer } = this.#pending.get(msg.id);
          clearTimeout(timer);
          this.#pending.delete(msg.id);
          if (msg.error) {
            reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
          } else {
            resolve(msg.result || {});
          }
        }
      } catch {
        // ignore malformed frames
      }
    });

    this.#ws.addEventListener('close', () => {
      for (const { reject, timer } of this.#pending.values()) {
        clearTimeout(timer);
        reject(new Error('CDP WebSocket closed unexpectedly'));
      }
      this.#pending.clear();
    });
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 8000) {
    if (!this.#ws || this.#ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP WebSocket is not open'));
    }
    const id = this.#nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#ws.send(JSON.stringify(payload));
    });
  }

  close() {
    try {
      this.#ws?.close();
    } catch {
      // ignore close errors
    }
  }
}

function formatLanhuCookieHeader(cookies) {
  const byName = new Map();
  for (const c of cookies) {
    const domain = (c.domain || '').toLowerCase();
    if (!domain.endsWith('lanhuapp.com')) continue;
    byName.set(c.name, c.value);
  }
  return Array.from(byName.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

/**
 * Probe Chrome CDP availability without mutating tabs.
 */
export async function probeCdp(opts = {}) {
  try {
    const endpoint = await discoverCdpEndpoint(opts);
    const client = new CdpClient(endpoint.wsUrl, 3000);
    await client.connect();
    try {
      const { targetInfos = [] } = await client.send('Target.getTargets', {}, undefined, 3000);
      const lanhuTargets = targetInfos.filter(
        (t) => t.type === 'page' && String(t.url || '').includes('lanhuapp.com')
      );
      return {
        available: true,
        source: endpoint.source,
        wsUrl: endpoint.wsUrl,
        lanhuTabsOpen: lanhuTargets.length,
        error: null,
      };
    } finally {
      client.close();
    }
  } catch (err) {
    return {
      available: false,
      source: null,
      wsUrl: null,
      lanhuTabsOpen: 0,
      error: err.message,
    };
  }
}

/**
 * Extract lanhuapp.com session cookies from an active Chrome instance via CDP.
 * Prioritizes the browserContextId of any open lanhuapp.com tab; falls back to
 * Storage.getCookies across contexts and Network.getCookies on an attached page.
 * Never logs raw cookie values.
 *
 * @param {{ cdpUrl?: string, browserDataDir?: string }} [opts]
 */
export async function getLanhuCookiesFromCdp(opts = {}) {
  const endpoint = await discoverCdpEndpoint(opts);
  const client = new CdpClient(endpoint.wsUrl, 5000);
  await client.connect();

  try {
    const { targetInfos = [] } = await client.send('Target.getTargets');
    const pageTargets = targetInfos.filter((t) => t.type === 'page');
    const lanhuPages = pageTargets.filter((t) => String(t.url || '').includes('lanhuapp.com'));

    const orderedContextIds = [];
    for (const t of [...lanhuPages, ...pageTargets]) {
      if (t.browserContextId && !orderedContextIds.includes(t.browserContextId)) {
        orderedContextIds.push(t.browserContextId);
      }
    }

    // 1. Browser-level Storage.getCookies (zero tab creation)
    for (const ctxId of orderedContextIds) {
      try {
        const { cookies = [] } = await client.send('Storage.getCookies', {
          browserContextId: ctxId,
        });
        const header = formatLanhuCookieHeader(cookies);
        if (header) {
          return {
            cookieHeader: header,
            cookieCount: header.split('; ').length,
            source: endpoint.source,
            wsUrl: endpoint.wsUrl,
            browserContextId: ctxId,
          };
        }
      } catch {
        // try next context
      }
    }

    try {
      const { cookies = [] } = await client.send('Storage.getCookies', {});
      const header = formatLanhuCookieHeader(cookies);
      if (header) {
        return {
          cookieHeader: header,
          cookieCount: header.split('; ').length,
          source: endpoint.source,
          wsUrl: endpoint.wsUrl,
        };
      }
    } catch {
      // fall through to page-session Network.getCookies
    }

    // 2. Fallback: attach to an existing lanhuapp.com tab (or open a hidden tab briefly)
    let createdTargetId = null;
    let targetId = lanhuPages[0]?.targetId;
    if (!targetId) {
      const created = await client.send('Target.createTarget', {
        url: 'https://lanhuapp.com/web/',
        background: true,
      });
      targetId = created.targetId;
      createdTargetId = targetId;
      await new Promise((r) => setTimeout(r, 1500));
    }

    try {
      const { sessionId } = await client.send('Target.attachToTarget', {
        targetId,
        flatten: true,
      });
      try {
        const { cookies = [] } = await client.send(
          'Network.getCookies',
          { urls: ['https://lanhuapp.com/'] },
          sessionId
        );
        const header = formatLanhuCookieHeader(cookies);
        if (!header) {
          throw new Error(
            'Connected to Chrome CDP, but no lanhuapp.com session cookies were found. Please sign in to lanhuapp.com in Chrome first.'
          );
        }
        return {
          cookieHeader: header,
          cookieCount: header.split('; ').length,
          source: endpoint.source,
          wsUrl: endpoint.wsUrl,
        };
      } finally {
        await client.send('Target.detachFromTarget', { sessionId }).catch(() => {});
      }
    } finally {
      if (createdTargetId) {
        await client.send('Target.closeTarget', { targetId: createdTargetId }).catch(() => {});
      }
    }
  } finally {
    client.close();
  }
}

/**
 * Execute an authenticated fetch inside an open lanhuapp.com tab (or ephemeral tab)
 * as a resilient fallback if direct cookie replay is rejected.
 */
export async function fetchJsonViaCdpTab(apiUrl, opts = {}) {
  const endpoint = await discoverCdpEndpoint(opts);
  const client = new CdpClient(endpoint.wsUrl, 5000);
  await client.connect();

  try {
    const { targetInfos = [] } = await client.send('Target.getTargets');
    const lanhuPage = targetInfos.find(
      (t) => t.type === 'page' && String(t.url || '').includes('lanhuapp.com')
    );

    let createdTargetId = null;
    let targetId = lanhuPage?.targetId;
    if (!targetId) {
      const created = await client.send('Target.createTarget', {
        url: 'https://lanhuapp.com/web/',
        background: true,
      });
      targetId = created.targetId;
      createdTargetId = targetId;
      await new Promise((r) => setTimeout(r, 2000));
    }

    try {
      const { sessionId } = await client.send('Target.attachToTarget', {
        targetId,
        flatten: true,
      });
      try {
        await client.send('Runtime.enable', {}, sessionId);
        const evalRes = await client.send(
          'Runtime.evaluate',
          {
            expression: `(async () => {
              const r = await fetch(${JSON.stringify(apiUrl)}, { credentials: 'include' });
              return JSON.stringify({ status: r.status, body: await r.json() });
            })()`,
            awaitPromise: true,
            returnByValue: true,
          },
          sessionId,
          15000
        );
        const parsed = JSON.parse(evalRes?.result?.value || '{}');
        return parsed.body;
      } finally {
        await client.send('Target.detachFromTarget', { sessionId }).catch(() => {});
      }
    } finally {
      if (createdTargetId) {
        await client.send('Target.closeTarget', { targetId: createdTargetId }).catch(() => {});
      }
    }
  } finally {
    client.close();
  }
}
