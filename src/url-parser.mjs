/**
 * Parse Lanhu (蓝湖) stage or artboard URLs into structured identifiers.
 * Supports hash-routed SPA URLs (`/#/item/project/stage?...`, `/#/item/project/detailDetach?...`)
 * as well as direct query parameter variants (`pid`/`project_id`, `tid`/`team_id`, `image_id`/`docId`).
 *
 * @param {string} input
 * @returns {{ kind: 'stage' | 'artboard', projectId: string, teamId: string | null, imageId: string | null, rawUrl: string }}
 */
export function parseLanhuUrl(input) {
  if (!input || typeof input !== 'string') {
    throw new Error('Lanhu URL is required.');
  }

  const trimmed = input.trim();
  let urlObj;
  try {
    urlObj = new URL(trimmed);
  } catch {
    throw new Error(`Invalid URL: "${trimmed}"`);
  }

  if (!urlObj.hostname.endsWith('lanhuapp.com')) {
    throw new Error(`Expected a lanhuapp.com URL, got "${urlObj.hostname}".`);
  }

  const params = new URLSearchParams(urlObj.search);
  const hash = urlObj.hash || '';
  const hashQueryIdx = hash.indexOf('?');
  const hashPath = hashQueryIdx >= 0 ? hash.slice(0, hashQueryIdx) : hash;

  if (hashQueryIdx >= 0) {
    const hashParams = new URLSearchParams(hash.slice(hashQueryIdx + 1));
    for (const [k, v] of hashParams.entries()) {
      if (!params.has(k) && v) {
        params.set(k, v);
      }
    }
  }

  const projectId = params.get('project_id') || params.get('pid') || '';
  const teamId = params.get('team_id') || params.get('tid') || null;
  const imageId = params.get('image_id') || params.get('docId') || params.get('img_id') || null;

  if (!projectId) {
    throw new Error(
      `Could not find projectId ("pid" or "project_id") in Lanhu URL: "${trimmed}"`
    );
  }

  const lowerPath = `${urlObj.pathname} ${hashPath}`.toLowerCase();
  const kind =
    imageId || lowerPath.includes('detaildetach') || lowerPath.includes('detail')
      ? 'artboard'
      : 'stage';

  if (kind === 'artboard' && !imageId) {
    throw new Error(
      `Artboard detail URL is missing "image_id": "${trimmed}"`
    );
  }

  return {
    kind,
    projectId,
    teamId,
    imageId,
    rawUrl: trimmed,
  };
}
