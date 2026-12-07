# Chrome CDP Auto-Auth Setup Guide

`lanhu-design-mcp` reads your existing `lanhuapp.com` session directly from a running Chromium browser via the Chrome DevTools Protocol (CDP) — no manual DevTools cookie copying required.

## Option A: Daily Chrome / Edge (`chrome://inspect/#remote-debugging`)

1. Sign in to [lanhuapp.com](https://lanhuapp.com/) in your normal Chrome or Edge browser.
2. Open `chrome://inspect/#remote-debugging` (or `edge://inspect/#remote-debugging`) in a tab.
3. Enable **Allow remote debugging for this browser instance**.
4. Verify readiness:
   ```bash
   node bin/lanhu-design-mcp.mjs doctor
   ```

`lanhu-design-mcp` automatically checks standard `DevToolsActivePort` locations across Windows, macOS, and Linux.

## Option B: Dedicated Debug Port (`--remote-debugging-port=9222`)

Start Chrome with a remote debugging port:

```bash
# macOS
open -a "Google Chrome" --args --remote-debugging-port=9222

# Windows
"%ProgramFiles%\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222

# Linux
google-chrome --remote-debugging-port=9222
```

Then save or pass `--cdp-url`:

```bash
node bin/lanhu-design-mcp.mjs use chrome --cdp-url http://127.0.0.1:9222
```

## Option C: Headless / CI Fallback (`LANHU_COOKIE`)

If no local browser is running:

```bash
export LANHU_COOKIE="session=..."
node bin/lanhu-design-mcp.mjs extract --mode cookie --url "<lanhu-url>" --out ./out
```

Note: OSS CDN downloads (`alipic.lanhuapp.com` / `lanhu-oss-proxy.lanhuapp.com`) do not require cookies, only `Referer: https://lanhuapp.com/` (handled automatically).
