# Output Schema (`node_data.json`, `image_map.json`, `manifest.json`)

Every `lanhu-design-mcp extract` run writes a self-contained directory:

```text
<out>/
├── node_data.json
├── image_map.json
├── manifest.json
├── preview.png
├── raw_lanhu.json
└── assets/
```

## `node_data.json`

Top-level fields:
- `schemaVersion`: `"1.0.0"`
- `sourceFormat`: `"ps" | "sketch" | "figma" | "xd" | ...`
- `treeSource`: `"board"` (canonical deduplicated PS tree) or `"info"`
- `artboard`:
  - `id`, `name`, `versionId`
  - `nativeDimensions`: `{ width, height }` in actual design/preview pixels
  - `apiDimensions`: `{ width, height }` returned by Lanhu list/detail API (may be 4x smaller than native!)
  - `scaleFromApi`: ratio between `nativeDimensions.width` and `apiDimensions.width`
  - `previewDimensions`: `{ width, height }` measured from `preview.png`
- `root`: normalized node tree (`FRAME`, `GROUP`, `TEXT`, `VECTOR`, `IMAGE`)

Key node fields:
- `id`, `name`, `type`, `rawType`, `visible`
- `absoluteBoundingBox`: `{ x, y, width, height }`
- `boundsWithFX`: `{ x, y, width, height }` (if present on nodes with drop shadows / outer effects)
- `placementBox`: reconciled `{ x, y, width, height }` matching the downloaded slice's natural pixel size (`placementSource`: `"bounds"` or `"boundsWithFX"`)
- `text`: `{ characters, fontSize, fontFamily, fontPostScriptName, fontStyle, color, align, lineHeight, letterSpacing, runs }` (uses `impliedFontSize` / `textInfo.size` to avoid PS `_orgTransform` scaling distortion)
- `fills`, `strokes`, `effects`, `vectorPath`, `cornerRadius`, `blendMode`, `clipped`, `isClippingMask`
- `assetRef`: relative path inside `<out>/` (e.g. `assets/3f9a1c...png`)
- `assetSource`: `"lanhu_slice"` or `"preview_crop_fallback"`
- `compositeAsset`: `true` when a group (`layerSection`) already has an exported composite slice image
- `insideCompositeAncestor`: parent group ID when an ancestor has `compositeAsset: true`
- `needsFallbackCrop`: `true` for visible leaf bitmap layers that had no slice URL in Lanhu

## `image_map.json`

Dictionary keyed by URL SHA-256 prefix (16 chars) or `crop_<nodeId>`:
- `source`: `"lanhu_slice"` or `"preview_crop_fallback"`
- `file`: relative path under `<out>/`
- `format`, `bytes`, `naturalWidth`, `naturalHeight`

## `manifest.json`

Summary metrics (`durationMs`, `counts`, `warnings.scaleMismatchDetected`, `warnings.fallbackCrops`, `warnings.failedDownloads`, `warnings.unresolvedBitmaps`) for quick inspection by CLI users and AI Agents.
