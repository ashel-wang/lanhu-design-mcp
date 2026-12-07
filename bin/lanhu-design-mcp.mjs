#!/usr/bin/env node
import path from 'node:path';
import { probeCdp } from '../src/cdp.mjs';
import { loadConfig, resetConfig, resolveAuthOptions, saveConfig } from '../src/config.mjs';
import { extractFromUrl } from '../src/extractor.mjs';
import { listProjectArtboards, resolveAuth } from '../src/lanhu-api.mjs';
import { startMcpServer } from '../src/mcp-server.mjs';
import { parseLanhuUrl } from '../src/url-parser.mjs';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('-')) {
      positionals.push(arg);
      continue;
    }

    if (arg === '-h' || arg === '--help') {
      flags.help = true;
      continue;
    }
    if (arg === '--json') {
      flags.json = true;
      continue;
    }
    if (arg === '--all') {
      flags.all = true;
      continue;
    }
    if (arg === '--no-images') {
      flags.noImages = true;
      continue;
    }
    if (arg === '--no-fallback-crop') {
      flags.noFallbackCrop = true;
      continue;
    }
    if (arg === '--no-raw') {
      flags.noRaw = true;
      continue;
    }

    const eqIdx = arg.indexOf('=');
    let key;
    let val;
    if (eqIdx >= 0) {
      key = arg.slice(2, eqIdx);
      val = arg.slice(eqIdx + 1);
    } else {
      key = arg.replace(/^--?/, '');
      val = argv[i + 1];
      if (val === undefined || val.startsWith('-')) {
        val = true;
      } else {
        i++;
      }
    }

    const camelKey = key.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    flags[camelKey] = val;
  }

  return { positionals, flags };
}

function printHelp() {
  console.log(`lanhu-design-mcp — Zero-dependency Lanhu (蓝湖) MCP Server, CLI & Agent Skill

Usage:
  lanhu-design-mcp doctor [--json] [--cdp-url <url>]
  lanhu-design-mcp use <auto|chrome|cookie> [--cdp-url <url>]
  lanhu-design-mcp config <show|reset>
  lanhu-design-mcp list --url <lanhu-stage-url> [--json] [--mode auto|chrome|cookie]
  lanhu-design-mcp extract --url <lanhu-url> --out <dir> [options]
  lanhu-design-mcp mcp

Extract Options:
  --url <url>             Lanhu detailDetach or stage URL (required)
  --out <dir>             Output directory (default: ./out/lanhu)
  --artboard <id|name>    Select artboard by ID or name substring (for stage URLs)
  --all                   Extract all artboards from a stage URL
  --no-images             Skip downloading slice images
  --no-fallback-crop      Skip cropping unsliced visible bitmaps from preview.png
  --no-raw                Do not save raw_lanhu.json
  --mode <mode>           Auth mode: auto | chrome | cookie
  --cdp-url <url>         Explicit Chrome CDP endpoint (e.g. http://127.0.0.1:9222)
  --cookie <str>          Explicit Cookie header (or set LANHU_COOKIE env var)
  --concurrency <n>       Download concurrency (default: 16)
  --json                  Output machine-readable JSON
`);
}

async function cmdDoctor(flags) {
  const opts = resolveAuthOptions(flags);
  const cdp = await probeCdp(opts);
  const report = {
    nodeVersion: process.version,
    mode: opts.mode,
    modeSource: opts.modeSource,
    configPath: opts.configPath,
    chromeCdp: cdp,
    envCookieConfigured: Boolean(process.env.LANHU_COOKIE),
  };

  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`Node.js:      ${report.nodeVersion}`);
  console.log(`Auth Mode:    ${report.mode} (${report.modeSource})`);
  console.log(
    `Chrome CDP:   ${cdp.available ? `ready (${cdp.source}, ${cdp.lanhuTabsOpen} lanhu tab(s))` : `unavailable (${cdp.error})`}`
  );
  console.log(`LANHU_COOKIE: ${report.envCookieConfigured ? 'configured' : 'not set'}`);
}

function cmdUse(positionals, flags) {
  const mode = positionals[1];
  if (!mode || !['auto', 'chrome', 'cookie'].includes(mode)) {
    throw new Error('Usage: lanhu-design-mcp use <auto|chrome|cookie> [--cdp-url <url>]');
  }
  const next = { mode };
  if (flags.cdpUrl) next.cdpUrl = flags.cdpUrl;
  if (flags.browserDataDir) next.browserDataDir = flags.browserDataDir;
  const saved = saveConfig(next);
  console.log(JSON.stringify(saved, null, 2));
}

function cmdConfig(positionals) {
  const action = positionals[1] || 'show';
  if (action === 'show') {
    console.log(JSON.stringify(loadConfig(), null, 2));
    return;
  }
  if (action === 'reset') {
    console.log(JSON.stringify(resetConfig(), null, 2));
    return;
  }
  throw new Error(`Unknown config action "${action}". Expected show | reset.`);
}

async function cmdList(flags) {
  if (!flags.url) {
    throw new Error('Missing required flag: --url <lanhu-url>');
  }
  const parsed = parseLanhuUrl(flags.url);
  const auth = await resolveAuth(flags);
  const res = await listProjectArtboards({
    projectId: parsed.projectId,
    teamId: parsed.teamId,
    auth,
  });

  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.log(`Project: ${res.project.name || res.project.id} (${res.artboards.length} artboards)`);
  for (const b of res.artboards) {
    console.log(`- [${b.id}] ${b.name} (${b.apiWidth}x${b.apiHeight} API, v=${b.latestVersion})`);
  }
}

async function cmdExtract(flags) {
  if (!flags.url) {
    throw new Error('Missing required flag: --url <lanhu-url>');
  }
  const outDir = path.resolve(flags.out || './out/lanhu');
  const res = await extractFromUrl({
    url: flags.url,
    outDir,
    artboardSelector: typeof flags.artboard === 'string' ? flags.artboard : null,
    all: Boolean(flags.all),
    withImages: !flags.noImages,
    fallbackCrop: !flags.noFallbackCrop,
    concurrency: Number(flags.concurrency) || 16,
    saveRaw: !flags.noRaw,
    cliOpts: flags,
  });

  const summary = res.results.map((r) => ({
    outDir: r.outDir,
    artboard: r.manifest.artboard.name,
    nativeDimensions: r.manifest.artboard.nativeDimensions,
    counts: r.manifest.counts,
    durationMs: r.manifest.durationMs,
  }));

  if (flags.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  for (const s of summary) {
    console.log(
      `Extracted "${s.artboard}" (${s.nativeDimensions.width}x${s.nativeDimensions.height}) -> ${s.outDir}`
    );
    console.log(
      `  Nodes: ${s.counts.totalNodes} (visible: ${s.counts.visibleNodes}, hidden: ${s.counts.hiddenNodes}) | Slices: ${s.counts.uniqueSliceDownloads} | Fallback crops: ${s.counts.fallbackCropsGenerated} | Time: ${s.durationMs}ms`
    );
  }
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const cmd = positionals[0];

  if (!cmd || flags.help) {
    printHelp();
    process.exit(cmd ? 0 : 1);
  }

  if (cmd === 'mcp') {
    startMcpServer();
    return;
  }
  if (cmd === 'doctor') {
    await cmdDoctor(flags);
    return;
  }
  if (cmd === 'use') {
    cmdUse(positionals, flags);
    return;
  }
  if (cmd === 'config') {
    cmdConfig(positionals);
    return;
  }
  if (cmd === 'list') {
    await cmdList(flags);
    return;
  }
  if (cmd === 'extract') {
    await cmdExtract(flags);
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run with --help for usage.`);
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
});
