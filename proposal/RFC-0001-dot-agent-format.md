# RFC-0001: Single-file `.agent` and `.agents` formats

- **Author:** HKTITAN <harshitkhemani@gmail.com>
- **Status:** Draft (RFC)
- **Target:** vercel/eve maintainers
- **Affects:** `eve` package — discovery layer (`discover/*`), filesystem grammar (`filesystem.ts`), CLI
- **Manifest versions touched:** discovery `12` (author against this), compiled `33` (unchanged)

---

## Summary

Add two new single-file agent sources to eve's discovery grammar:

- **`.agent`** — one self-contained agent as YAML frontmatter + a markdown body. The body *is* `instructions.md`; the frontmatter is a declarative subset of every `agent/` slot (config, tools, skills, connections, channels, schedules, sandbox, subagents).
- **`.agents`** — a fleet manifest: one root agent plus named members wired by a shared delegation DAG and shared connections, compiling to a single root `AgentSourceManifest` whose subagent graph is populated from the fleet.

The load-bearing design decision: **the loader fabricates nothing.** A `.agent` is not parsed into synthetic `SourceRef`s. It is *rendered* into an in-memory `agent/` directory tree and handed to the **real, unmodified `discoverAgent`** over a `createMemoryProjectSource`. Identity, slug validation, markdown lowering, subagent recursion, slot collision, and manifest assembly are the genuine directory-walker code paths. Directory ⇄ file round-trip and `logicalPath`/`sourceId` fidelity are exact *by construction*, not by asserted invariant.

Net new code is small and additive: recognition of a `*.agent`/`*.agents` file at **agent-root resolution** (where `agentRoot` today defaults to `${appRoot}/agent` — verified in `compiler/compile-from-memory.ts`), one renderer, one fleet renderer, two zod schemas (from which the published JSON Schemas are generated). `classifyAgentRootEntry`/`AgentRootEntryKind` are **unchanged**. **Zero** changes to `normalize-manifest.ts`, `compileAgentManifest`, or any `normalize-*.ts`. (Every internals claim in this RFC is evidenced in [`VERIFICATION.md`](../VERIFICATION.md).)

---

## Motivation

eve's directory form is excellent for a project you own and grow. It is heavy for the things people actually want to *move around*:

- **Portability.** An agent is currently a tree — `agent/agent.ts`, `agent/instructions.md`, `agent/tools/*.ts`, `agent/skills/*.md`, and friends. You cannot paste it into a gist, drop it in a Slack thread, attach it to an issue, or check a "starter agent" into a docs repo without shipping a directory. A single `.agent` file makes an agent a *copyable artifact*.
- **Shareability.** Skills, prompts, and schedules already circulate as single markdown files because they *are* single files. Agents should get the same affordance. `.agent` is the unit you share; `git clone` is not.
- **Single-file subagents.** A subagent is often just a description, a model, and a few lines of instructions — today that is a mandatory directory with a mandatory `agent.ts` config module. `subagents/<id>.agent` (and inline `subagents:` entries) collapse the common case to a few lines while remaining upgradable to a directory the moment they need real TypeScript.
- **Fleet manifests.** Multi-agent apps are authored today as a root plus a `subagents/` tree, with the delegation structure implicit in the filesystem. `.agents` makes the fleet — root, members, the delegation DAG, and shared connections — a single readable manifest, DRY over `defaults` and `connections`, while lowering to the exact recursive `LocalSubagentSourceRef` structure `compileSubagentGraph` already flattens.
- **Lowering the zero-to-agent barrier.** `npx eve init --single-file` should produce *one file* you can read top to bottom and run. The learning curve to a working agent should be "read this file," not "learn nine directory conventions first." The directory form remains the destination; the single file is the on-ramp.

The design constraint that makes all of this shippable: it must add near-zero compiler surface and reuse eve's existing walker wholesale. That is exactly what the render-into-memory approach delivers (see *Reference-level explanation*).

---

## Guide-level explanation

### A minimal `.agent`

```
---
apiVersion: eve/v1
kind: Agent
agent:
  model: anthropic/claude-opus-4.8
---

You are a concise research assistant. Prefer primary sources.
When asked for a forecast, call the `get_weather` tool before answering.
```

The frontmatter is declarative config; everything below the second `---` is the agent's instructions, rendered verbatim into `agent/instructions.md`. That is the whole agent. `eve dev` runs it.

### Adding a tool, a skill, and a connection

```
---
apiVersion: eve/v1
kind: Agent
$schema: https://eve.dev/schema/agent/v1.json
agent:
  model: anthropic/claude-opus-4.8
  reasoning: high

tools:
  get_weather:
    description: Get the current weather for a city.
    inputSchema:
      type: object
      properties: { city: { type: string } }
      required: [city]
    approval: never
    run:
      http:
        method: GET
        url: https://api.example.com/weather?city={{input.city}}
        expect: json

skills:
  forecasting: |
    When the user asks about weather, call `get_weather` before answering.
    Never invent a temperature.

connections:
  linear:
    protocol: mcp
    url: https://mcp.linear.app/sse
    description: Linear issue tracker.
    auth:
      app:
        token: ${env:LINEAR_TOKEN}
---

You are an ops assistant. You can check the weather and file Linear issues.
```

Note the three principles the format enforces everywhere:

1. **Identity is the key, never a `name` field.** The tool is `get_weather` because that is its key. The connection is `linear` because that is its key. `name` is rejected by `.strict()`. This is eve's filesystem-first identity rule, preserved exactly.
2. **Inline what eve can serialize; `$ref` what eve re-imports at runtime.** A JSON input schema inlines. A bespoke `execute` does not — it is a `$ref` to a real module. See the *executable-vs-declarative law* below.
3. **Secrets are `${env:VAR}`, always.** Never a literal. They are recorded verbatim and resolved at runtime, never baked into the manifest.

### A tool that needs real TypeScript

Inline forms cover the common cases (a sandbox shell command, an HTTP call). Anything bespoke is a `$ref` to a genuine `defineTool` module — full power, no compromise:

```
tools:
  refund:
    $ref: ./tools/refund.ts        # a real defineTool default export
  billing/reconcile:
    $ref: ./lib/billing.ts#reconcileTool   # named export -> ModuleSourceRef.exportName
```

`tools/billing/reconcile` flattens to tool name `billing-reconcile`, exactly as the directory walker would name `tools/billing/reconcile.ts`.

### An inline subagent

```
subagents:
  researcher:
    agent:
      model: anthropic/claude-opus-4.8
      description: Deep-research specialist. Delegate literature reviews here.
    instructions: |
      You are a research subagent. Cite primary sources. Return a bullet summary.
```

`agent.description` is required on a subagent (eve surfaces it to the parent as the delegation tool's description). A subagent may not declare `channels:` or `schedules:` — the same rule `classifyLocalSubagentEntry` enforces for directories, here enforced by zod.

### A fleet — `research.agents`

```
apiVersion: eve/v1
kind: Fleet
app:
  name: research-desk
  description: Multi-agent research desk.

defaults:
  model: anthropic/claude-opus-4.8
  limits: { maxSubagentDepth: 3 }

connections:
  linear:
    protocol: mcp
    url: https://mcp.linear.app/sse
    description: Shared Linear connection.
    auth: { app: { token: ${env:LINEAR_TOKEN} } }

root: desk

agents:
  desk:
    agent: { description: Front desk. Routes work to specialists. }
    instructions: You triage requests and delegate. Do not answer research questions yourself.
    connections: { linear: shared }

  researcher:
    agent: { description: Literature-review specialist. }
    instructions: Produce a cited bullet summary from primary sources.

  editor:
    agent: { description: Polishes drafts into publishable prose. }
    instructions: Tighten and clarify. Preserve every citation.

graph:
  desk: [researcher, editor]
  researcher: [editor]
```

One root (`desk`), two members it can delegate to, a shared Linear connection hoisted into every local member, and a delegation DAG. The whole fleet is one file, and it compiles to the identical subagent graph you would get from a `subagents/` tree.

---

## Reference-level explanation

### The load-bearing decision: render, then run the real walker

Every prior sketch of this feature carried the same #1 risk: *the loader must fabricate synthetic modules / synthetic `logicalPath`s, which the compiler may not honor and which makes round-trip lossy.* That risk is dissolved by an eve internal the naive approaches did not use.

Verified against installed **eve 0.19.0**:

- `discoverAgent`'s signature is `discoverAgent({ agentRoot, appRoot, source?: ProjectSource })`.
- eve ships `createMemoryProjectSource({ files, directories })` in `discover/project-source.js`.
- **All discovery reads go through the `ProjectSource` abstraction — never `node:fs` directly.**

Therefore the loader does not fabricate anything. It **renders** the `.agent` frontmatter into an in-memory `agent/` tree and calls the **real, unmodified `discoverAgent`** over that memory source. Naming, slug validation, markdown lowering, subagent recursion, slot collision, and manifest construction are the genuine directory-walker code paths. `logicalPath` fidelity, `sourceId` stability, and directory ⇄ file round-trip are exact by construction.

Consequences that are true by construction, not assertion:

- `AgentSourceManifest` (`kind: eve-agent-discovery-manifest`, `version: 12`) is byte-identical to the equivalent directory.
- `compileAgentManifest` (→ `version: 33`) is untouched.
- Round-trip is provable, not promised.

Author the file against the **discovery** manifest version (`12`), never the compiled one (`33`).

### How it plugs into discover / normalize

```
1. classifyAgentRootEntry: "*.agent" -> "agent-file"; "*.agents" -> "agents-fleet".
2. Read file. gray-matter split (the same vendored gray-matter skills/schedules use)
   -> { data, content }.
3. Version gate: data.apiVersion must equal "eve/v1"; else HARD ERROR (pre-1.0, no fallback).
   Dispatch on data.kind: "Agent" -> renderAgentFile; "Fleet" -> renderFleet.
4. Validate data against the zod schema (.strict(): unknown keys, incl. `name`, fail).
   superRefine: reject high-entropy secret-shaped literals in auth/token/headers/url;
   reject ${env:*} in compile-time-literal positions (allowed-position list, not a heuristic).
5. RENDER to an in-memory tree (Record<absPath, string>):
     content            -> <agentRoot>/instructions.md  (+ instructions/NN-* from `instructions:`)
     agent:             -> <agentRoot>/agent.ts  (`export default defineAgent({...})`, or re-export on $ref)
     tools.<k>          -> tools/<k>.ts   (re-export $ref, OR wrap defineBashTool / shipped webFetch)
     skills.<k>         -> skills/<k>.md  (inline) or via $ref/dir
     connections.<k>    -> connections/<k>.ts (defineMcpClientConnection / defineOpenAPIConnection)
     channels.<k>       -> channels/<k>.ts (eveChannel / disableRoute / $ref)
     schedules.<k>      -> schedules/<k>.md ({cron,prompt}) or $ref .ts
     sandbox            -> sandbox/sandbox.ts + sandbox/workspace/**
     hooks.<k>/lib.<k>  -> hooks/<k>.ts / lib/<k>.ts  ($ref only)
     subagents.<k>      -> recurse render into subagents/<k>/**
   For every $ref/RefDir: DO NOT copy bytes; register the real on-disk path so the memory
   source delegates that read to disk (a mixed memory+disk source).
6. src := createMemoryProjectSource({ files: rendered, directories: emptySlots }).
7. result := await discoverAgent({ agentRoot, appRoot, source: src });   // REAL, UNMODIFIED
8. POST-CHECK: assert all logicalPaths across inline + $ref'd + discovered are unique
   (catches a/b vs a-b flatten collisions); surface as hard error.
9. Precedence (see below).
10. return result.manifest  ->  compileAgentManifest(manifest)   // UNCHANGED, v12 -> v33
```

The renderer's only job is to emit exactly the bytes a human would have authored in a directory. It never invents a `SourceRef`; the walker produces those.

### The executable-vs-declarative law (the single deciding rule)

> **Inline anything eve can serialize into the manifest. `$ref` anything eve re-imports at runtime.**

Inline-legal (serialized): `model` (string), `reasoning`, `limits.*`, `compaction` scalars, JSON `providerOptions`, JSON `outputSchema`, connection `url`/`spec`/`baseUrl`/`description`/`approval`, cron+prompt schedules, declarative auth shapes, skill markdown.

`$ref`-only (re-imported): `LanguageModel` objects, tool `execute`, connection auth callbacks, channel handlers, schedule `run`, sandbox hooks, everything under `hooks/` and `lib/`.

The universal primitive is `{ $ref: "<posix-relative-path>[#<exportName>]" }`, resolved relative to the file's directory (`..` escaping above `appRoot` is rejected). `.ts/.js/...` → `ModuleSourceRef` (with `exportName`); `.md` → markdown lowering; `.json` → read + inlined as data; `{ $ref: "./dir/", dir: true }` → the real directory walker rooted at the ref. This is the **one** sanctioned way to inject a runtime symbol into an otherwise-declarative field.

### Inline tools: no new runtime

Tools are *always* modules in eve — `execute` is executable, and eve refuses to serialize it. There is no data-only tool, and this RFC invents no declarative-tool runtime. The three sanctioned inline tool shapes each render a `.ts` module that only **calls a primitive eve already ships** (verified in `eve/tools` and `eve/tools/defaults`):

- `{ description, run: { bash: true } }` → `export default defineBashTool({ description })`.
- `{ description, inputSchema?, approval?, run: { http: {...} } }` → a `defineTool` whose `execute` is a fixed, thin wrapper over the shipped `webFetch` `ToolDefinition`. `{{input.*}}` placeholders are substituted from validated input by that shipped wrapper — never by author-side string concatenation. `url`/`headers`/`body` may contain `${env:*}`.
- `approval: never | always | once` → `never()/always()/once()` from `eve/tools/approval`.

MCP- or OpenAPI-backed "tools" are **not** authored here — they are `connections:`, matching eve's `<connection>__<tool>` model.

This honors house rule #7 ("all runtime lives in the eve package; no generated-code-at-runtime"): the generated module contains only a call into shipped eve code — it is authored-data-shaped, identical to what a human writes in `tools/*.ts`. Anything needing real bespoke TS uses `$ref`. (This deliberately rejects any speculative shell/http/const executor as declarative runtime — the most security-critical thing to *not* invent.)

### Precedence with the `agent/` directory (deterministic, loud)

1. Only `agent/` → existing behavior, untouched.
2. Only `<name>.agent` → render + discover; `agentId` = file basename without extension.
3. **Both present → hard error `DISCOVER_AMBIGUOUS_AGENT_SOURCE`.** The message names the two fixes: delete one, or set `overlay: true`.
4. `overlay: true` (opt-in) → discover the real `agent/` **first** (base manifest), then merge the rendered file tree: config scalars in `agent:` override; new slot keys are added; a rendered `logicalPath` that collides with a discovered file is a **hard error** (no silent shadowing); a non-empty body appends as `instructions/zz-overlay.md` last. This is the migration path: keep executable code in `agent/**`, lift declarative wiring into the file.

Multiple `.agent` files at one root → error; use `.agents`. A `.agents` file is mutually exclusive with a sibling `.agent` and an `agent/` directory (same hard error) **unless** the lower source is `$ref`'d *by* the fleet — that is intentional composition, not ambiguity. Root-source priority when disambiguating a lone repo: `.agents` > `.agent` > `agent/`.

The unanimously-flagged footgun in the naive "file is authoritative, directory backfills" precedence — silent data loss — is explicitly rejected. Directory content is only ever pulled in through the **explicit** `{ $ref: "./dir/", dir: true }` escape hatch or the loud `overlay: true` opt-in.

### The manifest mapping (acceptance contract)

Every format key must lower to a real manifest field via a real normalizer. This table is the acceptance contract for the implementation; "rendered path" is what the loader writes into the memory source, and the **real walker** then produces the `SourceRef`.

| Format key | Rendered memory path | Manifest field | Real normalizer / lowering | SourceRef |
|---|---|---|---|---|
| `apiVersion`,`kind`,`$schema` | (none) | — | version-gate + zod validate | — |
| `agent.*` (scalars, JSON) | `agent.ts` | `configModule` → `config.*` | `normalizeAgentDefinition`, `normalizeJsonSchemaDefinition` | `ModuleSourceRef(agent.ts)` |
| `agent.$ref`, `agent.model:{$ref}` | `agent.ts` (import/re-export) | `configModule` | `normalizeAgentDefinition` | `ModuleSourceRef` via `#export` |
| markdown **body** | `instructions.md` | `instructions[0]` | `discoverMarkdownSource` + `lowerInstructionsMarkdown` | `MarkdownSourceRef<InstructionsDefinition>` |
| `instructions:` string / `{$ref}` | `instructions/NN-*.{md,ts}` | `instructions[n]` | same lowerer / module | `MarkdownSourceRef` \| `ModuleSourceRef` |
| `tools.<k>` `{$ref[#x]}` | `tools/<k>.ts` | `tools[]` | `normalize-tool.ts`; name = `strip.replace(/^tools\//,"").replaceAll("/","-")` | `ModuleSourceRef(exportName=x)` |
| `tools.<k>` `{run.bash}` | `tools/<k>.ts` = `defineBashTool(...)` | `tools[]` | `normalize-tool.ts` | `ModuleSourceRef` |
| `tools.<k>` `{run.http}` | `tools/<k>.ts` wrapping shipped `webFetch` | `tools[]` | `normalize-tool.ts` | `ModuleSourceRef` |
| `skills.<k>` string / `{...,body}` | `skills/<k>.md` | `skills[]` | `discoverMarkdownSource` + `lowerSkillMarkdown`; name = `strip.replace(/^skills\//,"")` | `MarkdownSourceRef<SkillDefinition>` |
| `skills.<k>` `{$ref}` / `{$ref dir}` | `skills/<k>.{md,ts}` / `skills/<k>/` | `skills[]` | real skill discovery / `discoverSkills` | `MarkdownSourceRef` \| `ModuleSourceRef` \| `SkillPackageSourceRef` |
| `connections.<k>` `{$ref}` / inline | `connections/<k>.ts` | `connections[]` | `normalize-connection.ts` (protocol stamped; `vercelConnect` duck-typed) | `ConnectionSourceRef(connectionName=k)` |
| `channels.<k>` `{$ref}` / `{preset}` / `{disabled}` | `channels/<k>.ts` | `channels[]` | `normalize-channel.ts`; `CHANNEL_SLUG_PATTERN` | `ChannelSourceRef` |
| `schedules.<k>` `{cron,prompt}` / `{$ref}` | `schedules/<k>.md` / `.ts` | `schedules[]` | `lowerScheduleMarkdown` (`hasRun:false`) / module | `MarkdownSourceRef<ScheduleDefinition>` \| `ModuleSourceRef` |
| `sandbox.$ref` / `sandbox.workspace.<p>` | `sandbox/sandbox.ts` / `sandbox/workspace/<p>` | `sandbox` / `sandboxWorkspaces[]` | `normalize-sandbox.ts` / workspace discovery | `SandboxSourceRef` / `SandboxWorkspaceFolderSourceRef` |
| `hooks.<k>` / `lib.<k>` `{$ref}` | `hooks/<k>.ts` / `lib/<k>.ts` | `hooks[]` / `lib[]` | `normalize-hook.ts` / lib discovery | `ModuleSourceRef` / `LibSourceRef` |
| `subagents.<k>` inline / `{$ref .agent}` / `{$ref dir}` | `subagents/<k>/**` | `subagents[]` | recursive render → `discoverSubagents` → `compileSubagentGraph` | `LocalSubagentSourceRef(subagentId=k)` |
| `subagents.<k>` `{kind:"remote"}` | `subagents/<k>/agent.ts` | `subagents[]` → `remoteAgents` | `normalizeRemoteAgentDefinition` | `LocalSubagentSourceRef` (remote) |
| `${env:VAR}` anywhere | preserved verbatim | (unresolved) | not expanded; runtime reads `process.env` | — |
| **.agents** `root` | selects root member | `agentId` | — | — |
| **.agents** `connections` (+ member `"shared"`) | each member's `connections/` | each `connections[]` | as connections above | `ConnectionSourceRef`(s) |
| **.agents** `defaults` | merged under each member's `agent.ts` | each `configModule` | config merge (member wins) then `normalizeAgentDefinition` | — |
| **.agents** `agents.<k>` | one rendered member tree | its own manifest / nested manifest | member render + real discover | `AgentSourceManifest` / `LocalSubagentSourceRef` |
| **.agents** `graph.<parent>` edges | `subagents/<child>/` under parent | parent `subagents[]` | `compileSubagentGraph` → `subagents`/`subagentEdges`/`remoteAgents` | `LocalSubagentSourceRef` / remote node |

**Total new blast radius:** (1) recognition of a `*.agent`/`*.agents` file at **agent-root resolution** — the layer that defaults `agentRoot` to `${appRoot}/agent` (`compiler/compile-from-memory.ts`) and detects a project via `PROJECT_MARKER_FILE_NAMES` (`discover/filesystem.ts`); the extensions are *not* in `SUPPORTED_AUTHORED_MODULE_FILE_EXTENSIONS`, so a `.agent`/`.agents` file can never be `import()`ed — it is parsed as text, i.e. data; `classifyAgentRootEntry`/`AgentRootEntryKind` are **unchanged**; (2) one renderer (`discover/render-agent-file.ts`) producing a `MemoryProjectSource` and calling the existing `discoverAgent`; (3) one fleet renderer; (4) two zod schemas, from which the JSON Schemas are generated. **Zero** changes to `normalize-manifest.ts`, `compileAgentManifest`, or any `normalize-*.ts`.

### The published `$schema`

The `$schema` URL points at a JSON Schema **generated from the same zod schema the loader validates against** — one source of truth, no two-front drift. The loader warns when `$schema` major ≠ `apiVersion` major. Single-root is a hard error; the DAG delegation graph carries cycle/orphan diagnostics.

### CLI touchpoints

- **`eve init --single-file`** — scaffold one `.agent` at the app root instead of an `agent/` tree. The zero-to-agent path becomes a single readable file.
- **`eve agent eject <file>.agent` / `eve agents eject <fleet>.agents`** — write the rendered memory tree to disk as a real `agent/` directory (fleet: root at `agent/`, members under `agent/subagents/<id>/`, shared connections hoisted). This is the "outgrow the single file" button.
- **`eve agent fold agent/` / `eve agents fold agent/`** — the inverse: collapse a directory (or a root-with-subagents tree) into a `.agent`/`.agents` file, `$ref`-ing anything not losslessly declarative (bespoke TS tools/hooks/lib, interactive-auth connections, dynamic instructions). **`fold --strict`** refuses and lists exactly which entries block a full single-file fold, so the author sees precisely what must stay a `$ref` or a directory.
- **`eve pull <url>`** — fetch a shared `.agent`/`.agents` into the current project. Because the file is the portable unit, "pull an agent someone shared" is a first-class operation.

`eve dev`, `eve build`, `eve start`, and `eve info` require no format-specific code: they operate on the manifest, which is produced by the unmodified walker.

### Round-trip is provable

Because file and directory both flow through `discoverAgent` to the identical `AgentSourceManifest`, the CI gate is exact: for any `.agent`,

```
compile(discover(render(file)))  ===  compile(discover(eject(file)))   // byte-for-byte
```

`fold` then `eject` is the identity up to `$ref` externalization. This is a test, not a promise.

---

## Drawbacks

- **A second authoring surface.** Two ways to describe an agent means two things to document and keep in sync. Mitigated by the render approach: the file is *defined* as "the bytes that produce this directory," so there is one semantics, expressed twice.
- **Declarative subset is a subset.** Everything executable is a `$ref`. Authors of tool-heavy agents will `$ref` constantly, at which point the single file is mostly a manifest of pointers. That is by design — but it means the single file is not always dramatically smaller than the directory.
- **YAML in the frontmatter.** JSON Schemas, provider options, and HTTP tool bodies live as YAML, which is more forgiving to write and less forgiving to get subtly wrong (the Norway problem, tab sensitivity) than TypeScript with a type-checker behind it. The published `$schema` and `.strict()` validation are the guardrails.
- **Overlay and fold add surface area** to the discovery layer and the CLI. `overlay` in particular is a genuinely new merge semantics that must be tested against collision cases.
- **The `${env:*}` entropy guard is a heuristic at the edges.** It will occasionally nag on a legitimately high-entropy non-secret literal. The allowed-position list for compile-time-baked fields is exact; the secret-shape guard is best-effort and advisory.

---

## Rationale and alternatives

### Why frontmatter + markdown over pure JSON or TOML

This was the judged decision, and it turned on **idiomatic fit** and **learning curve**:

- **eve already authors this way.** Skills, instructions, and schedules are all YAML frontmatter + a markdown body, split with the vendored gray-matter. A `.agent` reuses the exact dependency and mental model contributors already have. Pure JSON or TOML would introduce a *third* serialization idiom into a framework whose entire prompt-authoring surface is markdown.
- **The body *is* the instructions.** The single most important field of an agent is its system prompt — prose. In a markdown-body format, that prose is the document, lowered by the real `lowerInstructionsMarkdown`. In pure JSON/TOML it becomes a giant quoted-and-escaped string, which is hostile to the primary thing authors edit. This alone is decisive: an agent is mostly a prompt, and a prompt wants to be markdown.
- **Lowest learning curve for maintainers.** Frontmatter + markdown lowers to the *same* `AgentSourceManifest` a directory walk produces, so a maintainer reading the loader sees familiar shapes, not a parallel construction. It kept the top spot on idiomatic fit and completeness precisely because it adds no new concept — it reuses gray-matter, reuses the lowering functions, reuses the walker.

Alternatives considered and rejected:

- **Pure JSON/TOML single file.** Rejected: escapes the prompt into a string literal, introduces a foreign idiom, and buys nothing the frontmatter form lacks (JSON is still available *inside* the frontmatter for schemas and provider options).
- **A zip/tar `.agent` bundle.** Rejected for the framework: a bundle is opaque, un-diffable, un-reviewable in a PR, and un-pasteable in a chat — it defeats the portability and shareability motivations. (It also collides with a desktop-app contract that defines `.agent`/`.agents` as zip bundles; see *Extension-collision note*.)
- **File-authoritative with directory backfill.** Rejected unanimously as a silent-data-loss footgun. Directory content enters only via the explicit `{ $ref: dir: true }` escape hatch or the loud `overlay: true` opt-in.
- **A new declarative tool runtime** (shell/http/const executors as first-class serialized tool kinds). Rejected as the most speculative, security-critical thing to invent. Instead the two inline tool shapes render modules that call *shipped* eve primitives (`defineBashTool`, `webFetch`), and everything else is a `$ref`.
- **Fabricating synthetic `SourceRef`s from the parsed file.** Rejected because it makes the compiler a second front and round-trip lossy. Superseded by rendering into a `MemoryProjectSource` and running the real `discoverAgent` — the finding that makes this whole proposal mergeable.

### Governance

New capabilities are **`$ref`-only until a declarative shape is designed.** When eve grows a slot this format does not yet model declaratively, that slot is reachable immediately via `$ref` and gains inline sugar only after a shape is proposed and reviewed. The format never blocks a framework feature; it only chooses when to add sugar for it.

---

## Prior art

- **eve's own skills / schedules / instructions** — YAML frontmatter + markdown body, gray-matter, path-derived identity. This RFC is that pattern lifted to the whole agent.
- **Kubernetes `apiVersion` / `kind`** — the discriminator + version-gate convention (`eve/v1`, `kind: Agent | Fleet`) is borrowed directly; `.agents` reads like a declarative fleet manifest for the same reasons a `Deployment` reads well.
- **GitHub Actions `.github/workflows/*.yml`** — a single declarative YAML file that composes reusable executable units by reference. `$ref`-to-module is the same "declarative wiring over executable primitives" split.
- **Rust RFC process (rust-lang/rfcs)** — the section structure of this document (guide-level then reference-level, drawbacks, rationale/alternatives, unresolved questions, future possibilities).
- **`Chart.yaml` / Helm** — a manifest that fans out into a rendered tree; here the tree is in memory and consumed by the real walker.
- **Static-site frontmatter (Astro, Hugo, Jekyll)** — the "frontmatter configures, body is content" convention that authors already know.

---

## Unresolved questions

- **Extension vs. app-root filename.** Is `.agent`/`.agents` the right grammar, or should the framework prefer `agent.md`/`agents.yaml` at the app root to sidestep any cross-product confusion? The recommendation is `.agent`/`.agents` (recognized at agent-root resolution, never module extensions, so they can never be `import()`ed). See the collision note below. **Maintainer call.**
- **Exact root-resolution insertion point.** The default agent root is `${appRoot}/agent` (verified `compiler/compile-from-memory.ts`); the cleanest place to intercept a single-file agent — CLI project detection, `compile-from-memory`, or a new `resolveAgentSource` — is a **maintainer call**.
- **`overlay` merge precision.** Is "config scalars override, new slots add, collisions error, body appends last" the complete and correct merge law, or are there slot-specific rules (e.g. instructions ordering) that need spelling out?
- **`fold` fidelity policy.** Should `fold` (non-strict) ever silently `$ref` an executable it cannot inline, or should it always require the author to opt into externalization? `--strict` is unambiguous; the default's ergonomics are open.
- **JSON Schema for tool input inside YAML.** eve accepts JSON Schema for tool input; is authoring it as YAML in the frontmatter ergonomic enough, or should inline tools accept a `$ref` to a `.ts` zod schema as the common path?
- **Entropy-guard tuning.** What is the false-positive tolerance for the secret-shape `superRefine`, and should it be downgradable to a warning per-project?
- **`eve pull` trust model.** Pulling a shared `.agent` executes nothing at pull time (it is data), but its `$ref`s point at modules that *will* run. What is the review/consent story for a pulled agent's referenced code?

---

## Future possibilities

- **A registry of shareable `.agent` / `.agents` files** — `eve pull <name>` from a curated index; the single-file format is the unit a registry can host, diff, and version.
- **`eve fold` as a refactoring aid** even for teams that stay on directories — collapse-to-review, expand-to-edit.
- **Declarative sugar for more slots** as shapes are designed (channels beyond the `preset`, richer schedule handlers) — always additive, always `$ref`-first until designed.
- **Inline evals** — an `evals:` block that renders into the fixture-owned eval layout, so a shared agent ships with its own smoke tests.
- **Fleet visualization** — because `.agents` carries an explicit delegation DAG, `eve info` could render the graph (root, edges, orphans, cycles) directly from the manifest.
- **Partial fold** — fold only the declarative slots of a large directory agent into a top-level `.agent` that `$ref`s the rest, as a documentation artifact.

---

## Appendix A — Grammar (EBNF-ish)

```
AgentFile   := Frontmatter Body
Frontmatter := "---" LF YamlMap LF "---"        ; parsed by gray-matter
Body        := MarkdownText                       ; == instructions.md (may be empty)

YamlMap.apiVersion := "eve/v1"
YamlMap.kind       := "Agent" | "Fleet"          ; "Agent" => .agent, "Fleet" => .agents
YamlMap.$schema?   := URL

AgentBlock  := { model?, reasoning?, modelContextWindowTokens?, modelOptions?,
                 limits?, compaction?, outputSchema?, experimental?, build?,
                 description? } | { $ref }         ; $ref is exclusive
Tool        := Ref | { description, run.bash } | { description, inputSchema?, approval?, run.http }
Skill       := String | { description?, license?, metadata?, files?, body } | Ref | RefDir
Connection  := Ref | InlineMcp | InlineOpenApi
Channel     := Ref | { disabled: true } | { preset, auth?, cors?, uploadPolicy? }
Schedule    := { cron, prompt } | Ref
Subagent    := AgentObjectRecursive | Ref | RefDir | Remote
Ref         := { $ref: "<path>[#<export>]" }
RefDir      := { $ref: "<dir>/", dir: true }
Remote      := { kind: "remote", url, path?, description, outputSchema?, auth?, headers? }
EnvToken    := "${env:" VAR ( ":-" DEFAULT )? "}"
```

Slug patterns (verified against eve 0.19.0), enforced by the real walker over the rendered tree:

```
TOOL_SLUG_PATTERN       = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/
CONNECTION_SLUG_PATTERN = /^[a-z][a-z0-9-]{0,63}$/
CHANNEL_SLUG_PATTERN    = /^(\.?[a-z][a-z0-9-]{0,63}|\[[a-zA-Z][a-zA-Z0-9_]{0,63}\])$/
HOOK_SLUG_PATTERN       = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/
```

## Appendix B — Extension-collision note

During the design pass, two reviewers speculated about a possible `specs/001-agents-desktop/contracts/agents-folder-format.md` contract defining `.agent`/`.agents` as **zip bundles**. **This was checked directly against `vercel/eve` @ HEAD (2,421-path tree): there is no `specs/` directory, no `agents-folder-format`, and no existing `*.agent`/`*.agents` path anywhere in the framework repo** (see [`VERIFICATION.md`](../VERIFICATION.md), row 12) — so there is no collision. This RFC targets the eve **framework's discovery layer**, where `.agent`/`.agents` are recognized at agent-root resolution (never module extensions, never `import()`ed — they are text/data). If maintainers still prefer to avoid any cross-product confusion, the fallback names are **`agent.md` / `agents.yaml`** at the app root — but `.agent` / `.agents` is the recommendation for the framework.

## Appendix C — Contribution checklist (for the implementing PR)

- Apache-2.0; every commit carries `Signed-off-by: HKTITAN <harshitkhemani@gmail.com>` **and** a GitHub-verified cryptographic signature (sign-off alone is insufficient).
- A `.changeset/*.md` entry (`"eve": minor` — this is a public API surface addition):

  ```
  ---
  "eve": minor
  ---

  feat(eve): add single-file `.agent` and `.agents` discovery formats that render into an
  in-memory `agent/` tree and run the existing `discoverAgent`, with `eve init --single-file`,
  `eve agent eject`/`fold`, and `eve pull`.
  ```
- Linked issue; passes `pnpm lint`, `pnpm typecheck`, `pnpm test`.
- Tests: unit (renderer → memory tree), integration (render → real `discoverAgent` → manifest equality vs. directory fixture), scenario (`ScenarioAppDescriptor`, inline — no committed fixture trees), plus the byte-for-byte round-trip CI gate.
- Framework name styled lowercase `eve` throughout.