# b0x

b0x is a Cloudflare-backed sandbox backend. It provides a Worker API, TypeScript SDK, CLI, and small admin console for isolated command execution, file operations, terminal access, R2-backed artifacts/checkpoints, and Browser Run automation.

It is concept-compatible with BandSox, but not a Firecracker clone. b0x checkpoints are filesystem backups of `/workspace` stored through Cloudflare Sandbox/R2, not memory snapshots.

## Components

- Cloudflare Worker API with Hono
- Cloudflare Sandbox SDK + Containers + Durable Objects
- R2 for artifacts, logs, browser outputs, checkpoint manifests, and backups
- D1 for metadata
- Queues and Workflows for async jobs
- Browser Run with Playwright for screenshots, PDFs, extraction, and sandbox browser helper use
- `b0x` CLI and `@b0x/sdk`
- Vite admin console served by the Worker and authenticated with b0x API credentials
- MCP stdio server for agent tool use
- Browser extension for sending current tabs/selections into b0x

## Local Checks

```bash
npm run typecheck
npm test
npm run build
npm run dry-run
npm run dry-run:containers -w @b0x/worker
node packages/cli/dist/index.js doctor
```

## Setup

```bash
npm install
npm run build
```

Create Cloudflare resources and update `apps/worker/wrangler.jsonc`:

```bash
cd apps/worker
npx wrangler d1 create b0x
npx wrangler r2 bucket create b0x-artifacts
npx wrangler queues create b0x-jobs
npx wrangler secret put B0X_ADMIN_TOKEN
npx wrangler secret put B0X_API_KEY_PEPPER
```

`wrangler.jsonc` binds `b0x-artifacts` twice: `B0X_ARTIFACTS` for b0x artifacts/manifests and `BACKUP_BUCKET` for Cloudflare Sandbox backup/restore. Checkpoints use the direct R2 binding path, so S3 credentials are not required for the default backup flow.

Apply D1 migrations:

```bash
npx wrangler d1 migrations apply b0x --remote
```

Deploy:

```bash
npm run deploy
```

You can also use the CLI wrappers:

```bash
b0x doctor
b0x init cloudflare          # dry-run of resource commands
b0x init cloudflare --yes    # executes Wrangler resource commands
b0x deploy --dry-run
b0x deploy
```

## First API Key

```bash
b0x auth create-key --url https://your-worker.example --admin-token "$B0X_ADMIN_TOKEN" --name laptop
b0x auth login --url https://your-worker.example --api-key 'b0x_...'
```

## CLI Examples

```bash
b0x sandbox create --name demo --wake
b0x sandbox create --name py --template python --wake
b0x exec sbx_... python --version
b0x exec --stream sbx_... 'python3 -u -c "import time; print(1); time.sleep(1); print(2)"'
b0x file push sbx_... ./script.py /workspace/script.py
b0x exec sbx_... python /workspace/script.py
b0x checkpoint create sbx_... --name after-script
b0x checkpoint diff chk_... --sandbox sbx_...
b0x browser new
b0x browser list
b0x browser goto brw_... https://example.com
b0x browser screenshot brw_... --output example.png
b0x browser stream brw_... --url https://example.com --frames 3 --output-dir /tmp/b0x-frames
b0x browser inspect https://example.com
b0x job list
b0x event list
b0x cleanup --admin-token "$B0X_ADMIN_TOKEN"
b0x sh sbx_...
```

Inside a provisioned sandbox:

```bash
b0x-browser screenshot https://example.com --output /workspace/example.png
b0x-browser extract https://example.com
```

## Smoke Test

Against a deployed Worker:

```bash
b0x smoke --url "$B0X_URL" --admin-token "$B0X_ADMIN_TOKEN"
```

If you already logged in with an API key:

```bash
b0x smoke
```

The smoke test covers health, API key creation when an admin token is provided, templates, sandbox create/wake, exec, file roundtrip, R2 artifact roundtrip, Browser Rendering inspect, checkpoint create/diff, and sandbox cleanup.

## Templates

Built-in sandbox templates:

- `blank`
- `python`
- `node`
- `browser-agent`
- `security-tools`

```bash
b0x template list
b0x sandbox create --template browser-agent --wake
```

## MCP Server

Agents can use b0x through the stdio MCP server:

```bash
B0X_URL="https://your-worker.example" \
B0X_API_KEY="b0x_..." \
b0x-mcp
```

It exposes tools for health, sandbox creation, command execution, file read/write, browser inspect, browser stream sampling, checkpoint creation, and checkpoint diff.

## Browser Extension

Build the unpacked extension:

```bash
npm run build -w @b0x/extension
```

Load `apps/extension/dist` as an unpacked extension. The popup can save b0x credentials, inspect the current tab through Cloudflare Browser Rendering, save selected text to R2 as an artifact, and run a command in a sandbox.

## Development

```bash
npm run typecheck
npm test
npm run build
npm run dry-run
```

`npm run dry-run` validates the Worker bundle without rolling container images, which is useful on machines without Docker. Use `npm run dry-run:containers -w @b0x/worker` when Docker is available and you want Wrangler to validate the Sandbox image build too.
