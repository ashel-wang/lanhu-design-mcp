import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../bin/lanhu-design-mcp.mjs');

test('MCP stdio server responds to initialize and tools/list', async () => {
  const child = spawn(process.execPath, [CLI_PATH, 'mcp'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const responses = [];
  let buffer = '';

  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (line.trim()) responses.push(JSON.parse(line));
    }
  });

  child.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`
  );
  child.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`
  );
  child.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`
  );

  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('MCP server timed out')), 4000);
    const check = setInterval(() => {
      if (responses.length >= 2) {
        clearInterval(check);
        clearTimeout(deadline);
        resolve();
      }
    }, 30);
  });

  child.stdin.end();
  await new Promise((resolve) => child.on('close', resolve));

  const initRes = responses.find((r) => r.id === 1);
  const toolsRes = responses.find((r) => r.id === 2);

  assert.equal(initRes.result.serverInfo.name, 'lanhu-design-mcp');
  const toolNames = toolsRes.result.tools.map((t) => t.name);
  assert.deepEqual(toolNames, [
    'lanhu_doctor',
    'lanhu_list_artboards',
    'lanhu_extract_artboard',
    'lanhu_get_design_context',
  ]);
});
