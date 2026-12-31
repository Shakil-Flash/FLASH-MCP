# FLASH MCP v2.1

Ultra-fast, deeply customizable, **CDP-first** Browser + **Native Windows Desktop** MCP server for AI agents.

Built on raw Chrome DevTools Protocol over persistent WebSockets with only **3 runtime dependencies** (`@modelcontextprotocol/sdk`, `zod`, `ws`) — zero Playwright wrapper overhead.

## Highlights (v2.0)

- **Blazingly fast CDP Engine** — Direct multiplexed WebSocket client, parallel AX+DOM snapshots, auto-start in-process extension bridge (`:3849`), and **Chrome/Brave/Edge profile launcher** (`list_profiles` / `launch_profile`).
- **Native Windows Desktop Agent (`WinHelperDaemon` v2)** — Per-Monitor DPI v2 aware persistent daemon with strict allowlisted RPC (no `Invoke-Expression`): **`flash_mouse`**, **`flash_keyboard`** (full Unicode), **`flash_window`** (strict foreground verification), **`flash_screen`** (multi-monitor & region crop), and **`flash_ui`** (Windows UI Automation `@uN` refs).
- **Persistent Glowing Cursor Modes** — `instant` / `fast` (non-blocking ~14ms typing!) / `demo` (slow visible glides) surviving page navigations via `Page.addScriptToEvaluateOnNewDocument`, plus optional safe cookie popup auto-dismisser.
- **Smart Autonomous Recipes (`flash_auto`)** — `play_media` (filters out reviews/top-10 lists/Shorts), `site_audit` (desktop+mobile overflow, perf, heaviest assets, A11y/SEO, placeholder links, `/admin` probe), `deploy_check`, `human_handoff`, `download`, and `search_and_open`.
- **Extension Workflow Recorder & DPAPI Session Vault** — One-click `● Record` in the MV3 extension popup (auto-redacting passwords/OTPs as `{{password}}` / `{{otp}}`) streaming into `/recordings`, plus `flash_storage` `vault_save` / `vault_load` encrypted with Windows DPAPI `CurrentUser` (AES-256-GCM fallback).
- **70–95% Fewer Tokens** — Fused semantic snapshots with stable `@eN` refs, incremental diffs, inline post-action deltas, **Turbo Macro DAG engine**, HAR 1.2 export, Canvas visual diff, and **6 MCP Prompts**.
- **Config Provenance & Security** — Layered Zod config separating `persistedConfig` from env/CLI overrides, atomic `.tmp → rename` saves, rename-safe parent-dir watcher, origin rules, SSRF guard, and prompt-injection sanitization.
- **Dual Transports & CI** — `stdio` and `Streamable HTTP`, plus GitHub Actions CI validating syntax, types, builds, unit tests, and MCP JSON Schemas on Linux and Windows.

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
| `standard` (15, default) | `core` + `flash_network`, `flash_storage` *(+ `vault_*`)*, `flash_config`, `flash_export` |
| `full` (30 + plugins) | `standard` + `flash_browser` *(+ `list_profiles`, `launch_profile`)*, `flash_mouse`, `flash_keyboard`, `flash_window` *(+ `snap`, `move_to_monitor`, `topmost`)*, `flash_screen`, `flash_ui`, **`flash_ocr`**, **`flash_clipboard`**, **`flash_app`**, **`flash_notify`** *(+ TTS speech & `release_keys`)*, **`flash_watch`**, `flash_eval`, `flash_assert`, `flash_visual_diff`, `flash_batch_tabs` |

## MCP Prompts

`audit-site` · `verify-deploy` · `play-media` · `compare-tabs` · `desktop-task` · `record-workflow`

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
- `flash-mcp doctor [--probe]` — Diagnose browsers, profiles, WinHelper, config, and run isolated headless probe
- `flash-mcp pack-ext [--out file.zip]` — Package `extension/` into a distributable zip
- `flash-mcp check-update` — Check latest release/tag on GitHub
- `flash-mcp init [--force]` — Generate `flash-mcp.config.json` and print MCP client config snippet
- `flash-mcp bench` — Run live latency & token-savings benchmark against a local fixture server

## Testing

```bash
npm run typecheck
npm run test:unit
npm run test:e2e
```
