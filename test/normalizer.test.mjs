import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeLanhuJson } from '../src/normalizer.mjs';

test('normalizes PS board tree, fixes 4x scale, impliedFontSize, composite groups, and fallback crops', () => {
  const syntheticPs = {
    type: 'ps',
    device: 'Web @2x',
    sliceScale: 1,
    board: {
      id: 100,
      type: 'artboardSection',
      name: 'Landing Hero',
      visible: true,
      artboard: {
        artboardRect: { top: 0, left: 0, bottom: 1080, right: 1920 },
      },
      layers: [
        {
          id: 101,
          type: 'textLayer',
          name: 'Headline',
          visible: true,
          bounds: { top: 100, left: 200, bottom: 124, right: 320 },
          text: true,
          textInfo: {
            text: '100% Ready',
            size: 24,
            fontName: 'Source Han Sans SC',
            fontPostScriptName: 'SourceHanSansSC-Medium',
            color: { r: 255, g: 128, b: 0 },
            textStyleRange: [
              {
                from: 0,
                to: 10,
                textStyle: {
                  size: 48.5,
                  impliedFontSize: 24,
                  fontName: 'Source Han Sans SC',
                },
              },
              {
                from: 4,
                to: 10,
                textStyle: {
                  size: 48.5,
                  impliedFontSize: 24,
                  color: { red: 10, green: 20, blue: 30 },
                },
              },
            ],
          },
        },
        {
          id: 102,
          type: 'layerSection',
          name: 'Composite Card',
          visible: true,
          isSlice: true,
          isAsset: true,
          bounds: { top: 200, left: 200, bottom: 400, right: 500 },
          images: { png_xxxhd: 'https://lanhu-oss-proxy.lanhuapp.com/max_composite1' },
          layers: [
            {
              id: 103,
              type: 'layer',
              name: 'Inner Icon',
              visible: true,
              bounds: { top: 220, left: 220, bottom: 260, right: 260 },
              smartObject: { ID: 'so-1' },
            },
          ],
        },
        {
          id: 104,
          type: 'layer',
          name: 'Unsliced Product',
          visible: true,
          isAsset: false,
          bounds: { top: 500, left: 600, bottom: 700, right: 800 },
          smartObject: { ID: 'so-2' },
        },
        {
          id: 105,
          type: 'shapeLayer',
          name: 'Hidden Badge',
          visible: false,
          bounds: { top: 10, left: 10, bottom: 40, right: 40 },
          fill: { color: { red: 16, green: 32, blue: 48 }, class: 'solidColorLayer' },
          layerEffects: {
            dropShadow: { enabled: true, color: { red: 0, green: 0, blue: 0 }, opacity: { value: 50 }, blur: 10, distance: 4 },
          },
          path: { pathComponents: [{ shapeOperation: 'add' }] },
        },
      ],
    },
    // Duplicated info array must be ignored when board exists
    info: [{ id: 100, layers: [{ id: 101 }, { id: 102 }, { id: 104 }, { id: 105 }] }, { id: 102 }],
  };

  const out = normalizeLanhuJson(syntheticPs, {
    previewDimensions: { width: 1920, height: 1080 },
    apiMeta: { id: 'art-1', name: 'Landing Hero', width: 480, height: 270, versionId: 'v1' },
  });

  assert.equal(out.treeSource, 'board');
  assert.deepEqual(out.artboard.nativeDimensions, { width: 1920, height: 1080 });
  assert.equal(out.artboard.scaleFromApi, 4);

  const [headline, composite, unsliced, hiddenBadge] = out.root.children;
  assert.equal(headline.type, 'TEXT');
  assert.equal(headline.text.fontSize, 24);
  assert.equal(headline.text.runs[0].fontSize, 24);
  assert.equal(headline.text.color.hex, '#FF8000');

  assert.equal(composite.compositeAsset, true);
  assert.equal(composite.children[0].insideCompositeAncestor, '102');
  assert.equal(composite.children[0].needsFallbackCrop, undefined);

  assert.equal(unsliced.type, 'IMAGE');
  assert.equal(unsliced.needsFallbackCrop, true);

  assert.equal(hiddenBadge.visible, false);
  assert.equal(hiddenBadge.type, 'VECTOR');
  assert.equal(hiddenBadge.fills[0].color.hex, '#102030');
  assert.equal(hiddenBadge.effects[0].type, 'dropShadow');
});

test('normalizes Sketch/Figma info tree with subLayers and svgUrl', () => {
  const syntheticSketch = {
    type: 'sketch',
    info: [
      {
        id: 'root-1',
        isPage: true,
        name: 'Mobile Screen',
        width: 375,
        height: 812,
        left: 0,
        top: 0,
        layers: [
          {
            id: 'vec-1',
            type: 'shape',
            name: 'Logo',
            visible: true,
            frame: { x: 20, y: 30, width: 40, height: 40 },
            images: { svgUrl: 'https://alipic.lanhuapp.com/logo.svg' },
          },
        ],
      },
    ],
  };

  const out = normalizeLanhuJson(syntheticSketch);
  assert.equal(out.treeSource, 'info');
  assert.equal(out.root.children[0].sliceKind, 'svgUrl');
  assert.deepEqual(out.root.children[0].absoluteBoundingBox, {
    x: 20,
    y: 30,
    width: 40,
    height: 40,
  });
});
