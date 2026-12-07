---
name: lanhu-design-mcp
description: Extract 100% normalized Lanhu (蓝湖) design node trees, local slice assets, full-resolution preview images, and automatic fallback bitmap crops via Chrome CDP or cookie fallback for 1:1 pixel-perfect UI implementation.
---

# lanhu-design-mcp Skill

Use this skill when the user provides a `lanhuapp.com` URL (project stage or artboard `detailDetach` link) and wants accurate UI restoration, design tokens, or slice assets without manual cookie copying.

## Workflow

1. **Check environment readiness**
   ```bash
   node <repo>/bin/lanhu-design-mcp.mjs doctor --json
   ```
   - Prefer `chrome` / `auto` mode when Chrome CDP is available (reuses the user's logged-in Lanhu session automatically).
   - If Chrome CDP is unavailable and `LANHU_COOKIE` is not set, ask the user to enable `chrome://inspect/#remote-debugging` in Chrome (or launch Chrome with `--remote-debugging-port=9222`), or provide `LANHU_COOKIE`.

2. **List artboards (if given a project stage URL)**
   ```bash
   node <repo>/bin/lanhu-design-mcp.mjs list --url "<stage-url>" --json
   ```

3. **Extract target artboard(s) to disk**
   ```bash
   node <repo>/bin/lanhu-design-mcp.mjs extract \
     --url "<lanhu-url>" \
     --artboard "<id-or-name>" \
     --out "<out-dir>"
   ```

4. **Implement 1:1 UI using extracted artifacts**
   - Always inspect `<out-dir>/preview.png` visually as ground truth.
   - Read `<out-dir>/manifest.json`, `<out-dir>/node_data.json`, and `<out-dir>/image_map.json`.
   - Use `artboard.nativeDimensions` (derived from `artboardRect` / `preview.png`), never scaled-down API dimensions.
   - Use `node.placementBox` (automatically reconciled between `bounds` and `boundsWithFX` using downloaded PNG dimensions) when positioning slices.
   - **Composite Groups (`compositeAsset: true`)**: render the parent group's `assetRef` directly and skip rendering its `insideCompositeAncestor` children to prevent double-rendering.
   - **Fallback Crops (`assetSource: "preview_crop_fallback"`)**: use the cropped PNG in `assets/` as a visual fallback, and note in your report if any unsliced bitmap has a non-transparent background that the designer should mark as a slice.
   - Never fabricate placeholder boxes when a real asset exists in `assets/`.

5. **Visual verification**
   - Render the implemented page at `artboard.nativeDimensions` in a browser and compare visually against `<out-dir>/preview.png`.
