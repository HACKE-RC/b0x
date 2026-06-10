# AGENTS.md

Instructions for AI coding agents working on b0x.

- Use npm workspaces for this TypeScript monorepo.
- Keep the Worker, SDK, CLI, and admin UI type contracts aligned through `packages/shared`.
- Do not commit generated `dist/`, `.wrangler/`, or `worker-configuration.d.ts` files.
- Use Cloudflare bindings from `wrangler.jsonc`; do not call Cloudflare REST APIs from inside the Worker when a binding exists.
- Store user artifacts and checkpoints in R2, metadata in D1, and coordination/lifecycle state in the Sandbox Durable Object.
- Never store raw API keys in D1; store only hashes.
- Do not implement Firecracker-style memory snapshots here. b0x checkpoints are filesystem backups/artifacts.

