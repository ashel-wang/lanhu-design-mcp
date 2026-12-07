function roundNum(n, digits = 2) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return n;
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function clampByte(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

function toHexByte(n) {
  return clampByte(n).toString(16).padStart(2, '0');
}

/**
 * Normalize Lanhu PS / Sketch color objects into { r, g, b, a, hex, css }.
 */
export function normalizeColor(raw, opacityOverride) {
  if (!raw || typeof raw !== 'object') return null;

  let r = raw.r ?? raw.red;
  let g = raw.g ?? raw.green;
  let b = raw.b ?? raw.blue;
  if (r === undefined || g === undefined || b === undefined) return null;

  // Sketch/Figma normalized 0..1 float colors when all <= 1 and not explicit 0..255 PS floats
  if (
    raw.alpha !== undefined &&
    r <= 1 &&
    g <= 1 &&
    b <= 1 &&
    (r !== 0 || g !== 0 || b !== 0) &&
    !Number.isInteger(r)
  ) {
    r *= 255;
    g *= 255;
    b *= 255;
  }

  const aRaw = opacityOverride ?? raw.a ?? raw.alpha ?? 1;
  const a = aRaw > 1 ? roundNum(aRaw / 100, 3) : roundNum(aRaw, 3);
  const ri = clampByte(r);
  const gi = clampByte(g);
  const bi = clampByte(b);
  const hex = `#${toHexByte(ri)}${toHexByte(gi)}${toHexByte(bi)}`.toUpperCase();
  const css = a < 1 ? `rgba(${ri}, ${gi}, ${bi}, ${a})` : hex;

  return { r: ri, g: gi, b: bi, a, hex, css };
}

function extractBoundingBox(node) {
  const b = node.bounds || node._orgBounds;
  if (b && typeof b.left === 'number' && typeof b.top === 'number') {
    const right = typeof b.right === 'number' ? b.right : b.left + (node.width || 0);
    const bottom = typeof b.bottom === 'number' ? b.bottom : b.top + (node.height || 0);
    return {
      x: roundNum(b.left),
      y: roundNum(b.top),
      width: roundNum(right - b.left),
      height: roundNum(bottom - b.top),
    };
  }
  if (node.frame && typeof node.frame.x === 'number') {
    return {
      x: roundNum(node.frame.x),
      y: roundNum(node.frame.y),
      width: roundNum(node.frame.width),
      height: roundNum(node.frame.height),
    };
  }
  if (
    typeof node.left === 'number' &&
    typeof node.top === 'number' &&
    typeof node.width === 'number' &&
    typeof node.height === 'number'
  ) {
    return {
      x: roundNum(node.left),
      y: roundNum(node.top),
      width: roundNum(node.width),
      height: roundNum(node.height),
    };
  }
  if (node.artboard?.artboardRect) {
    const r = node.artboard.artboardRect;
    return {
      x: roundNum(r.left ?? 0),
      y: roundNum(r.top ?? 0),
      width: roundNum((r.right ?? 0) - (r.left ?? 0)),
      height: roundNum((r.bottom ?? 0) - (r.top ?? 0)),
    };
  }
  return null;
}

function extractBoundsWithFX(node) {
  const b = node.boundsWithFX;
  if (!b || typeof b.left !== 'number' || typeof b.top !== 'number') return null;
  return {
    x: roundNum(b.left),
    y: roundNum(b.top),
    width: roundNum(b.right - b.left),
    height: roundNum(b.bottom - b.top),
  };
}

/**
 * Pick the highest-resolution slice URL from Lanhu `images` / `ddsImages`.
 */
export function pickSliceAsset(node) {
  const candidates = [];
  const imgs = node.images && typeof node.images === 'object' ? node.images : null;
  const dds = node.ddsImages && typeof node.ddsImages === 'object' ? node.ddsImages : null;

  const preferredOrder = [
    'svgUrl',
    'png_xxxhd',
    'png_xxhd',
    'png_xhd',
    'png_hd',
    'png_lu',
    'webp_xxxhd',
    'jpg_xxxhd',
  ];

  for (const src of [imgs, dds]) {
    if (!src) continue;
    for (const key of preferredOrder) {
      if (typeof src[key] === 'string' && src[key].startsWith('http')) {
        candidates.push({ key, url: src[key] });
      }
    }
    for (const [key, val] of Object.entries(src)) {
      if (typeof val === 'string' && val.startsWith('http') && !candidates.some((c) => c.url === val)) {
        candidates.push({ key, url: val });
      }
    }
  }

  return candidates[0] || null;
}

function normalizeText(node) {
  const ti = node.textInfo;
  if (!ti && !node.text) return null;

  // Handle Sketch/Figma string textInfo or object textInfo
  if (typeof node.text === 'string' && !ti) {
    return {
      characters: node.text,
      fontSize: node.fontSize ?? null,
      fontFamily: node.fontName || null,
      color: normalizeColor(node.color),
      align: node.textAlign || null,
    };
  }

  if (!ti || typeof ti !== 'object') return null;

  const runs = Array.isArray(ti.textStyleRange)
    ? ti.textStyleRange.map((r) => {
        const ts = r.textStyle || {};
        // CRITICAL: PS _orgTransform scales raw textStyle.size; prefer impliedFontSize!
        const fontSize = roundNum(ts.impliedFontSize ?? ti.size ?? ts.size);
        return {
          from: r.from ?? 0,
          to: r.to ?? 0,
          fontFamily: ts.fontName || ti.fontName || null,
          fontPostScriptName: ts.fontPostScriptName || ti.fontPostScriptName || null,
          fontStyle: ts.fontStyleName || ti.fontStyleName || null,
          fontSize,
          color: normalizeColor(ts.color || ti.color),
          letterSpacing: ts.tracking ?? ti.tracking ?? null,
          lineHeight: ts.leading ?? ti.leading ?? null,
        };
      })
    : [];

  const primaryFontSize = roundNum(ti.size ?? runs[0]?.fontSize ?? null);

  return {
    characters: ti.text ?? '',
    fontSize: primaryFontSize,
    fontFamily: ti.fontName || runs[0]?.fontFamily || null,
    fontPostScriptName: ti.fontPostScriptName || runs[0]?.fontPostScriptName || null,
    fontStyle: ti.fontStyleName || runs[0]?.fontStyle || null,
    bold: Boolean(ti.bold),
    italic: Boolean(ti.italic),
    color: normalizeColor(ti.color) || runs[0]?.color || null,
    align: ti.justification || null,
    lineHeight: ti.leading ?? runs[0]?.lineHeight ?? null,
    letterSpacing: ti.tracking ?? runs[0]?.letterSpacing ?? null,
    runs: runs.length > 1 ? runs : undefined,
  };
}

function normalizeFills(node) {
  const fills = [];
  if (node.fill && typeof node.fill === 'object') {
    if (node.fill.color) {
      fills.push({
        type: 'SOLID',
        class: node.fill.class || 'solidColorLayer',
        color: normalizeColor(node.fill.color),
      });
    } else if (node.fill.gradient) {
      fills.push({
        type: 'GRADIENT',
        class: node.fill.class || 'gradientLayer',
        gradient: node.fill.gradient,
      });
    }
  }
  if (Array.isArray(node.fills)) {
    for (const f of node.fills) {
      if (f && f.isEnabled !== false) {
        fills.push({
          type: f.fillType || 'SOLID',
          color: normalizeColor(f.color),
          gradient: f.gradient || undefined,
        });
      }
    }
  }
  return fills.length ? fills : undefined;
}

function normalizeStrokes(node) {
  const strokes = [];
  if (node.strokeStyle && typeof node.strokeStyle === 'object' && node.strokeStyle.strokeEnabled !== false) {
    strokes.push({
      width: node.strokeStyle.strokeStyleLineWidth?.value ?? node.strokeStyle.lineWidth ?? null,
      align: node.strokeStyle.strokeStyleLineAlignment || null,
      color: normalizeColor(node.strokeStyle.strokeStyleContent?.color),
    });
  }
  if (Array.isArray(node.borders)) {
    for (const b of node.borders) {
      if (b && b.isEnabled !== false) {
        strokes.push({
          width: b.thickness ?? null,
          align: b.position ?? null,
          color: normalizeColor(b.color),
        });
      }
    }
  }
  return strokes.length ? strokes : undefined;
}

function normalizeEffects(node) {
  const effects = [];
  if (node.layerEffects && typeof node.layerEffects === 'object') {
    const fx = node.layerEffects;
    for (const [kind, val] of Object.entries(fx)) {
      if (!val || typeof val !== 'object' || val.enabled === false) continue;
      effects.push({
        type: kind,
        color: normalizeColor(val.color, val.opacity?.value),
        blur: val.blur ?? val.size ?? null,
        distance: val.distance ?? null,
        angle: val.localLightingAngle?.value ?? null,
        spread: val.chokeMatte ?? null,
        raw: val,
      });
    }
  }
  if (Array.isArray(node.shadows)) {
    for (const s of node.shadows) {
      if (s && s.isEnabled !== false) {
        effects.push({
          type: 'dropShadow',
          color: normalizeColor(s.color),
          offsetX: s.offsetX ?? 0,
          offsetY: s.offsetY ?? 0,
          blur: s.blurRadius ?? 0,
          spread: s.spread ?? 0,
        });
      }
    }
  }
  return effects.length ? effects : undefined;
}

function mapNodeType(rawNode, isRoot) {
  if (isRoot || rawNode.type === 'artboardSection' || rawNode.isPage) return 'FRAME';
  const t = String(rawNode.type || '').toLowerCase();
  if (t === 'layersection' || t === 'group') return 'GROUP';
  if (t === 'textlayer' || t === 'text' || rawNode.textInfo || rawNode.text === true) return 'TEXT';
  if (t === 'shapelayer' || t === 'shape' || t === 'vector' || rawNode.path?.pathComponents) {
    return 'VECTOR';
  }
  if (t === 'rectangle' || t === 'oval') return t.toUpperCase();
  if (t === 'layer' || t === 'bitmap' || t === 'image' || rawNode.smartObject) return 'IMAGE';
  return rawNode.type ? String(rawNode.type).toUpperCase() : 'UNKNOWN';
}

function normalizeNodeTree(rawNode, { isRoot = false, insideCompositeAncestor = null, seenIds }) {
  if (!rawNode || typeof rawNode !== 'object') return null;

  const rawId = rawNode.id !== undefined ? String(rawNode.id) : null;
  if (rawId && seenIds) {
    if (seenIds.has(rawId)) return null;
    seenIds.add(rawId);
  }

  const nodeType = mapNodeType(rawNode, isRoot);
  const visible = rawNode.visible !== false && rawNode.isVisible !== false;
  const absoluteBoundingBox = extractBoundingBox(rawNode);
  const boundsWithFX = extractBoundsWithFX(rawNode);
  const sliceAsset = pickSliceAsset(rawNode);

  const rawChildren = Array.isArray(rawNode.layers)
    ? rawNode.layers
    : Array.isArray(rawNode.subLayers)
      ? rawNode.subLayers
      : [];

  const isCompositeGroup =
    (nodeType === 'GROUP' || rawNode.type === 'layerSection') &&
    Boolean(sliceAsset) &&
    (Boolean(rawNode.isSlice) || Boolean(rawNode.isAsset) || rawChildren.length === 0);

  const nextCompositeAncestor = isCompositeGroup ? rawId : insideCompositeAncestor;

  const children = [];
  for (const child of rawChildren) {
    const normalizedChild = normalizeNodeTree(child, {
      isRoot: false,
      insideCompositeAncestor: nextCompositeAncestor,
      seenIds,
    });
    if (normalizedChild) children.push(normalizedChild);
  }

  const isLeafBitmap =
    nodeType === 'IMAGE' && children.length === 0 && !sliceAsset && !insideCompositeAncestor;

  const out = {
    id: rawId,
    name: rawNode.name || '',
    type: nodeType,
    rawType: rawNode.type || (isRoot ? 'artboardSection' : null),
    visible,
    absoluteBoundingBox,
    ...(boundsWithFX ? { boundsWithFX } : {}),
    ...(rawNode.opacity !== undefined ? { opacity: roundNum(rawNode.opacity, 3) } : {}),
    ...(rawNode.blendOptions?.mode && rawNode.blendOptions.mode !== 'passThrough'
      ? { blendMode: rawNode.blendOptions.mode }
      : {}),
    ...(rawNode.clipped ? { clipped: true } : {}),
    ...(rawNode.isClippingMask ? { isClippingMask: true } : {}),
    ...(rawNode.radius !== undefined ? { cornerRadius: rawNode.radius } : {}),
    ...(rawNode.isAsset !== undefined ? { isAsset: Boolean(rawNode.isAsset) } : {}),
    ...(rawNode.isSlice !== undefined ? { isSlice: Boolean(rawNode.isSlice) } : {}),
  };

  if (nodeType === 'TEXT') {
    const text = normalizeText(rawNode);
    if (text) out.text = text;
  }

  const fills = normalizeFills(rawNode);
  if (fills) out.fills = fills;

  const strokes = normalizeStrokes(rawNode);
  if (strokes) out.strokes = strokes;

  const effects = normalizeEffects(rawNode);
  if (effects) out.effects = effects;

  if (rawNode.path?.pathComponents) {
    out.vectorPath = rawNode.path.pathComponents;
  }

  if (sliceAsset) {
    out.sliceUrl = sliceAsset.url;
    out.sliceKind = sliceAsset.key;
    out.assetSource = 'lanhu_slice';
  }

  if (isCompositeGroup) {
    out.compositeAsset = true;
  }
  if (insideCompositeAncestor) {
    out.insideCompositeAncestor = insideCompositeAncestor;
  }
  if (isLeafBitmap && visible) {
    out.needsFallbackCrop = true;
  }

  if (children.length > 0) {
    out.children = children;
  }

  return out;
}

/**
 * Normalize raw Lanhu JSON (`ps`, `sketch`, `figma`, `xd`) into a unified Figma-like IR.
 *
 * Key rules handled automatically:
 * 1. PS sources (`type === 'ps'` or `board`) use `rawJson.board` as canonical tree to avoid
 *    `rawJson.info` duplication.
 * 2. Canonical coordinates prefer `board.artboard.artboardRect` or `previewDimensions` over
 *    the often downscaled `api/project/image` width/height.
 * 3. PS text uses `impliedFontSize` / `textInfo.size` instead of scaled `_orgTransform` size.
 * 4. Marks composite sliced groups (`compositeAsset: true`) and unsliced visible leaf bitmaps
 *    (`needsFallbackCrop: true`).
 */
export function normalizeLanhuJson(rawJson, { previewDimensions = null, apiMeta = {} } = {}) {
  if (!rawJson || typeof rawJson !== 'object') {
    throw new Error('Invalid raw Lanhu JSON object.');
  }

  const hasPsBoard = Boolean(rawJson.board && Array.isArray(rawJson.board.layers));
  const sourceFormat = rawJson.type || (hasPsBoard ? 'ps' : 'sketch');

  const seenIds = new Set();
  let rootNode;

  if (hasPsBoard) {
    rootNode = normalizeNodeTree(rawJson.board, {
      isRoot: true,
      seenIds,
    });
  } else {
    const infoArr = Array.isArray(rawJson.info) ? rawJson.info : [];
    const rootCandidate = infoArr.find((item) => item.isPage) || {
      id: rawJson.rawId || 'artboard-root',
      name: apiMeta.name || rawJson.psdName || 'Artboard',
      type: 'artboardSection',
      visible: true,
      width: previewDimensions?.width ?? apiMeta.width ?? 0,
      height: previewDimensions?.height ?? apiMeta.height ?? 0,
      left: 0,
      top: 0,
      layers: infoArr,
    };
    rootNode = normalizeNodeTree(rootCandidate, {
      isRoot: true,
      seenIds,
    });
  }

  const nativeBounds = rootNode.absoluteBoundingBox || {
    x: 0,
    y: 0,
    width: previewDimensions?.width || apiMeta.width || 0,
    height: previewDimensions?.height || apiMeta.height || 0,
  };

  if (previewDimensions && (!nativeBounds.width || !nativeBounds.height)) {
    nativeBounds.width = previewDimensions.width;
    nativeBounds.height = previewDimensions.height;
  }

  const apiWidth = apiMeta.width ?? null;
  const apiHeight = apiMeta.height ?? null;
  const scaleFromApi =
    apiWidth && nativeBounds.width ? roundNum(nativeBounds.width / apiWidth, 3) : 1;

  return {
    schemaVersion: '1.0.0',
    sourceFormat,
    treeSource: hasPsBoard ? 'board' : 'info',
    artboard: {
      id: apiMeta.id || rootNode.id || null,
      name: apiMeta.name || rootNode.name || '',
      versionId: apiMeta.versionId || null,
      nativeDimensions: {
        width: nativeBounds.width,
        height: nativeBounds.height,
      },
      apiDimensions:
        apiWidth !== null && apiHeight !== null ? { width: apiWidth, height: apiHeight } : null,
      scaleFromApi,
      previewDimensions: previewDimensions
        ? { width: previewDimensions.width, height: previewDimensions.height }
        : null,
      device: rawJson.device || null,
      sliceScale: rawJson.sliceScale ?? 1,
    },
    root: rootNode,
  };
}
