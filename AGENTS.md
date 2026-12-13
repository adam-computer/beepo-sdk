# Working on @getbeepo/sdk

- Single source file: `src/index.ts`. Zero runtime dependencies; keep it that way. Must run on Node 18+, Workers, Bun, Deno (WebCrypto + fetch only; no `Buffer`, no Node imports except the guarded `node:crypto` fallback).
- The wire contract mirrors the Beepo API's Zod schema (private repo). Field names, limits and the X-Beepo-Signature format must stay in sync with it.
- `llms.txt` is the reference for agents using the SDK. Update it, `README.md`, and the JSDoc `@example`s together whenever the public API changes.
- Checks: `npm run typecheck` (includes `test/types.test-d.ts`, where `@ts-expect-error` lines must fail) and `npm test` (node:test against `dist/`). `npm publish` runs both.
- Release: bump with `npm version <patch|minor>`, then `npm publish` (public access is set in package.json).

## Dart / Flutter package (`dart/`)

- pub.dev package `beepo`, same wire contract and limits as `src/index.ts`; keep both in sync. Deps: `http`, `crypto` only. Must compile for the web (no `dart:io` outside `env_io.dart`).
- Checks: `cd dart && dart analyze && dart test`. Publish: `dart pub publish` from `dart/`.
