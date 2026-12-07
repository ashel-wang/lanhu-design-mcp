import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CONFIG_DIR = path.join(os.homedir(), '.lanhu-design-mcp');
export const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');

const VALID_MODES = new Set(['auto', 'chrome', 'cookie']);

/**
 * Load persisted configuration from ~/.lanhu-design-mcp/config.json.
 * @returns {{ mode: string, cdpUrl?: string, browserDataDir?: string, concurrency?: number }}
 */
export function loadConfig() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      return { mode: 'auto' };
    }
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      mode: VALID_MODES.has(parsed.mode) ? parsed.mode : 'auto',
      ...(parsed.cdpUrl ? { cdpUrl: parsed.cdpUrl } : {}),
      ...(parsed.browserDataDir ? { browserDataDir: parsed.browserDataDir } : {}),
      ...(Number.isInteger(parsed.concurrency) && parsed.concurrency > 0
        ? { concurrency: parsed.concurrency }
        : {}),
    };
  } catch {
    return { mode: 'auto' };
  }
}

/**
 * Save configuration to ~/.lanhu-design-mcp/config.json.
 * @param {Record<string, any>} nextConfig
 */
export function saveConfig(nextConfig) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const merged = { ...loadConfig(), ...nextConfig };
  if (merged.mode && !VALID_MODES.has(merged.mode)) {
    throw new Error(`Invalid mode "${merged.mode}". Expected auto | chrome | cookie.`);
  }
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  return merged;
}

/**
 * Reset saved configuration file.
 */
export function resetConfig() {
  if (fs.existsSync(CONFIG_PATH)) {
    fs.unlinkSync(CONFIG_PATH);
  }
  return { mode: 'auto' };
}

/**
 * Resolve effective authentication and runtime options.
 * Priority: CLI flags > env vars > saved config > defaults.
 * @param {Record<string, any>} cliOpts
 */
export function resolveAuthOptions(cliOpts = {}) {
  const saved = loadConfig();

  let mode = saved.mode || 'auto';
  let modeSource = fs.existsSync(CONFIG_PATH) ? 'config' : 'default';

  if (process.env.LANHU_AUTH_MODE && VALID_MODES.has(process.env.LANHU_AUTH_MODE)) {
    mode = process.env.LANHU_AUTH_MODE;
    modeSource = 'env';
  }
  if (cliOpts.mode) {
    if (!VALID_MODES.has(cliOpts.mode)) {
      throw new Error(`Invalid --mode "${cliOpts.mode}". Expected auto | chrome | cookie.`);
    }
    mode = cliOpts.mode;
    modeSource = 'cli';
  }

  const cdpUrl = cliOpts.cdpUrl || process.env.LANHU_CDP_URL || saved.cdpUrl || undefined;
  const browserDataDir =
    cliOpts.browserDataDir || process.env.LANHU_BROWSER_DATA_DIR || saved.browserDataDir || undefined;
  const cookie = cliOpts.cookie || process.env.LANHU_COOKIE || undefined;
  const concurrency =
    Number(cliOpts.concurrency) || Number(process.env.LANHU_CONCURRENCY) || saved.concurrency || 16;

  return {
    mode,
    modeSource,
    cdpUrl,
    browserDataDir,
    cookie,
    concurrency,
    configPath: CONFIG_PATH,
  };
}
