import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLanhuUrl } from '../src/url-parser.mjs';

test('parses stage hash URL', () => {
  const res = parseLanhuUrl(
    'https://lanhuapp.com/web/#/item/project/stage?pid=11111111-1111-1111-1111-111111111111&tid=22222222-2222-2222-2222-222222222222&see=all'
  );
  assert.equal(res.kind, 'stage');
  assert.equal(res.projectId, '11111111-1111-1111-1111-111111111111');
  assert.equal(res.teamId, '22222222-2222-2222-2222-222222222222');
  assert.equal(res.imageId, null);
});

test('parses detailDetach URL with project_id and image_id', () => {
  const res = parseLanhuUrl(
    'https://lanhuapp.com/web/#/item/project/detailDetach?project_id=11111111-1111-1111-1111-111111111111&image_id=33333333-3333-3333-3333-333333333333&tid=22222222-2222-2222-2222-222222222222&fromEditor=true'
  );
  assert.equal(res.kind, 'artboard');
  assert.equal(res.projectId, '11111111-1111-1111-1111-111111111111');
  assert.equal(res.teamId, '22222222-2222-2222-2222-222222222222');
  assert.equal(res.imageId, '33333333-3333-3333-3333-333333333333');
});

test('rejects non-lanhu URLs and missing projectId', () => {
  assert.throws(() => parseLanhuUrl('https://example.com/foo'), /lanhuapp\.com/);
  assert.throws(() => parseLanhuUrl('https://lanhuapp.com/web/#/item/project/stage'), /projectId/);
});
