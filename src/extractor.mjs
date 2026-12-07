import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  downloadBuffer,
  getArtboardDetail,
  listProjectArtboards,
  resolveAuth,
} from './lanhu-api.mjs';
import { normalizeLanhuJson } from './normalizer.mjs';
import { cropPngRegion, decodePngToRgba, readImageDimensions } from './png-utils.mjs';
import { parseLanhuUrl } from './url-parser.mjs';

function walkNodes(node, visitor) {
  if (!node) return;
  visitor(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      walkNodes(child, visitor);
    }
  }
}

function hashUrl(url) {
  return crypto.createHash('sha256').update(url).digest('hex').slice(0, 16);
}

function inferExtension(url, contentType, dims) {
  if (dims?.format === 'svg' || contentType.includes('svg')) return 'svg';
  if (dims?.format === 'png' || contentType.includes('png')) return 'png';
  if (dims?.format === 'jpeg' || contentType.includes('jpeg')) return 'jpg';
  if (dims?.format === 'webp' || contentType.includes('webp')) return 'webp';
  if (url.toLowerCase().includes('.svg')) return 'svg';
  return 'png';
}

function sanitizeFileSegment(name) {
  return String(name || 'artboard')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .trim()
    .slice(0, 80);
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;

  async function runWorker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

function boxesMatchWithin(a, b, tolerance = 2) {
  if (!a || !b) return false;
  return (
    Math.abs(a.width - b.width) <= tolerance && Math.abs(a.height - b.height) <= tolerance
  );
}

function reconcilePlacementBox(node, naturalDims) {
  const base = node.absoluteBoundingBox;
  const fx = node.boundsWithFX;
  if (!naturalDims || !naturalDims.width || !naturalDims.height) {
    node.placementBox = base;
    node.placementSource = 'bounds';
    return;
  }

  if (fx && boxesMatchWithin(fx, naturalDims, 2) && !boxesMatchWithin(base, naturalDims, 2)) {
    node.placementBox = fx;
    node.placementSource = 'boundsWithFX';
  } else {
    node.placementBox = base;
    node.placementSource = 'bounds';
  }
}

/**
 * Extract a single Lanhu artboard into a self-contained directory matching figma-use-eval's contract:
 * - node_data.json
 * - image_map.json
 * - manifest.json
 * - preview.png
 * - raw_lanhu.json
 * - assets/*
 */
export async function extractArtboard({
  projectId,
  teamId,
  imageId,
  outDir,
  auth,
  withImages = true,
  fallbackCrop = true,
  concurrency = 16,
  saveRaw = true,
}) {
  const startedAt = Date.now();
  fs.mkdirSync(outDir, { recursive: true });
  const assetsDir = path.join(outDir, 'assets');
  if (withImages || fallbackCrop) {
    fs.mkdirSync(assetsDir, { recursive: true });
  }

  const detail = await getArtboardDetail({ projectId, teamId, imageId, auth });
  const latestVersion = detail.versions[0];
  if (!latestVersion?.json_url) {
    throw new Error(`Artboard "${detail.name || imageId}" has no json_url.`);
  }

  // Download raw JSON & full-resolution preview image in parallel
  const [jsonDownload, previewDownload] = await Promise.all([
    downloadBuffer(latestVersion.json_url),
    latestVersion.url ? downloadBuffer(latestVersion.url) : Promise.resolve(null),
  ]);

  const rawJson = JSON.parse(jsonDownload.buffer.toString('utf8'));
  if (saveRaw) {
    fs.writeFileSync(path.join(outDir, 'raw_lanhu.json'), jsonDownload.buffer);
  }

  let previewDims = null;
  let decodedPreview = null;
  if (previewDownload) {
    previewDims = readImageDimensions(previewDownload.buffer);
    const previewExt = inferExtension(
      latestVersion.url,
      previewDownload.contentType,
      previewDims
    );
    const previewName = previewExt === 'png' ? 'preview.png' : `preview.${previewExt}`;
    fs.writeFileSync(path.join(outDir, previewName), previewDownload.buffer);
    if (fallbackCrop && previewExt === 'png') {
      decodedPreview = decodePngToRgba(previewDownload.buffer);
    }
  }

  const normalized = normalizeLanhuJson(rawJson, {
    previewDimensions: previewDims,
    apiMeta: {
      id: detail.id,
      name: detail.name,
      width: detail.width,
      height: detail.height,
      versionId: latestVersion.id,
    },
  });

  // Collect all slice URLs & node stats
  const uniqueUrls = new Map();
  const stats = {
    totalNodes: 0,
    visibleNodes: 0,
    hiddenNodes: 0,
    textNodes: 0,
    vectorNodes: 0,
    imageNodes: 0,
    slicedNodes: 0,
    compositeGroups: 0,
    fallbackCropCandidates: 0,
  };

  const cropCandidates = [];

  walkNodes(normalized.root, (node) => {
    stats.totalNodes++;
    if (node.visible) stats.visibleNodes++;
    else stats.hiddenNodes++;

    if (node.type === 'TEXT') stats.textNodes++;
    if (node.type === 'VECTOR') stats.vectorNodes++;
    if (node.type === 'IMAGE') stats.imageNodes++;
    if (node.compositeAsset) stats.compositeGroups++;

    if (node.sliceUrl) {
      stats.slicedNodes++;
      if (!uniqueUrls.has(node.sliceUrl)) {
        uniqueUrls.set(node.sliceUrl, hashUrl(node.sliceUrl));
      }
    }
    if (node.needsFallbackCrop) {
      stats.fallbackCropCandidates++;
      cropCandidates.push(node);
    }
  });

  const imageMap = {};
  const failedDownloads = [];

  if (withImages && uniqueUrls.size > 0) {
    const entries = Array.from(uniqueUrls.entries());
    await runPool(entries, concurrency, async ([url, hash]) => {
      try {
        const dl = await downloadBuffer(url);
        const dims = readImageDimensions(dl.buffer);
        const ext = inferExtension(url, dl.contentType, dims);
        const fileName = `${hash}.${ext}`;
        const relPath = `assets/${fileName}`;
        fs.writeFileSync(path.join(assetsDir, fileName), dl.buffer);
        imageMap[hash] = {
          hash,
          source: 'lanhu_slice',
          url,
          file: relPath,
          bytes: dl.buffer.length,
          format: dims?.format || ext,
          naturalWidth: dims?.width ?? null,
          naturalHeight: dims?.height ?? null,
        };
      } catch (err) {
        failedDownloads.push({ url, hash, error: err.message });
      }
    });
  }

  // Link downloaded slices onto nodes & reconcile placementBox
  walkNodes(normalized.root, (node) => {
    if (!node.sliceUrl) return;
    const hash = uniqueUrls.get(node.sliceUrl);
    const meta = imageMap[hash];
    if (meta) {
      node.assetRef = meta.file;
      node.assetHash = hash;
      node.assetDimensions = {
        width: meta.naturalWidth,
        height: meta.naturalHeight,
      };
      reconcilePlacementBox(node, {
        width: meta.naturalWidth,
        height: meta.naturalHeight,
      });
    }
  });

  // Fallback crop for visible unsliced leaf bitmaps
  const fallbackCrops = [];
  const unresolvedBitmaps = [];

  for (const node of cropCandidates) {
    const box = node.absoluteBoundingBox;
    if (fallbackCrop && decodedPreview && box && box.width > 0 && box.height > 0) {
      const pngBuf = cropPngRegion(decodedPreview, box);
      if (pngBuf) {
        const cropKey = `crop_${node.id || fallbackCrops.length}`;
        const fileName = `${cropKey}.png`;
        const relPath = `assets/${fileName}`;
        fs.writeFileSync(path.join(assetsDir, fileName), pngBuf);
        const dims = readImageDimensions(pngBuf);
        imageMap[cropKey] = {
          hash: cropKey,
          source: 'preview_crop_fallback',
          nodeId: node.id,
          nodeName: node.name,
          file: relPath,
          bytes: pngBuf.length,
          format: 'png',
          naturalWidth: dims?.width ?? box.width,
          naturalHeight: dims?.height ?? box.height,
        };
        node.assetRef = relPath;
        node.assetSource = 'preview_crop_fallback';
        node.placementBox = box;
        node.placementSource = 'bounds';
        fallbackCrops.push({
          id: node.id,
          name: node.name,
          file: relPath,
          box,
        });
        continue;
      }
    }
    unresolvedBitmaps.push({
      id: node.id,
      name: node.name,
      box,
    });
  }

  const manifest = {
    schemaVersion: '1.0.0',
    artboard: normalized.artboard,
    sourceFormat: normalized.sourceFormat,
    treeSource: normalized.treeSource,
    durationMs: Date.now() - startedAt,
    counts: {
      ...stats,
      uniqueSliceDownloads: Object.values(imageMap).filter((x) => x.source === 'lanhu_slice').length,
      fallbackCropsGenerated: fallbackCrops.length,
      failedDownloads: failedDownloads.length,
      unresolvedBitmaps: unresolvedBitmaps.length,
    },
    warnings: {
      scaleMismatchDetected: normalized.artboard.scaleFromApi !== 1,
      fallbackCrops,
      failedDownloads,
      unresolvedBitmaps,
    },
    files: {
      nodeData: 'node_data.json',
      imageMap: 'image_map.json',
      preview: previewDownload ? 'preview.png' : null,
      rawJson: saveRaw ? 'raw_lanhu.json' : null,
    },
  };

  fs.writeFileSync(path.join(outDir, 'node_data.json'), JSON.stringify(normalized, null, 2));
  fs.writeFileSync(path.join(outDir, 'image_map.json'), JSON.stringify(imageMap, null, 2));
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  return { outDir, manifest, normalized, imageMap };
}

/**
 * Extract one or more artboards from either a stage URL or a detailDetach URL.
 */
export async function extractFromUrl({
  url,
  outDir,
  artboardSelector = null,
  all = false,
  withImages = true,
  fallbackCrop = true,
  concurrency = 16,
  saveRaw = true,
  cliOpts = {},
}) {
  const parsed = parseLanhuUrl(url);
  const auth = await resolveAuth(cliOpts);

  if (parsed.kind === 'artboard' && !all && !artboardSelector) {
    const res = await extractArtboard({
      projectId: parsed.projectId,
      teamId: parsed.teamId,
      imageId: parsed.imageId,
      outDir,
      auth,
      withImages,
      fallbackCrop,
      concurrency,
      saveRaw,
    });
    return { mode: 'single', results: [res] };
  }

  const projectList = await listProjectArtboards({
    projectId: parsed.projectId,
    teamId: parsed.teamId,
    auth,
  });

  if (projectList.artboards.length === 0) {
    throw new Error(`No artboards found in project ${parsed.projectId}.`);
  }

  let selected = projectList.artboards;
  if (artboardSelector) {
    const q = artboardSelector.toLowerCase();
    selected = projectList.artboards.filter(
      (a) => a.id === artboardSelector || a.name.toLowerCase().includes(q)
    );
    if (selected.length === 0) {
      throw new Error(`No artboard matched selector "${artboardSelector}".`);
    }
  } else if (!all) {
    throw new Error(
      `Stage URL contains ${projectList.artboards.length} artboards. Pass --artboard <id-or-name> or --all.`
    );
  }

  const results = [];
  for (const board of selected) {
    const subDir =
      selected.length === 1 && !all
        ? outDir
        : path.join(outDir, `${sanitizeFileSegment(board.name)}_${board.id.slice(0, 8)}`);
    const res = await extractArtboard({
      projectId: parsed.projectId,
      teamId: parsed.teamId,
      imageId: board.id,
      outDir: subDir,
      auth,
      withImages,
      fallbackCrop,
      concurrency,
      saveRaw,
    });
    results.push(res);
  }

  return { mode: 'batch', project: projectList.project, results };
}
