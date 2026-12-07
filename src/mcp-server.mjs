import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { probeCdp } from './cdp.mjs';
import { resolveAuthOptions } from './config.mjs';
import { extractArtboard } from './extractor.mjs';
import { listProjectArtboards, resolveAuth } from './lanhu-api.mjs';
import { parseLanhuUrl } from './url-parser.mjs';

const SERVER_INFO = {
  name: 'lanhu-design-mcp',
  version: '0.1.0',
};

const TOOLS = [
  {
    name: 'lanhu_doctor',
    description:
      'Check Chrome CDP availability, open Lanhu tabs, and LANHU_COOKIE readiness before fetching design data.',
    inputSchema: {
      type: 'object',
      properties: {
        cdpUrl: {
          type: 'string',
          description: 'Optional Chrome CDP HTTP or WebSocket URL (e.g. http://127.0.0.1:9222).',
        },
      },
    },
  },
  {
    name: 'lanhu_list_artboards',
    description:
      'List all artboards in a Lanhu project from a stage URL or projectId/teamId, returning IDs, names, dimensions, and latest version IDs.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Lanhu project stage or detail URL.',
        },
        projectId: { type: 'string', description: 'Lanhu project UUID (if url is omitted).' },
        teamId: { type: 'string', description: 'Lanhu team UUID.' },
      },
    },
  },
  {
    name: 'lanhu_extract_artboard',
    description:
      'Extract 100% normalized node tree (node_data.json), local slice assets (assets/), image_map.json, automatic fallback crops for unsliced bitmaps, and full-resolution preview.png to disk.',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: {
          type: 'string',
          description: 'Lanhu detailDetach URL (or stage URL combined with artboard selector).',
        },
        artboard: {
          type: 'string',
          description: 'Artboard ID or partial name when passing a stage URL.',
        },
        outDir: {
          type: 'string',
          description: 'Output directory path (defaults to ~/.lanhu-design-mcp/cache/<imageId>).',
        },
        withImages: {
          type: 'boolean',
          default: true,
          description: 'Download slice images into assets/.',
        },
        fallbackCrop: {
          type: 'boolean',
          default: true,
          description: 'Crop visible unsliced leaf bitmaps from preview.png.',
        },
      },
    },
  },
  {
    name: 'lanhu_get_design_context',
    description:
      'Extract a Lanhu artboard and return a compact JSON design context (artboard metadata, depth-limited node tree, asset paths, and warnings) directly in the tool response for immediate code generation.',
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: {
          type: 'string',
          description: 'Lanhu artboard detailDetach URL or stage URL with artboard selector.',
        },
        artboard: {
          type: 'string',
          description: 'Artboard ID or partial name when passing a stage URL.',
        },
        outDir: {
          type: 'string',
          description: 'Optional output directory for saved assets and preview.png.',
        },
        maxDepth: {
          type: 'number',
          default: 8,
          description: 'Maximum tree depth to include in the inline JSON response.',
        },
        includeHidden: {
          type: 'boolean',
          default: false,
          description: 'Include hidden layers (visible: false) in the inline response.',
        },
      },
    },
  },
];

function pruneTreeForContext(node, { maxDepth = 8, includeHidden = false, depth = 0 }) {
  if (!node) return null;
  if (!includeHidden && node.visible === false) return null;

  const clone = { ...node };
  delete clone.sliceUrl;
  delete clone.vectorPath;

  if (Array.isArray(node.children)) {
    if (depth >= maxDepth) {
      clone.truncatedChildrenCount = node.children.length;
      delete clone.children;
    } else {
      const pruned = [];
      for (const child of node.children) {
        const next = pruneTreeForContext(child, {
          maxDepth,
          includeHidden,
          depth: depth + 1,
        });
        if (next) pruned.push(next);
      }
      if (pruned.length > 0) clone.children = pruned;
      else delete clone.children;
    }
  }
  return clone;
}

async function resolveTargetIds({ url, projectId, teamId, artboard, auth }) {
  if (url) {
    const parsed = parseLanhuUrl(url);
    if (parsed.kind === 'artboard' && !artboard) {
      return {
        projectId: parsed.projectId,
        teamId: parsed.teamId,
        imageId: parsed.imageId,
      };
    }
    const list = await listProjectArtboards({
      projectId: parsed.projectId,
      teamId: parsed.teamId,
      auth,
    });
    if (!artboard) {
      if (list.artboards.length === 1) {
        return {
          projectId: parsed.projectId,
          teamId: parsed.teamId,
          imageId: list.artboards[0].id,
        };
      }
      throw new Error(
        `Stage URL has ${list.artboards.length} artboards. Pass "artboard" (ID or name) or call lanhu_list_artboards first.`
      );
    }
    const q = artboard.toLowerCase();
    const match = list.artboards.find((a) => a.id === artboard || a.name.toLowerCase().includes(q));
    if (!match) {
      throw new Error(`No artboard matched "${artboard}".`);
    }
    return {
      projectId: parsed.projectId,
      teamId: parsed.teamId,
      imageId: match.id,
    };
  }

  if (!projectId) {
    throw new Error('Either "url" or "projectId" is required.');
  }
  return { projectId, teamId: teamId || null, imageId: null };
}

async function handleToolCall(name, args = {}) {
  if (name === 'lanhu_doctor') {
    const authOpts = resolveAuthOptions({ cdpUrl: args.cdpUrl });
    const cdp = await probeCdp(authOpts);
    return {
      mode: authOpts.mode,
      modeSource: authOpts.modeSource,
      chromeCdp: cdp,
      envCookieConfigured: Boolean(process.env.LANHU_COOKIE),
    };
  }

  if (name === 'lanhu_list_artboards') {
    const auth = await resolveAuth({});
    let pid = args.projectId;
    let tid = args.teamId || null;
    if (args.url) {
      const parsed = parseLanhuUrl(args.url);
      pid = parsed.projectId;
      tid = parsed.teamId;
    }
    if (!pid) throw new Error('Provide "url" or "projectId".');
    return listProjectArtboards({ projectId: pid, teamId: tid, auth });
  }

  if (name === 'lanhu_extract_artboard' || name === 'lanhu_get_design_context') {
    const auth = await resolveAuth({});
    const target = await resolveTargetIds({
      url: args.url,
      artboard: args.artboard,
      auth,
    });
    const outDir =
      args.outDir ||
      path.join(os.homedir(), '.lanhu-design-mcp', 'cache', target.imageId || 'artboard');

    const extracted = await extractArtboard({
      projectId: target.projectId,
      teamId: target.teamId,
      imageId: target.imageId,
      outDir,
      auth,
      withImages: args.withImages !== false,
      fallbackCrop: args.fallbackCrop !== false,
    });

    if (name === 'lanhu_extract_artboard') {
      return {
        outDir: extracted.outDir,
        manifest: extracted.manifest,
      };
    }

    return {
      outDir: extracted.outDir,
      previewPath: extracted.manifest.files.preview
        ? path.join(extracted.outDir, extracted.manifest.files.preview)
        : null,
      manifest: extracted.manifest,
      imageMap: extracted.imageMap,
      tree: pruneTreeForContext(extracted.normalized.root, {
        maxDepth: args.maxDepth ?? 8,
        includeHidden: Boolean(args.includeHidden),
      }),
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

function sendResponse(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

/**
 * Start a zero-dependency stdio MCP server (newline-delimited JSON-RPC 2.0).
 */
export function startMcpServer() {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let req;
    try {
      req = JSON.parse(trimmed);
    } catch (err) {
      sendResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${err.message}` },
      });
      return;
    }

    const { id, method, params } = req;

    // Notifications have no id and expect no response
    if (id === undefined || id === null) {
      return;
    }

    try {
      if (method === 'initialize') {
        sendResponse({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: SERVER_INFO,
          },
        });
        return;
      }

      if (method === 'ping') {
        sendResponse({ jsonrpc: '2.0', id, result: {} });
        return;
      }

      if (method === 'tools/list') {
        sendResponse({
          jsonrpc: '2.0',
          id,
          result: { tools: TOOLS },
        });
        return;
      }

      if (method === 'tools/call') {
        const result = await handleToolCall(params?.name, params?.arguments || {});
        sendResponse({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(result, null, 2),
              },
            ],
          },
        });
        return;
      }

      sendResponse({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    } catch (err) {
      sendResponse({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: err.message }],
        },
      });
    }
  });
}
