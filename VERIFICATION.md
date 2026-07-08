# Verification Log — every load-bearing claim checked against `vercel/eve` source

This package's spec, loader, and RFC make specific claims about eve's internals. Because
those claims were first produced by an automated design pass, **every one was re-checked
against the raw source** at `github.com/vercel/eve` (`HEAD`) by downloading the actual files
and reading them — not by trusting a summary. This log records the evidence, the verdicts,
and the corrections that were applied.

- **Reference point:** `vercel/eve` default branch `HEAD` (repo tree = 2,421 paths), pulled 2026-07-08.
- **Raw file base:** `https://raw.githubusercontent.com/vercel/eve/HEAD/<path>`
- **Method:** `curl` the raw file → read verbatim → grep for the exact symbol. Line numbers below are from those files at `HEAD` and will drift as the repo changes.

---

## ✅ Confirmed (verbatim in source)

| # | Claim in deliverables | Verdict | Evidence (`packages/eve/src/…` unless noted) |
|---|---|---|---|
| 1 | eve compiles an `agent/` dir into an `AgentSourceManifest`; kind `"eve-agent-discovery-manifest"`, **discovery version 12** | ✅ | `discover/manifest.ts:18` `AGENT_SOURCE_MANIFEST_KIND = "eve-agent-discovery-manifest"`; `:23` `AGENT_SOURCE_MANIFEST_VERSION = 12` |
| 2 | `discoverAgent({ agentRoot, appRoot, source?: ProjectSource })` is the discovery entrypoint | ✅ | `discover/discover-agent.ts:35–45` (`DiscoverAgentInput`), `:59` (`export async function discoverAgent`) |
| 3 | **Every** discovery read goes through a `ProjectSource`; it defaults to disk | ✅ | `discover/discover-agent.ts:60` `const source = input.source ?? createDiskProjectSource();` — `source` is then threaded into every `discover*` helper (`:78–167`) |
| 4 | An **in-memory** `ProjectSource` is a first-class, intended path (not a hack) | ✅ | `discover/discover-agent.ts:38–43` docstring: *"Tests that want to run discovery against an in-memory tree pass a memory-backed source."* |
| 5 | `createMemoryProjectSource(input): ProjectSource` exists | ✅ | `discover/project-source.ts:140` (`export function createMemoryProjectSource`), input `MemoryProjectSourceInput` at `:107`, `ProjectSource` interface at `:43`, `createDiskProjectSource` at `:72` |
| 6 | The compiler already threads a `ProjectSource` into discovery | ✅ | `compiler/compile-agent.ts:3` imports `discoverAgent` from `#discover/discover-agent.js`; `:63` default source; `:65` `await discoverAgent({ ...project, source })` |
| 7 | **eve already has a compile-from-memory path**, and the default agent root is `${appRoot}/agent` | ✅ | `compiler/compile-from-memory.ts` exists; `:91` `const agentRoot = input.agentRoot ?? \`${appRoot}/agent\`;` |
| 8 | `defineBashTool(input): ToolDefinition` is a real, public authoring helper | ✅ | `public/tools/define-bash-tool.ts:27`; re-exported from `eve/tools` at `public/tools/index.ts:37` |
| 9 | `defineTool` is exported from `eve/tools` | ✅ | `public/tools/index.ts:9` |
| 10 | **`webFetch` is a shipped, public `ToolDefinition`** authors can wrap (so inline `run.http` is real, not invented) | ✅ | `public/tools/defaults.ts:53` `export const webFetch: ToolDefinition = …`; module doc `:1–5` says defaults are exposed *"so authors can spread, wrap, or patch them inside their own `agent/tools/*.ts` files."* `bash` default at `:23`. Public subpath `./tools/defaults` in `package.json:109` |
| 11 | eve is **Apache-2.0**, uses **DCO sign-off** and **changesets** | ✅ | `LICENSE` = Apache License 2.0; `.github/dco.yml`, `DCO.txt`, `CONTRIBUTING.md` present; `.changeset/` present |
| 12 | The `.agent` / `.agents` extensions do **not** collide with anything in the eve framework repo | ✅ | Full tree (2,421 paths) has **no** `specs/` directory, **no** `agents-folder-format`, and **no** existing `*.agent` / `*.agents` paths. (The zip-bundle contract two design agents worried about is **not** in `vercel/eve`.) |
| 13 | Root-entry kinds are markdown-with-frontmatter for instructions/skills/schedules; `.ts` for tools/channels/etc. | ✅ | `discover/filesystem.ts:32–48` (`AgentRootEntryKind`), `:116` (`classifyAgentRootEntry`) |

---

## 🔧 Corrected (claim was wrong or imprecise → fixed in the deliverables)

| # | Original claim | Problem found in source | Correction applied |
|---|---|---|---|
| C1 | *"Two new `AgentRootEntryKind` variants (`agent-file`, `agents-fleet`) in `classifyAgentRootEntry`."* | `classifyAgentRootEntry` (`filesystem.ts:116`) classifies entries **inside** an already-resolved agent root (`agent.ts`, `instructions.md`, and the 10 known sub-directories). A single-file agent lives **at the app root** and *replaces* the `agent/` directory — it is never passed to `classifyAgentRootEntry`, so a new enum variant there would be dead code. | The real hook is **agent-root resolution** — the layer that today defaults `agentRoot` to `${appRoot}/agent` (`compile-from-memory.ts:91`) and detects a project via `PROJECT_MARKER_FILE_NAMES = ["package.json","vercel.json"]` (`filesystem.ts:20`). A new renderer intercepts a `*.agent` / `*.agents` file there, expands it into a `MemoryProjectSource`, and calls the **existing, unchanged** `discoverAgent`. `classifyAgentRootEntry` / `AgentRootEntryKind` are **unchanged** — the rendered in-memory tree yields exactly the entries they already recognize. (The "it is data, never `import()`ed" point still holds: the file is parsed as text by gray-matter/YAML.) |
| C2 | Loader imported discovery internals as `eve/discover/project-source`, `eve/discover/discover-agent`, `eve/discover/filesystem`. | `package.json` has **no** `./discover` public export (public surface: `.`, `./client`, `./react`, `./vue`, `./svelte`, `./next`, `./nuxt`, `./sveltekit`, `./tools`, `./tools/defaults`, `./tools/approval`, `./connections`, …). `discover/*` is reachable only via the package-internal `#discover/*` subpath imports. | The loader is an **in-package** contribution, so its discovery imports were changed to the real internal specifiers: `#discover/project-source.js`, `#discover/discover-agent.js`, `#discover/filesystem.js`, `#discover/manifest.js`. Its **tool** imports were already correct and are kept: `defineTool`/`defineBashTool` from `eve/tools`, `webFetch` from `eve/tools/defaults`. |

## ⚠️ Nearly-over-corrected (a mid-review suspicion that verification *refuted* — no change)

- I briefly suspected `run.http` (rendering a tool that wraps a shipped `webFetch`) was invented, because `web-fetch` lives under `execution/` + `runtime/framework-tools/`. **Reading `public/tools/defaults.ts` refuted that:** `webFetch` **is** a public `ToolDefinition` (`defaults.ts:53`) explicitly documented for authors to wrap. So `run.http` stays in the spec as a real v1 shape. This is logged to show verification guards against hallucinating *absence* as well as *presence*.

## ❓ Still unverified (honestly flagged; not asserted as fact)

- **`fromJsonSchema` from `eve/tools/schema`** (used by the loader's inline-tool renderer to turn a JSON-Schema `inputSchema` into a validator): there is **no** `./tools/schema` public export in `package.json`, and the exact JSON-Schema→validator symbol was not located. It remains marked `// ASSUMPTION` in the loader. eve tool input schemas are Standard-Schema/zod-shaped; confirm the intended JSON-Schema adapter with maintainers before relying on it.
- **The exact `webFetch` wrapper call signature** (`webFetch(spec, { input, ctx })` vs spreading `webFetch.execute`): `webFetch` is a `ToolDefinition` *object*, so the precise wrapping mechanics are an implementation detail to confirm; the *capability* is verified.
- **Where root resolution is best patched** (CLI detect vs `compile-from-memory` vs a new `resolveAgentSource`): confirmed the default is `${appRoot}/agent`; the cleanest insertion point is a maintainer call.

---

---

## ✅ Capability shapes — the spec's frontmatter/mapping tables, checked against the `define*` types

Verifying the *architecture* is not enough; the spec's per-capability tables assert specific field shapes. These were checked against the authored-definition source. The format deliberately mixes **eve-native fields** (used verbatim) with a few **format-level aliases** (declarative sugar the loader lowers to a real `define*` call). Both are legitimate; this table keeps them honest and separate.

| Capability | eve-native fields (verbatim) — evidence | Format-level sugar (loader lowers it) |
|---|---|---|
| **`agent:` config** | `model`, `reasoning`, `modelOptions`, `limits` (`maxInputTokensPerSession`/`maxOutputTokensPerSession`/`maxSubagentDepth`/`maxSubagents`), `compaction.thresholdPercent`, `outputSchema`, `experimental.workflow.world`, `build.externalDependencies` — all exported by `public/definitions/agent.ts:4–20`. **No `name`** — identity is `manifest.agentId` (`agent.ts:25,40`). | — (`agent:` is 1:1 with `defineAgent`) |
| **`tools.<k>`** | `description`; `inputSchema` accepts a **plain `JsonObject` (JSON Schema)** *or* a Standard Schema — `defineTool` overloads `tool.ts:186,202`; `execute(input, ctx)` `tool.ts:115`; no `name` (path-derived, `tool.ts:108`); `defineTool` **rejects raw literals** (brand, `tool.ts:220`) and **throws on `auth`** (`tool.ts:214`). | `run.bash` → wraps `defineBashTool`; `run.http` → wraps shipped `webFetch`; `approval: "never"\|"once"\|"always"` string → the `never()`/`once()`/`always()` helper. |
| **`skills.<k>`** | `defineSkill` shape = markdown discovery shape; identity path-derived, no `name` (`skill.ts:15,18`). | inline string / body → rendered `skills/<k>.md`. |
| **`schedules.<k>`** | schedule = `cron` + **exactly one of `markdown` or `run`** (`schedule.ts:44–57`); markdown form = `cron` frontmatter + **markdown body** as the prompt, `hasRun:false` (`normalize-schedule.ts:18,45,52`). | `{ cron, prompt }` — `prompt` is an alias for the schedule's markdown **body**, rendered to `schedules/<k>.md`. |
| **`connections.<k>`** | MCP: `url`, `auth`, `approval`, `headers`, tool filter (`connections/mcp.ts:29,53,65,74`). OpenAPI: `spec`, `baseUrl`, `description` (**required**), `auth`, `approval`, `headers`, `operations` (exactly one of `allow`/`block`) (`connections/openapi.ts:41,53,61,76,85,93,102`). No `name` (filename-derived). | `protocol: "mcp"\|"openapi"` — selects the normalizer, exactly as eve's symbol stamp does (`connections/protocol.ts:17`, "read by the compiler to choose the right normalizer"); `approval` string; `${env:*}` in url/spec/token/headers. |
| **`channels.<k>`** | channels are authored modules (`defineChannel`) and **root-scoped**; executable handlers stay `$ref` to a `.ts`. | `preset`, `auth: [...]`, `cors`, `uploadPolicy`, `disabled: true` — declarative shorthands the loader lowers to a channel module (or a disable sentinel). |
| **Manifests** | discovery kind `"eve-agent-discovery-manifest"` v**12** (`discover/manifest.ts:18,23`); compiled kind `"eve-agent-compiled-manifest"` v**33** (`compiler/manifest.ts:34,44`); `compileAgentManifest` (`compiler/normalize-manifest.ts:31`) — untouched. | — |

**Net:** every field the examples use that claims to be eve-native **is** eve-native; the remaining keys (`protocol`, `approval` string, schedule `prompt`, channel `preset`/`disabled`, `app.name` at the fleet level) are clearly-scoped format sugar, each with a real lowering target. Nothing in the examples misrepresents sugar as a native eve field.

> Note on `fromJsonSchema`: because `defineTool` already accepts a plain `JsonObject` `inputSchema` (`tool.ts:186,202`), the loader's `fromJsonSchema(...)` call may be **unnecessary** — a rendered inline tool can pass the JSON-Schema object straight through. Kept flagged in the loader.

---

## Files read verbatim for this log

`discover/discover-agent.ts`, `discover/project-source.ts`, `discover/filesystem.ts`, `discover/manifest.ts`,
`compiler/compile-agent.ts`, `compiler/compile-from-memory.ts`, `compiler/manifest.ts`, `compiler/normalize-manifest.ts`, `compiler/normalize-schedule.ts`,
`public/definitions/agent.ts`, `public/definitions/tool.ts`, `public/definitions/skill.ts`, `public/definitions/schedule.ts`, `public/definitions/instructions.ts`,
`public/definitions/connections/mcp.ts`, `public/definitions/connections/openapi.ts`, `public/definitions/connections/protocol.ts`,
`public/tools/index.ts`, `public/tools/defaults.ts`, `public/tools/define-bash-tool.ts`,
`execution/web-fetch/tool.ts`, `packages/eve/package.json`, `LICENSE`, and the full repo tree.
