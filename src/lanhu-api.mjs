import { fetchJsonViaCdpTab, getLanhuCookiesFromCdp } from './cdp.mjs';
import { resolveAuthOptions } from './config.mjs';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

export const LANHU_REFERER_HEADERS = {
  Referer: 'https://lanhuapp.com/',
  Origin: 'https://lanhuapp.com',
  'User-Agent': DEFAULT_USER_AGENT,
};

/**
 * Resolve authentication state according to mode priority:
 * - cookie: requires --cookie or LANHU_COOKIE
 * - chrome: extracts cookies via Chrome CDP
 * - auto: prefers Chrome CDP when reachable, otherwise falls back to LANHU_COOKIE
 */
export async function resolveAuth(cliOpts = {}) {
  const opts = resolveAuthOptions(cliOpts);

  if (opts.mode === 'cookie') {
    if (!opts.cookie) {
      throw new Error(
        'Auth mode is "cookie", but no cookie was provided via --cookie or LANHU_COOKIE.'
      );
    }
    return {
      mode: 'cookie',
      cookieHeader: opts.cookie,
      cdpOpts: opts,
      source: cliOpts.cookie ? 'cli:--cookie' : 'env:LANHU_COOKIE',
    };
  }

  if (opts.mode === 'chrome') {
    const cdpAuth = await getLanhuCookiesFromCdp(opts);
    return {
      mode: 'chrome',
      cookieHeader: cdpAuth.cookieHeader,
      cookieCount: cdpAuth.cookieCount,
      cdpOpts: opts,
      source: cdpAuth.source,
    };
  }

  // auto mode: try Chrome CDP first, fall back to cookie if provided
  try {
    const cdpAuth = await getLanhuCookiesFromCdp(opts);
    return {
      mode: 'chrome',
      cookieHeader: cdpAuth.cookieHeader,
      cookieCount: cdpAuth.cookieCount,
      cdpOpts: opts,
      source: cdpAuth.source,
    };
  } catch (cdpErr) {
    if (opts.cookie) {
      return {
        mode: 'cookie',
        cookieHeader: opts.cookie,
        cdpOpts: opts,
        source: cliOpts.cookie ? 'cli:--cookie' : 'env:LANHU_COOKIE',
        cdpFallbackReason: cdpErr.message,
      };
    }
    throw new Error(
      `Failed to authenticate via Chrome CDP (${cdpErr.message}), and no LANHU_COOKIE fallback is set.`
    );
  }
}

async function fetchLanhuApiJson(url, auth) {
  const headers = {
    ...LANHU_REFERER_HEADERS,
    Accept: 'application/json, text/plain, */*',
    Cookie: auth.cookieHeader,
  };

  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(15000),
  });

  if (res.status === 401 || res.status === 403) {
    if (auth.mode === 'chrome') {
      const body = await fetchJsonViaCdpTab(url, auth.cdpOpts);
      if (body && body.code === '00000') return body;
    }
    throw new Error(`Lanhu API returned HTTP ${res.status}. Session may have expired.`);
  }

  if (!res.ok) {
    throw new Error(`Lanhu API HTTP ${res.status} for ${url}`);
  }

  const json = await res.json();
  if (json.code && json.code !== '00000') {
    throw new Error(`Lanhu API error ${json.code}: ${json.msg || 'unknown error'}`);
  }
  return json;
}

/**
 * List all artboards in a Lanhu project.
 * Note: Lanhu returns artboards under `data.images`.
 */
export async function listProjectArtboards({ projectId, teamId, auth }) {
  const qs = new URLSearchParams({
    project_id: projectId,
    dds_status: '1',
    position: '1',
    show_cb_src: '1',
    comment: '1',
  });
  if (teamId) qs.set('team_id', teamId);

  const url = `https://lanhuapp.com/api/project/images?${qs.toString()}`;
  const payload = await fetchLanhuApiJson(url, auth);
  const projectData = payload.data || payload.result || {};
  const images = Array.isArray(projectData.images) ? projectData.images : [];

  return {
    project: {
      id: projectData.id || projectId,
      name: projectData.name || '',
    },
    artboards: images.map((img) => ({
      id: img.id,
      name: img.name || '',
      apiWidth: img.width ?? null,
      apiHeight: img.height ?? null,
      type: img.type || 'image',
      latestVersion: img.latest_version || null,
      updateTime: img.update_time || null,
      url: img.url || null,
      hasDds: Boolean(img.has_dds),
      ddsJumpStatus: img.dds_jump_status ?? null,
    })),
  };
}

/**
 * Fetch detailed version metadata (`versions[0].json_url`, `versions[0].url`) for a single artboard.
 * Note: Lanhu returns single artboard payload under `result`.
 */
export async function getArtboardDetail({ projectId, teamId, imageId, auth }) {
  const qs = new URLSearchParams({
    dds_status: '1',
    image_id: imageId,
    project_id: projectId,
  });
  if (teamId) qs.set('team_id', teamId);

  const url = `https://lanhuapp.com/api/project/image?${qs.toString()}`;
  const payload = await fetchLanhuApiJson(url, auth);
  const result = payload.result || payload.data;
  if (!result || !Array.isArray(result.versions) || result.versions.length === 0) {
    throw new Error(`Artboard "${imageId}" has no versions in Lanhu response.`);
  }
  return result;
}

/**
 * Download binary or JSON buffer from Lanhu OSS CDN.
 * Always attaches `Referer: https://lanhuapp.com/` because `alipic.lanhuapp.com`
 * preview images return HTTP 403 without Referer.
 */
export async function downloadBuffer(url, { retries = 3, timeoutMs = 30000 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          Referer: 'https://lanhuapp.com/',
          'User-Agent': DEFAULT_USER_AGENT,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} downloading ${url}`);
      }
      const arrBuf = await res.arrayBuffer();
      return {
        buffer: Buffer.from(arrBuf),
        contentType: res.headers.get('content-type') || '',
      };
    } catch (err) {
      lastErr = err;
      if (attempt + 1 < retries) {
        await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
      }
    }
  }
  throw lastErr;
}
