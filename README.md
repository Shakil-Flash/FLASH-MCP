# FLASH MCP

Ultra-fast, deeply customizable, **CDP-first** Browser MCP server for AI agents.

Built on raw Chrome DevTools Protocol over persistent WebSockets with only **3 runtime dependencies** (`@modelcontextprotocol/sdk`, `zod`, `ws`) — zero Playwright wrapper overhead.

## Highlights

- **Blazingly fast CDP Engine** — Direct multiplexed WebSocket client, parallel AX+DOM snapshot capture, persistent profiles, auto-discovery of Chrome / Edge / Brave / Playwright Chromium, and attach-to-existing-browser mode (`--cdp-url` / `--port`).
- **70–95% Fewer Tokens** — Fused semantic snapshots (`compact`, `interactive`, `full`, `a11y`, `markdown`, `json`) with dual-keyed stable `@eN` refs (`backendDOMNodeId` + semantic auto-heal), incremental **diff snapshots**, and inline post-action deltas in **1 round-trip**.
- **Turbo Macro DAG Engine (`flash_macro`)** — Execute multi-step workflows with `if`/`else`, `repeat`, `for_each`, `{{vars}}`, retries, assertions, and extractions in a single MCP tool call. Auto-records action history into replayable saved macros (`save_from_history`).
- **Deep DevTools & Network Control** — Ring-buffered console/exceptions/network logs, redacted headers, response body inspection, **HAR 1.2 export**, CDP `Fetch` rule engine (block categories/globs, mock responses, header rewriting), Core Web Vitals, and **zero-dep in-browser Canvas visual pixel diff**.
- **Deeply Customizable** — Layered Zod-validated config (`defaults < ~/.flash-mcp/config.json < flash-mcp.config.json < env < CLI flags < runtime hot-patch`), tool presets (`core` / `standard` / `full`), performance presets (`turbo` / `balanced` / `faithful`), and ESM plugin SDK (custom tools, lifecycle hooks, site adapters, macros).
- **Security Guardrails** — Domain allow/deny lists, private network SSRF guard, `readOnly` mode, `allowEval` toggle, upload root sandboxing with symlink check, secret/header redaction, and rate limiting.
- **Dual Transports** — `stdio` (strict stderr-only logging) and `Streamable HTTP` with optional Bearer token auth and `/health`.

## Quick Start

```bash
npm install
npm run build
node dist/cli.js doctor --probe
node dist/cli.js bench
```

### Add to your MCP client (Antigravity / Claude Desktop / Cursor)

```json
{
  "mcpServers": {
    "flash-mcp": {
      "command": "node",
      "args": ["f:/FLASH PROJECTS/FLASH MCP/dist/cli.js", "serve", "--preset", "balanced", "--tools", "standard"]
    }
  }
}
```

### Streamable HTTP Mode

```bash
node dist/cli.js serve --transport http --http-port 3847 --http-token my-secret
```

## Tool Presets

| Preset | Tools |
|---|---|
| `core` (11) | `flash_auto`, `flash_navigate`, `flash_snapshot`, `flash_find`, `flash_act`, `flash_macro`, `flash_extract`, `flash_screenshot`, `flash_tabs`, `flash_debug`, `flash_fbm` |
| `standard` (15, default) | `core` + `flash_network`, `flash_storage`, `flash_config`, `flash_export` |
| `full` (21) | `standard` + `flash_mouse`, `flash_eval`, `flash_assert`, `flash_visual_diff`, `flash_browser`, `flash_batch_tabs` |

## Performance Profiles

- **`turbo`** — Blocks images, fonts, media & trackers; interactive diff snapshots; minimal waits; animations disabled.
- **`balanced`** *(default)* — Full rendering, fast CDP input, compact snapshots + diff deltas.
- **`faithful`** — Full asset loading, `load` waits, human-like mouse/typing cadence, full semantic snapshots.

## Plugins & Site Adapters

See [examples/sample-plugin.mjs](examples/sample-plugin.mjs) for a working ESM plugin registering a custom MCP tool, site adapter, lifecycle hook, and macro.

Load plugins via config (`plugins.paths`) or `--plugin ./path/to/plugin.mjs`.

## CLI Commands

- `flash-mcp serve [options]` — Start MCP server (stdio or HTTP; add `--watch` for config hot-reload)
- `flash-mcp dashboard [--http-port 3848] [--url <url>]` — Open live screencast & action replay dashboard (also mounted at `/dashboard` in HTTP mode)
- `flash-mcp doctor [--probe]` — Diagnose browsers, config sources, and run optional live launch probe
- `flash-mcp init [--force]` — Generate `flash-mcp.config.json` and print MCP client config snippet
- `flash-mcp bench` — Run live latency & token-savings benchmark against a local fixture server

## Testing

```bash
npm run typecheck
npm run test:unit
npm run test:e2e
```
