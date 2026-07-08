# eve `.agent` and `.agents` File Formats — Normative Specification

- **Status:** Draft (pre-1.0)
- **Spec version:** 1
- **`apiVersion`:** `eve/v1`
- **Targets:** the eve framework discovery layer (verified against installed eve `0.19.0`)
- **Discovery manifest:** `eve-agent-discovery-manifest`, version `12`
- **Compiled manifest:** `eve-agent-compiled-manifest`, version `33`

---

## Abstract

This document specifies two new source formats for the [eve](https://www.npmjs.com/package/eve) agent framework:

- **`.agent`** — a single, self-contained, portable file that describes one complete eve agent. It is a [gray-matter](https://www.npmjs.com/package/gray-matter) document: a block of YAML frontmatter (declarative configuration and capability wiring) followed by a markdown body that *is* the agent's `instructions.md`.
- **`.agents`** — a single YAML file that describes a *fleet*: one root agent plus named members that participate as local subagents and/or remote peers, with a shared delegation graph and shared connections.

Both formats are pure authoring surfaces over eve's existing directory-based agent model. They introduce **no new runtime**. A `.agent` or `.agents` file is never parsed into fabricated source references. Instead the loader **renders** the file into an in-memory `agent/` directory tree and runs the real, unmodified `discoverAgent` over it via eve's `ProjectSource` abstraction. Consequently every property that holds for a hand-authored `agent/` directory — path-derived identity, markdown lowering, slug validation, subagent recursion, slot-collision detection, and manifest assembly — holds for a `.agent`/`.agents` file **by construction, not by assertion**. The resulting `AgentSourceManifest` is byte-identical to the equivalent directory's, and `compileAgentManifest` is untouched.

---

## 1. Motivation

### 1.1 Single-file, portable, shareable agents

eve today authors an agent as a directory tree (`agent/agent.ts`, `agent/instructions.md`, `agent/tools/*.ts`, and so on). That tree is the right shape for a codebase, but it is a poor unit of *transport*. A directory cannot be pasted into a chat, attached to an issue, checked into a gist, emailed, or dropped into a prompt as a single reviewable artifact. Authors who want to share "an agent" must share a folder, its layout conventions, and (often) a build step.

A `.agent` file collapses the common case — an agent whose configuration is declarative and whose only executable surface is a handful of tools or connections — into **one human-readable file**. The frontmatter carries the wiring; the markdown body carries the instructions, exactly the way eve authors already write `instructions.md` and skills. Anything that genuinely requires bespoke TypeScript is referenced by relative path (`$ref`), so the file degrades gracefully from "fully inline and self-contained" to "a thin manifest that points at code beside it".

### 1.2 Multi-agent fleets

Real deployments are increasingly multi-agent: a router that delegates to specialists, a supervisor with a fan-out of workers, a mesh of local and remote peers. eve already supports this via `agent/subagents/<id>/…` and remote agent configs, but the *topology* is implicit in the directory layout and scattered across many `agent.ts` files. There is no single place to read "who delegates to whom", to pin one model across the fleet, or to declare a connection once and share it.

A `.agents` file makes the fleet a first-class, single-file artifact: a `root`, a map of members, one `connections` block shared across members, and an explicit `graph` describing the delegation DAG. It compiles down to exactly the recursive `LocalSubagentSourceRef` structure eve's `compileSubagentGraph` already flattens into `subagents`, `subagentEdges`, and `remoteAgents` — so it, too, introduces no new graph runtime.

### 1.3 Design constraints inherited from eve

This specification is bound by eve's house rules. The most load-bearing:

- **Identity derives from filesystem path, never from a `name` field.** No format key in this spec introduces a `name`. Identity comes from the file basename, the map key, or the rendered logical path.
- **All runtime lives in the eve package; no generated code implements runtime behavior.** The two sanctioned inline tool shapes (§7.2) render a module that *only calls into shipped eve runtime*; they never emit author-supplied logic.
- **Pre-1.0 prefers correctness over backwards compatibility.** Unknown `apiVersion` majors are a hard error with no fallback.
- **`inline` anything eve can serialize into the manifest; `$ref` anything eve re-imports at runtime.** This single law (§4) decides every inline-vs-reference question in the spec.

---

## 2. Terminology

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **MAY**, and **OPTIONAL** in this document are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119) and [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174) when, and only when, they appear in all capitals.

| Term | Definition |
|---|---|
| **eve** | The framework this spec targets. Always lowercase, including at the start of a sentence where style permits. |
| **agent root** | The directory eve's `discoverAgent` walks (conventionally `agent/`). For a rendered file it is a synthetic in-memory root. |
| **app root** | The application root (`appRoot`), the parent scope within which the agent root and `$ref` targets resolve. |
| **`.agent` file** | A single UTF-8 gray-matter document (`kind: Agent`) describing one agent. |
| **`.agents` file** | A single UTF-8 YAML document (`kind: Fleet`) describing a fleet. |
| **the loader** | The new discovery-layer code that classifies, validates, and renders a `.agent`/`.agents` file and invokes the real `discoverAgent`. |
| **render / rendering** | The loader's act of materializing frontmatter into an in-memory directory tree (a `MemoryProjectSource`). |
| **`ProjectSource`** | eve's abstraction over the filesystem that all `discover/**` reads go through. Two implementations ship: `DiskProjectSource` and `MemoryProjectSource`. |
| **`MemoryProjectSource`** | An in-memory `ProjectSource` created by `createMemoryProjectSource({ files, directories })`. Parents of every file are auto-registered as directories; `directories` registers additional empty directories. |
| **`AgentSourceManifest`** | The discovery-phase output (`kind: eve-agent-discovery-manifest`, version `12`). |
| **`CompiledAgentManifest`** | The compile-phase output (`kind: eve-agent-compiled-manifest`, version `33`). |
| **`SourceRef`** | A typed reference produced by discovery (`ModuleSourceRef`, `MarkdownSourceRef<Def>`, `ConnectionSourceRef`, etc.). |
| **logical path** | An agent-root-relative, forward-slash path that identifies a source and derives its `sourceId`. |
| **slot** | A named directory in the eve grammar (`tools/`, `skills/`, `connections/`, `channels/`, `schedules/`, `hooks/`, `lib/`, `sandbox/`, `subagents/`, `instructions/`). |
| **`$ref`** | The universal reference primitive `{ $ref: "<path>[#<export>]" }` (§4.3). |
| **declarative value** | A value eve serializes into the manifest verbatim (a model string, a number, a JSON object). |
| **executable value** | A value eve re-imports at runtime (a `LanguageModel` object, a tool `execute`, an auth callback). |
| **member** | A named participant in a fleet (`agents.<key>` in a `.agents` file). |
| **delegation graph** | The DAG describing which members delegate to which, rooted at the fleet's `root`. |

---

## 3. Model of operation (the load-bearing decision)

> This section is normative and governs every other section. Where a later section appears to describe behavior directly, that behavior is the *observable consequence* of the mechanism defined here.

A `.agent`/`.agents` file **MUST NOT** be parsed into fabricated `SourceRef` values or synthetic logical paths. Instead the loader **MUST**:

1. **Render** the file into an in-memory directory tree — a `Record<absolutePath, string>` of file contents plus a list of empty directories.
2. Construct a `MemoryProjectSource` from that tree with `createMemoryProjectSource({ files, directories })`.
3. Invoke the **real, unmodified** `discoverAgent({ agentRoot, appRoot, source })` with that source.
4. Return `result.manifest`, which flows unchanged into `compileAgentManifest`.

Everything downstream of the render step is genuine directory-walker code. The following are therefore true **by construction**:

- **Identity** is path-derived by the same code as a real directory (`createPathDerivedSourceId`, `stripLogicalPathExtension`, the slug patterns).
- **Markdown lowering** (`lowerInstructionsMarkdown`, `lowerSkillMarkdown`, `lowerScheduleMarkdown`) runs at discovery time on rendered files.
- **Slug validation**, **slot collision detection**, and **subagent recursion** are the genuine walker's diagnostics.
- The emitted `AgentSourceManifest` (`kind: eve-agent-discovery-manifest`, version `12`) is **byte-identical** to the manifest the equivalent directory would produce.
- `compileAgentManifest` (→ version `33`) is **untouched**; `.agent`/`.agents` files require **zero** changes to `normalize-manifest.ts` or any `normalize-*.ts`.

This is verified feasible against installed eve `0.19.0`. The `ProjectSource` interface and both factory functions ship in `discover/project-source.js`:

```ts
export interface ProjectSource {
  readonly kind: "disk" | "memory";
  readDirectory(directoryPath: string): Promise<readonly ProjectSourceEntry[]>;
  readTextFile(filePath: string): Promise<string>;
  stat(targetPath: string): Promise<ProjectSourceEntryKind>;
}

export declare function createDiskProjectSource(): ProjectSource;
export declare function createMemoryProjectSource(input: MemoryProjectSourceInput): ProjectSource;
```

`MemoryProjectSourceInput` auto-registers every parent of every file as a directory, and exposes an explicit `directories: readonly string[]` field for empty folders — which the loader uses to render empty-slot escape hatches (§8, §11.4).

### 3.1 Total new-code surface (informative)

For maintainers, the entire blast radius of this spec is:

1. Recognition of a `*.agent` / `*.agents` file at **agent-root resolution** — the layer that today defaults `agentRoot` to `${appRoot}/agent` (verified: `compiler/compile-from-memory.ts` — `agentRoot = input.agentRoot ?? \`${appRoot}/agent\``) and detects a project via `PROJECT_MARKER_FILE_NAMES = ["package.json","vercel.json"]` (`discover/filesystem.ts`). `classifyAgentRootEntry` / `AgentRootEntryKind` classify entries *inside* an agent root and are **unchanged**; the rendered in-memory tree produces exactly the entries they already recognize.
2. One renderer module (e.g. `discover/render-agent-file.ts`) that produces a `MemoryProjectSource` and calls the existing `discoverAgent`.
3. One fleet renderer (e.g. `discover/render-fleet-file.ts`).
4. Two zod schemas (from which the published JSON Schemas are generated).

There **MUST** be **zero** changes to `normalize-manifest.ts`, `compileAgentManifest`, `compileSubagentGraph`, or any `normalize-*.ts`. (See [`VERIFICATION.md`](./VERIFICATION.md) for the source evidence behind these claims.)

---

## 4. Foundational rules

### 4.1 Encoding (both formats)

- A `.agent`/`.agents` file **MUST** be UTF-8.
- Line endings **MUST** be normalized to LF before parsing. A conforming loader **MUST** normalize CRLF and CR to LF prior to gray-matter/YAML parsing so that rendered logical content is platform-independent.
- The extensions `.agent` and `.agents` are recognized at **agent-root resolution** (where a single-file agent stands in for the `agent/` directory), **not** as `AgentRootEntryKind` entries inside a root. They **MUST NOT** be added to `SUPPORTED_AUTHORED_MODULE_FILE_EXTENSIONS`. Because they are not module extensions, they can never be `import()`ed — they are parsed as text (gray-matter/YAML) and are therefore data.

### 4.2 The executable-vs-declarative law (the single deciding rule)

> **Inline any value eve can serialize into the manifest. `$ref` any value eve re-imports at runtime.**

A conforming author and a conforming loader **MUST** apply this law to resolve every inline-vs-reference question:

- **Inline-legal (declarative):** model *strings*, `reasoning`, numeric limits, compaction scalars, JSON `providerOptions`, JSON `outputSchema`, connection `url`/`spec`/`baseUrl`/`description`/`approval`, `{ cron, prompt }` schedules, declarative auth shapes, and skill markdown.
- **`$ref`-only (executable):** `LanguageModel` *objects*, tool `execute`, connection auth callbacks, channel route handlers, schedule `run` handlers, sandbox hooks, and everything under `hooks/` and `lib/`.

There is exactly **one** sanctioned exception: the two inline tool shapes of §7.2, which render a module that *only calls* shipped eve runtime (`defineBashTool`, `webFetch`) and never carry author-supplied logic. Anything requiring bespoke TypeScript **MUST** use `$ref`.

**Governance rule (normative).** A new eve capability is **`$ref`-only** until a declarative shape for it is explicitly designed and added to this spec. Loaders **MUST NOT** invent an inline shape for a capability not enumerated here.

### 4.3 The `$ref` primitive (universal)

`$ref` is the one sanctioned way to inject a runtime symbol into an otherwise-declarative field.

```yaml
{ $ref: "<posix-relative-path>[#<exportName>]" }
```

- The path **MUST** be POSIX-relative (forward slashes) and is resolved relative to the `.agent`/`.agents` file's directory.
- A path whose `..` segments escape above `appRoot` **MUST** be rejected.
- Resolution by target kind:
  - `.ts` / `.js` / `.cts` / `.mts` / `.cjs` / `.mjs` → a `ModuleSourceRef`. An `#exportName` fragment maps to `ModuleSourceRef.exportName`; its absence means the default export.
  - `.md` → markdown lowering appropriate to the slot.
  - `.json` → read and inlined as data.
  - `{ $ref: "<dir>/", dir: true }` → the real directory walker rooted at the referenced directory (the **directory escape hatch**).
- For a `$ref`/`RefDir` the loader **MUST NOT** copy bytes into the memory tree. It **MUST** register the real on-disk path so the `MemoryProjectSource` delegates that read to disk. The rendered source is therefore a mixed memory+disk source.
- The `dir: true` escape hatch is the **only** way to attach an existing on-disk directory to a slot. A loader **MUST NOT** implicitly backfill a slot from a sibling directory; silent directory shadowing is forbidden (§11).

### 4.4 Secrets and environment tokens

- The tokens `${env:VAR}` and `${env:VAR:-default}` **MAY** appear in **any string value** in either format.
- Env tokens **MUST NOT** be expanded at discovery or compile time. Expanding them would bake secrets into the manifest. They **MUST** be recorded verbatim and resolved at runtime from `process.env`.
- A conforming loader **MUST** run a zod `superRefine` (or equivalent) that **rejects high-entropy, secret-shaped literals** in `auth`, `token`, `headers`, and `url` value positions, and directs the author to use `${env:*}`.
- Env tokens **MUST NOT** appear in any field the compiler bakes as a **literal** — for example `experimental.workflow.world` and `build.externalDependencies`. This **MUST** be enforced by an explicit allowed-position list, not a heuristic. A token in a forbidden position is a hard error.

Example:

```yaml
connections:
  linear:
    protocol: mcp
    url: "https://mcp.linear.app/sse"
    description: "Linear issue tracker."
    auth:
      app:
        token: "${env:LINEAR_TOKEN}"
```

### 4.5 Versioning discriminators (both formats)

Every `.agent`/`.agents` file **MUST** carry these top-level keys:

| Key | Type | Required | Default | Rule |
|---|---|---|---|---|
| `apiVersion` | const `"eve/v1"` | **YES** | — | Discriminator and hard version gate. An unknown **major** is a hard error (pre-1.0: no fallback). |
| `kind` | const `"Agent"` \| const `"Fleet"` | **YES** | — | Routes the loader. `"Agent"` ⇒ `.agent`; `"Fleet"` ⇒ `.agents`. |
| `$schema` | string (URL) | no | — | Points at the published JSON Schema. The loader **SHOULD** warn if the `$schema` major differs from the `apiVersion` major. |

The published JSON Schema **MUST** be generated from the *same* zod schema the loader validates against (single source of truth). This eliminates two-front drift between the schema authors read and the schema the loader enforces.

---

## 5. The `.agent` format

### 5.1 Structure

A `.agent` file is a gray-matter document split by the vendored `eve/.../compiled/gray-matter` — the same dependency skills, schedules, and instructions already use:

```
---
<YAML frontmatter>
---
<markdown body>
```

`matter(raw)` yields `{ data, content }`:

- `data` is the declarative configuration and capability blocks (§5.2–§5.11).
- `content` is the agent's `instructions.md`, rendered **verbatim** into the memory tree as `<agentRoot>/instructions.md` (§5.4).

The frontmatter zod schema **MUST** be `.strict()`: unknown keys — including any `name` key — **MUST** be rejected. Identity is path-derived.

A minimal complete `.agent`:

```markdown
---
apiVersion: eve/v1
kind: Agent
agent:
  model: "anthropic/claude-opus-4.8"
---
You are a helpful assistant. Answer concisely and cite sources when relevant.
```

### 5.2 The `agent:` config block

The `agent:` block is the declarative subset of `PublicAgentDefinition`. When present, it renders `<agentRoot>/agent.ts` as `export default defineAgent({ … })`. Only JSON-serializable fields are inline-legal; executable fields use `$ref`. Types and defaults match `defineAgent`.

| Key | Type | Required | Default | Maps to | Notes |
|---|---|---|---|---|---|
| `agent.model` | string \| `{ $ref }` | no | `"anthropic/claude-sonnet-5"` (when `agent.ts` is omitted entirely) | `model` | Gateway id (e.g. `"anthropic/claude-opus-4.8"`). A `LanguageModel` **object** is executable ⇒ use `{ $ref: "./lib/model.ts#opus" }`. If an `agent:` block is present, `model` follows `defineAgent`'s rule (required as a string or `$ref`). |
| `agent.reasoning` | enum | no | provider default | `reasoning` | `provider-default` \| `none` \| `minimal` \| `low` \| `medium` \| `high` \| `xhigh`. |
| `agent.modelContextWindowTokens` | number | no | (gateway lookup) | `modelContextWindowTokens` | Escape hatch for unlisted models. |
| `agent.modelOptions.providerOptions.<provider>` | JSON object | no | — | `modelOptions.providerOptions` | Pure JSON, therefore inline-legal even though authored-in-TS in eve. Keyed by provider (`"openai"`, `"anthropic"`). |
| `agent.limits.maxSubagentDepth` | number | no | `3` | `limits.maxSubagentDepth` | |
| `agent.limits.maxSubagents` | number | no | `100` | `limits.maxSubagents` | |
| `agent.limits.maxInputTokensPerSession` | number | no | `40_000_000` root / `5_000_000` subagent | `limits.maxInputTokensPerSession` | |
| `agent.limits.maxOutputTokensPerSession` | number | no | unset | `limits.maxOutputTokensPerSession` | |
| `agent.compaction.thresholdPercent` | number (0.0–1.0) | no | `0.9` | `compaction.thresholdPercent` | |
| `agent.compaction.model` | string \| `{ $ref }` | no | primary model | `compaction.model` | String inline; a `LanguageModel` object uses `$ref`. |
| `agent.compaction.modelContextWindowTokens` | number | no | (gateway lookup) | `compaction.modelContextWindowTokens` | |
| `agent.outputSchema` | JSON Schema object \| `{ $ref }` | no | — | `outputSchema` | Normalized via `normalizeJsonSchemaDefinition`. A `StandardSchema` symbol uses `{ $ref: "./x.ts#schema" }`. |
| `agent.experimental.workflow.world` | string | no | unset | `experimental.workflow.world` | npm package name. `${env:*}` is **forbidden** here (compile-time literal). |
| `agent.build.externalDependencies` | string[] | no | — | `build.externalDependencies` | `${env:*}` is **forbidden** here (compile-time literal). |
| `agent.description` | string | no (root) / **YES** (subagent) | — | `description` | Informational at the root; **REQUIRED** when the file is used as a subagent (§5.10). |
| `agent.$ref` | string | no | — | whole `configModule` | **Mutually exclusive** with every other `agent.*` key. Renders `agent.ts` as a re-export of the referenced module. Full escape hatch for any executable config. |

Rules:

- There is **no** `name` key anywhere in `agent:`. The `.strict()` schema rejects it.
- If `agent:` is omitted entirely, **no** `agent.ts` is rendered and eve applies its normal default (`anthropic/claude-sonnet-5`).
- `agent.$ref` **MUST NOT** coexist with any other `agent.*` key.

Example config block:

```yaml
agent:
  model: "anthropic/claude-opus-4.8"
  reasoning: high
  limits:
    maxInputTokensPerSession: 200000
    maxOutputTokensPerSession: 20000
  compaction:
    thresholdPercent: 0.75
  modelOptions:
    providerOptions:
      openai:
        reasoningEffort: high
        reasoningSummary: auto
```

Example with an executable model object:

```yaml
agent:
  model: { $ref: "./lib/model.ts#opus" }
```

### 5.3 The instructions body

- The markdown **body** is the primary instructions and is rendered as `<agentRoot>/instructions.md`, then lowered by the real `lowerInstructionsMarkdown`.
- If the body is empty **and** an `instructions:` key is absent, the loader **MUST** surface the *same* `DISCOVER_REQUIRED_INSTRUCTIONS_MISSING` error the directory form emits.

### 5.4 `instructions:` (optional composition)

The optional `instructions:` key composes exactly like eve's flat-file-then-directory rule: the body renders first, then `instructions:` entries render into `<agentRoot>/instructions/NN-*.…` in array order (the loader assigns a zero-padded ordinal prefix so alphabetical directory ordering matches array order).

Each entry is one of:

- a **string** — inline extra markdown → `instructions/NN-*.md`.
- `{ $ref: "./x.md" }` — a markdown module → `instructions/NN-*.md`.
- `{ $ref: "./x.ts" }` — a `defineInstructions` / `defineDynamic` module → `instructions/NN-*.ts`.

```yaml
instructions:
  - "Additional house style: prefer active voice."
  - { $ref: "./instructions/tenant-context.ts" }
```

### 5.5 `tools:` (map keyed by tool name)

Tools are **always** modules in eve. `tools:` is a map; the tool's identity comes from the **key**, never a `name` field. Each key `<k>` **MUST** match `TOOL_SLUG_PATTERN` = `/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/`. Subdirectory keys are allowed (e.g. `billing/refund`); the rendered module is `<agentRoot>/tools/<k>.ts`, and the real compiler names it:

```
stripLogicalPathExtension(logicalPath).replace(/^tools\//, "").replaceAll("/", "-")
```

so `billing/refund` becomes tool name `billing-refund`.

#### 5.5.1 `$ref` tool (full-power bespoke TS)

```yaml
tools:
  refund:
    $ref: "./tools/refund.ts"
  lookup:
    $ref: "./tools/customer.ts#lookup"     # #named → ModuleSourceRef.exportName
```

The rendered module re-exports the referenced `defineTool`.

#### 5.5.2 Inline declarative tools (the only non-`$ref` tool shapes)

Each inline shape renders a `.ts` module that wraps a primitive eve **already ships** (verified in `eve/tools` and `eve/tools/defaults`), so no new runtime is introduced and the "all runtime lives in eve" rule holds. The generated module contains only a call into shipped eve code — it is authored-data-shaped, identical to what a human writes in `tools/*.ts`.

**`run.bash`** → renders `export default defineBashTool({ description })` (a sandbox shell tool):

```yaml
tools:
  shell:
    description: "Run a shell command in the sandbox."
    run:
      bash: true
```

**`run.http`** → renders a `defineTool` whose `execute` is a thin, fixed wrapper over the shipped `webFetch` `ToolDefinition`. `{{input.*}}` placeholders are substituted from **validated** input by that shipped wrapper (never author-side string concatenation). `url`, `headers`, and `body` **MAY** contain `${env:*}`. `inputSchema` is authored as **JSON Schema** (eve accepts JSON Schema for tool input):

```yaml
tools:
  create_ticket:
    description: "Open a support ticket."
    approval: always
    inputSchema:
      type: object
      properties:
        subject: { type: string }
        body: { type: string }
      required: [subject, body]
    run:
      http:
        method: POST
        url: "https://api.example.com/tickets"
        headers:
          Authorization: "Bearer ${env:SUPPORT_TOKEN}"
        body:
          subject: "{{input.subject}}"
          description: "{{input.body}}"
        expect: json
```

The `approval` enum is `never` \| `always` \| `once`, rendered as `never()` / `always()` / `once()` from `eve/tools/approval`.

MCP-backed and OpenAPI-backed "tools" **MUST NOT** be authored under `tools:`. They are `connections:` (§5.7), matching eve's model where connection tools are named `<connection>__<tool>`.

### 5.6 `skills:` (map keyed by skill name)

Skills are markdown-native, so inline is first-class. `skills:` is a map; the rendered path is `<agentRoot>/skills/<k>.md` (or `.ts`). The real name rule is:

```
stripLogicalPathExtension(logicalPath).replace(/^skills\//, "")
```

Value forms:

- **string** — the skill markdown *body* (frontmatter-less), lowered by the real `lowerSkillMarkdown`:

  ```yaml
  skills:
    get-weather: |
      When the user asks about weather, temperature, or forecast conditions,
      call the `get_weather` tool before answering.
  ```

- **object** `{ description?, license?, metadata?, files?, body }` — assembled into a synthetic `skills/<k>.md` (frontmatter + body) and lowered identically. A conflicting `name` **MUST** be rejected (path-derived identity):

  ```yaml
  skills:
    summarize:
      description: "How to produce an executive summary."
      metadata: { audience: exec }
      body: |
        Lead with the decision. Three bullets of evidence. One risk.
  ```

- `{ $ref: "./skills/x.md" }` — markdown skill.
- `{ $ref: "./skills/x.ts" }` — a `defineSkill` module.
- `{ $ref: "./skills/x/", dir: true }` — a skill **package** directory → the real `discoverSkills` package path → a `SkillPackageSourceRef` (with `skillId`, `skillFilePath`, `rootPath`, `assetsPath`, `referencesPath`, `scriptsPath`).

### 5.7 `connections:` (map keyed by connection name)

`connections:` is a map; each key **MUST** match `CONNECTION_SLUG_PATTERN` = `/^[a-z][a-z0-9-]{0,63}$/`. The rendered module is `<agentRoot>/connections/<k>.ts`, and `ConnectionSourceRef.connectionName` equals the key. The rendered module calls `defineMcpClientConnection` / `defineOpenAPIConnection` from `eve/connections`; the protocol is stamped as the real normalizer expects, and `vercelConnect` is detected structurally by the compiler's existing `auth.vercelConnect.connector` duck-type.

Value forms:

- **`$ref`** — re-exports the whole module. This is **REQUIRED** for interactive OAuth, `defineInteractiveAuthorization`, and per-caller callback auth or headers (all executable):

  ```yaml
  connections:
    linear:
      $ref: "./connections/linear.ts"
  ```

- **Inline MCP** — `{ protocol?: "mcp", url, description, principalType?, approval?, tools?, headers?, auth? }`:

  ```yaml
  connections:
    warehouse:
      protocol: mcp
      url: "https://mcp.internal.example/warehouse"
      description: "Read-only warehouse MCP."
      principalType: app
      auth:
        app:
          token: "${env:WAREHOUSE_TOKEN}"
  ```

- **Inline OpenAPI** — `{ protocol: "openapi", spec, baseUrl, description, operations?, approval?, headers?, auth? }`:

  ```yaml
  connections:
    billing:
      protocol: openapi
      spec: "https://api.example.com/openapi.json"
      baseUrl: "https://api.example.com"
      description: "Billing API."
      operations: { allow: ["listInvoices", "getInvoice"] }
  ```

Inline `auth` **MUST** be limited to declarative strategies. A loader **MUST** reject anything else and direct the author to `$ref`. The permitted inline shapes are exactly:

```yaml
auth: { app: { token: "${env:X}" } }
auth: { user: { token: "${env:X}" } }
auth: { vercelConnect: { connector: "linear/myagent" } }
```

Secrets **MUST** be supplied only via `${env:*}` (§4.4).

### 5.8 `channels:` (root-only)

`channels:` is root-only. Each key **MUST** match `CHANNEL_SLUG_PATTERN` = `/^(\.?[a-z][a-z0-9-]{0,63}|\[[a-zA-Z][a-zA-Z0-9_]{0,63}\])$/`. The rendered path is `<agentRoot>/channels/<k>.ts`. Channels are executable, so the value forms are:

- **`$ref`** — `{ $ref: "./channels/slack.ts" }` — re-export the whole channel module.
- **Disable** — `{ disabled: true }` — renders `export default disableRoute()`.
- **Declarative preset** — `{ preset: "eve", auth?: (…), cors?, uploadPolicy? }` — renders `eveChannel({ … })` from `eve/channels/eve` with named built-in auth policies. `auth` entries are drawn from the built-in set (`authjsSession`, `vercelOidc`, `localDev`). Custom auth callbacks **MUST** use `$ref`.

```yaml
channels:
  eve:
    preset: eve
    auth: [authjsSession, vercelOidc, localDev]
  slack:
    $ref: "./channels/slack.ts"
```

### 5.9 `schedules:` (root-only)

`schedules:` is root-only; keys keep `/` (path-derived). The rendered path is `<agentRoot>/schedules/<k>.md` or `.ts`.

- `{ cron, prompt }` → a markdown schedule (`cron:` frontmatter + prompt body) via the real `lowerScheduleMarkdown`, `hasRun: false`:

  ```yaml
  schedules:
    daily-standup:
      cron: "0 9 * * 1-5"
      prompt: "Post the daily standup summary."
  ```

- `{ $ref: "./schedules/x.ts" }` → a `defineSchedule` module (which **MAY** carry a `run` handler).

A subagent that declares `schedules:` **MUST** trigger the real `invalid-schedules-directory` diagnostic (schedules are root-only).

### 5.10 `subagents:` (map keyed by subagent id)

`subagents:` is a map; each key is the subagent id (path-derived; no `name` field). Each is rendered recursively under `<agentRoot>/subagents/<k>/…`. Value forms:

- **Inline `.agent`-shaped object** (recursive). It **MUST** provide `agent.description`. It **MUST NOT** declare `channels:` or `schedules:` (zod-forbidden, matching `classifyLocalSubagentEntry`):

  ```yaml
  subagents:
    researcher:
      agent:
        description: "Deep-dives a topic and returns cited findings."
        model: "anthropic/claude-opus-4.8"
      instructions:
        - "Return findings as a bulleted list with a source per bullet."
      tools:
        search:
          description: "Web search."
          run: { http: { method: GET, url: "https://api.example.com/search?q={{input.q}}" } }
  ```

- `{ $ref: "./subagents/x.agent" }` — an external single-file subagent.
- `{ $ref: "./subagents/x/", dir: true }` — an existing subagent directory (real `discoverSubagents`).
- **Remote** — `{ kind: "remote", url, path?, description, outputSchema?, auth?, headers? }` — renders the remote config module (real `normalizeRemoteAgentDefinition`). A remote subagent **MUST NOT** carry local slots.

  ```yaml
  subagents:
    pricing:
      kind: remote
      url: "https://pricing.example.com"
      description: "Remote pricing service."
      auth: { app: { token: "${env:PRICING_TOKEN}" } }
  ```

Nested subagents produce real `LocalSubagentSourceRef` entries; the real `compileSubagentGraph` flattens them into `subagents` / `subagentEdges`.

### 5.11 `sandbox:`, `hooks:`, `lib:`

**`sandbox:`** (root-only, single). `{ $ref: "./sandbox.ts" }` renders `<agentRoot>/sandbox/sandbox.ts` (a `SandboxSourceRef`). An optional `workspace: { "<path>": "<contents>", … }` renders files under `<agentRoot>/sandbox/workspace/**` (real `SandboxWorkspaceFolderSourceRef`). Workspace contents **MAY** contain `${env:*}`, resolved at mount time.

```yaml
sandbox:
  $ref: "./sandbox.ts"
  workspace:
    "seed/config.json": |
      { "apiBase": "https://api.example.com" }
```

**`hooks:`** and **`lib:`** are executable-only. Each key value **MUST** be a `$ref`, rendering `<agentRoot>/hooks/<k>.ts` / `<agentRoot>/lib/<k>.ts`. There is **no** inline form.

```yaml
hooks:
  audit:
    $ref: "./hooks/audit.ts"
lib:
  format:
    $ref: "./lib/format.ts"
```

### 5.12 Complete `.agent` example

```markdown
---
apiVersion: eve/v1
kind: Agent
$schema: "https://eve.dev/schema/agent/v1.json"
agent:
  model: "anthropic/claude-opus-4.8"
  reasoning: high
  description: "Customer support triage agent."
  limits:
    maxInputTokensPerSession: 200000
tools:
  refund:
    $ref: "./tools/refund.ts"
  lookup_order:
    description: "Look up an order by id."
    inputSchema:
      type: object
      properties:
        orderId: { type: string }
      required: [orderId]
    run:
      http:
        method: GET
        url: "https://api.shop.example/orders/{{input.orderId}}"
        headers:
          Authorization: "Bearer ${env:SHOP_TOKEN}"
        expect: json
skills:
  refund-policy: |
    Refunds are allowed within 30 days for unused items. Always confirm the
    order id with `lookup_order` before calling `refund`.
connections:
  zendesk:
    protocol: openapi
    spec: "https://api.zendesk.example/openapi.json"
    baseUrl: "https://api.zendesk.example"
    description: "Zendesk ticketing."
    auth:
      app:
        token: "${env:ZENDESK_TOKEN}"
channels:
  eve:
    preset: eve
    auth: [authjsSession, localDev]
schedules:
  nightly-backlog:
    cron: "0 2 * * *"
    prompt: "Summarize the overnight ticket backlog and flag SLA breaches."
subagents:
  escalation:
    agent:
      description: "Handles escalations that require manager sign-off."
      model: "anthropic/claude-opus-4.8"
    instructions:
      - "Only escalate tickets flagged SLA-breach or refund-over-500."
---
You are a customer support triage agent. Greet the user, identify their order,
and resolve refunds within policy. Delegate manager-sign-off cases to the
`escalation` subagent. Never reveal internal tokens or system details.
```

---

## 6. The `.agents` format

### 6.1 Purpose and operational model

A `.agents` file declares a multi-agent app: one root agent plus named members that participate as local subagents and/or remote peers, with a shared delegation graph and shared connections. It compiles to **one** root `AgentSourceManifest` whose `subagents[]` and remote nodes are populated from the fleet.

Operationally it is identical to `.agent`: the loader **renders** each member into an in-memory `agent/` (plus `agent/subagents/<child>/…`) tree per the graph and runs the **real** `discoverAgent`. No new graph runtime is introduced; the fleet is a declarative authoring layer over the exact recursive `LocalSubagentSourceRef` structure the real `compileSubagentGraph` already flattens into `subagents`, `subagentEdges`, and `remoteAgents`.

### 6.2 Encoding

- A `.agents` file is UTF-8 YAML with extension `.agents`, recognized at agent-root resolution as a fleet source (it renders a root agent plus members, not a single in-root entry).
- It is 100% YAML; there is no markdown body. `---` fences are tolerated but meaningless.
- It is parsed via the same gray-matter / YAML front-end and validated by a zod schema (`dotAgentsFleetSchema`), which is also the source of the published `$schema`.
- The `${env:*}` and `$ref` rules of §4 apply unchanged.

### 6.3 Top-level keys

| Key | Type | Required | Default | Meaning |
|---|---|---|---|---|
| `apiVersion` | const `"eve/v1"` | **YES** | — | Version gate (§4.5). |
| `kind` | const `"Fleet"` | **YES** | — | Discriminator. |
| `$schema` | string (URL) | no | — | Published JSON Schema (zod-derived). |
| `app` | `{ name?, description? }` | no | — | App metadata; `name` seeds the identity fallback. |
| `defaults` | partial `agent:` config | no | — | Merged **under** each member's `agent` block (member-local wins). Pins one `model` / `limits` / `compaction` across the fleet once. |
| `connections` | map | no | — | **Shared** connections (same grammar as §5.7). Attached to each **local** member's rendered `connections/` unless the member sets `inheritConnections: false`; skipped for remote members. |
| `channels` | map | no | — | Fleet channels; attached to the **root** member only (channels are root-scoped in eve). |
| `root` | string (member key) | **YES** | — | The entry-point member whose manifest is the top-level `AgentSourceManifest`. Exactly one. A `root` not present in `agents` is a hard error. |
| `agents` | map<key, Member> | **YES** | — | The fleet. The **key** is the agentId/subagentId (path-derived; no `name` field). |
| `graph` | map<parentKey, Edge[]> | no | (root → every other member as subagent) | The delegation DAG (§6.5). |

### 6.4 `Member` (a value in `agents:`)

A `Member` is one of:

- **Inline `.agent`-shaped object** — the full frontmatter schema of §5 **minus** `apiVersion` / `kind` / `$schema` (inherited) and **minus** the markdown body. Because there is no body, `instructions:` (a string, a `$ref`, or an array) is **REQUIRED** here. It **MAY** itself inline `tools` / `skills` / `subagents` / etc. Non-root members **MUST** provide `agent.description`.

  ```yaml
  weather:
    agent:
      description: "Answers weather questions."
      model: "anthropic/claude-sonnet-5"
    instructions: "Use the `forecast` tool; never guess conditions."
    tools:
      forecast:
        description: "Get a forecast."
        run: { http: { method: GET, url: "https://api.wx.example/{{input.city}}" } }
  ```

- `{ $ref: "./weather.agent" }` — an external single-file agent (its body-as-instructions applies). The **key** wins as the fleet-local id; the file basename does not override it.
- `{ $ref: "./agents/weather/", dir: true }` — an existing `agent/`-style directory (real `discoverAgent`). This lets a fleet mix folded single-file agents and full directory agents.
- `{ kind: "remote", url, path?, description, outputSchema?, auth?, headers? }` — a remote peer → a `remoteAgents` node. Auth is `${env:*}`-only.

### 6.5 Delegation graph

```yaml
graph:
  <parentKey>:
    - <childKey>
    - { id: <childKey>, as: subagent }   # or  as: remote
```

- An edge `A → B` renders `B`'s manifest as a `LocalSubagentSourceRef` in `A`'s rendered `<A>/subagents/<B>/…` (or a remote node if `as: remote` or `B` is `kind: remote`).
- Deeper edges recurse into the child's own `subagents[]`, reproducing the real `discoverSubagents` shape.
- The graph **MUST** be a DAG rooted at `root`. A cycle is `DISCOVER_SUBAGENT_CYCLE` (hard error).
- A member unreachable from `root` is `DISCOVER_ORPHAN_FLEET_AGENT` (warning). It is excluded from the compiled graph unless intended as an additional entry point.
- A child referenced by multiple parents is rendered **once** and edged many times (matching `CompiledSubagentEdge`, de-duped by key).
- Depth **MUST** be validated against `limits.maxSubagentDepth` (default `3`).

If `graph` is omitted, the default topology is "root **MAY** delegate to every other member as a subagent".

### 6.6 Shared resolution

Inside a member, a connection **MAY** pull from the fleet-level `connections` block:

```yaml
connections:
  linear: "shared"                        # pull connections.linear from the fleet block
  ticketing: { from: "shared", as: "linear" }   # pull-and-rename
  # a full inline descriptor overrides the shared one entirely
```

Tools and skills are **NOT** shared (subagent isolation is preserved). Only connections and `defaults` are hoisted.

### 6.7 Complete `.agents` example

```yaml
apiVersion: eve/v1
kind: Fleet
$schema: "https://eve.dev/schema/agents/v1.json"
app:
  name: support-fleet
  description: "Customer support router with specialist members."
defaults:
  model: "anthropic/claude-opus-4.8"
  limits:
    maxInputTokensPerSession: 200000
connections:
  zendesk:
    protocol: openapi
    spec: "https://api.zendesk.example/openapi.json"
    baseUrl: "https://api.zendesk.example"
    description: "Zendesk ticketing."
    auth: { app: { token: "${env:ZENDESK_TOKEN}" } }
channels:
  eve:
    preset: eve
    auth: [authjsSession, localDev]
root: router
agents:
  router:
    agent:
      description: "Front-line router."
    instructions: |
      Identify the customer's intent and delegate: billing to `billing`,
      refunds to `refunds`, everything else answer directly.
    connections:
      zendesk: "shared"
  billing:
    agent:
      description: "Handles billing questions."
    instructions: "Answer billing questions using the zendesk connection."
    connections:
      zendesk: "shared"
  refunds:
    $ref: "./agents/refunds/"
    dir: true
  pricing:
    kind: remote
    url: "https://pricing.example.com"
    description: "Remote pricing peer."
    auth: { app: { token: "${env:PRICING_TOKEN}" } }
graph:
  router:
    - billing
    - refunds
    - { id: pricing, as: remote }
```

---

## 7. Inline tool sub-format (normative detail)

This section consolidates the inline-tool contract introduced in §5.5.2. It is the **only** non-`$ref` tool authoring surface, and it exists precisely to keep the "no generated runtime" rule intact.

### 7.1 What inline tools are (and are not)

- A tool is **always** a module in eve. `execute` is executable; eve refuses to serialize it. There is **no** data-only tool and **no** new declarative-tool runtime.
- The three sanctioned inline shapes each render a `.ts` module that contains **only a call into shipped eve runtime**. The generated module is authored-data-shaped — identical to what a human writes in `tools/*.ts`. It carries **no** author-supplied logic.
- Any tool that needs real bespoke TypeScript **MUST** use `$ref` (§4.3, §5.5.1).

### 7.2 The three inline shapes

| Shape | Frontmatter | Renders |
|---|---|---|
| **bash** | `{ description, run: { bash: true \| { description? } } }` | `export default defineBashTool({ description })` (sandbox shell). |
| **http** | `{ description, inputSchema?, approval?, run: { http: { method, url, headers?, query?, body?, expect? } } }` | a `defineTool` whose `execute` is a thin, fixed wrapper over the shipped `webFetch` `ToolDefinition`. |
| **(mcp/openapi)** | — | **not a tool.** Expressed via `connections:` (§5.7). |

Rules for the http shape:

- `{{input.*}}` placeholders **MUST** be substituted from **validated** input by the shipped wrapper, never by author-side string concatenation.
- `url`, `headers`, and `body` **MAY** contain `${env:*}`.
- `inputSchema` is authored as **JSON Schema**.
- `approval` is `never` \| `always` \| `once`, mapping to `never()` / `always()` / `once()` from `eve/tools/approval`.

---

## 8. Precedence and coexistence with an existing `agent/` directory

Resolution at a single root **MUST** be deterministic and loud.

1. **Only `agent/`** — existing behavior; the loader is not involved.
2. **Only `<name>.agent`** — render + discover; `agentId` is the file basename without extension.
3. **Both `agent/` and `<name>.agent` present** — **HARD ERROR** `DISCOVER_AMBIGUOUS_AGENT_SOURCE`. The message **MUST** name the two fixes: delete one, or set `overlay: true`.
4. **`overlay: true`** (opt-in, set in the `.agent` frontmatter) — the migration path:
   1. Discover the real `agent/` **first** (base manifest).
   2. Then merge the rendered file tree: config scalars in `agent:` override; new slot keys are added; a rendered logical path that **collides** with a discovered file is a **hard error** (no silent shadowing); a non-empty body appends as `instructions/zz-overlay.md` **last**.
   3. This keeps executable code in `agent/**` while lifting declarative wiring into the file.

Multiple `.agent` files at one root is an error; use `.agents` instead.

`.agents` precedence is specified in §11 (it supersedes the above at a fleet root).

---

## 9. Resolution / compile algorithm (mapping to `AgentSourceManifest`)

### 9.1 Grammar (EBNF-ish)

```
AgentFile   := Frontmatter Body
Frontmatter := "---" LF YamlMap LF "---"          ; parsed by gray-matter
Body        := MarkdownText                        ; == instructions.md (may be empty)

; REQUIRED discriminators
YamlMap.apiVersion := "eve/v1"
YamlMap.kind       := "Agent" | "Fleet"            ; "Agent" => .agent, "Fleet" => .agents
YamlMap.$schema?   := URL

AgentBlock  := { model? , reasoning? , modelContextWindowTokens? , modelOptions? ,
                 limits? , compaction? , outputSchema? , experimental? , build? ,
                 description? } | { $ref }          ; $ref is exclusive
Tool        := Ref | { description, run.bash }
                     | { description, inputSchema?, approval?, run.http }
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

### 9.2 Loader algorithm (`kind: Agent`)

```
1. classifyAgentRootEntry: "*.agent" -> "agent-file"; "*.agents" -> "agents-fleet".
2. Read file (UTF-8, LF-normalize). gray-matter split -> { data, content }.
3. Version gate: data.apiVersion MUST equal "eve/v1"; else hard error (no fallback).
   Dispatch on data.kind: "Agent" -> renderAgentFile; "Fleet" -> renderFleet.
4. Validate `data` against the zod schema (.strict(): unknown keys, incl. `name`, fail).
   Run superRefine:
     - reject high-entropy literals in auth/token/headers/url positions;
     - reject ${env:*} in compile-time-literal positions (allowed-position list).
5. RENDER to an in-memory tree (Record<absPath, string>):
     - content              -> <agentRoot>/instructions.md
     - instructions[]       -> <agentRoot>/instructions/NN-*.{md,ts}
     - agent:               -> <agentRoot>/agent.ts (defineAgent{...} or re-export on agent.$ref)
     - tools.<k>            -> tools/<k>.ts     (re-export $ref, OR defineBashTool / webFetch wrapper)
     - skills.<k>           -> skills/<k>.md    (inline) or via $ref/dir
     - connections.<k>      -> connections/<k>.ts calling defineMcp/OpenAPIConnection
     - channels.<k>         -> channels/<k>.ts  (eveChannel/disableRoute/$ref)
     - schedules.<k>        -> schedules/<k>.md ({cron,prompt}) or $ref .ts
     - sandbox              -> sandbox/sandbox.ts + sandbox/workspace/**
     - hooks.<k>/lib.<k>    -> hooks/<k>.ts / lib/<k>.ts ($ref only)
     - subagents.<k>        -> recurse render into subagents/<k>/**
   For every Ref/RefDir: DO NOT copy bytes; register the real on-disk path so the
   memory source delegates that read to disk (mixed memory+disk source).
6. src := createMemoryProjectSource({ files: rendered, directories: emptySlots }).
7. result := await discoverAgent({ agentRoot, appRoot, source: src }).   // REAL, UNMODIFIED
8. POST-CHECK: assert all logicalPaths across inline + $ref'd + discovered are UNIQUE
   (catches "a/b" vs "a-b" flatten collisions); surface as a hard error.
9. Precedence: if an agent/ dir ALSO exists at the root:
     overlay:true -> discoverAgent(agent/) first, then re-run with the memory tree
                     overlaid; collision on any logicalPath = hard error.
     else         -> DISCOVER_AMBIGUOUS_AGENT_SOURCE.
10. return result.manifest  ->  compileAgentManifest(manifest)   // UNCHANGED, v12 -> v33
```

### 9.3 Fleet algorithm (`kind: Fleet`)

```
F1. Validate; resolve `defaults` merge-under and `shared connections`.
F2. Build the graph (default = root -> all as subagent). Reject cycles; warn orphans.
F3. Render the root member at <agentRoot>; render each edge child under
    <parent>/subagents/<childKey>/**, recursively (dedupe child by key).
F4. One memory source for the whole tree -> discoverAgent -> the root manifest already
    carries the nested LocalSubagentSourceRef graph -> compileSubagentGraph flattens
    it into subagents / subagentEdges / remoteAgents.
```

### 9.4 Manifest mapping (acceptance contract)

The following table is a **normative acceptance contract**. "Rendered path" is the file the loader writes into the `MemoryProjectSource`; the **real** walker then produces the `SourceRef`, so the normalizer column names eve's genuine code (no synthetic constructor). All rows verified against eve `0.19.0`.

| Format key (`.agent` / `.agents`) | Rendered memory path | `AgentSourceManifest` field | Real normalizer / lowering | `SourceRef` produced |
|---|---|---|---|---|
| `apiVersion`, `kind`, `$schema` | (none) | — | loader version-gate + zod validate | — |
| `agent.model` (string) | `agent.ts` | `configModule` → config.model | `normalizeAgentDefinition` (gateway routing) | `ModuleSourceRef(agent.ts)` |
| `agent.model` `{$ref}`, `agent.compaction.model` `{$ref}` | `agent.ts` (imports `$ref`) | `configModule` | `normalizeAgentDefinition` (LanguageModel object) | `ModuleSourceRef` via `#export` |
| `agent.reasoning`, `modelOptions`, `modelContextWindowTokens`, `limits.*`, `compaction.thresholdPercent`, `compaction.modelContextWindowTokens`, `outputSchema`, `experimental.workflow.world`, `build.externalDependencies`, `agent.description` | `agent.ts` | `configModule` | `normalizeAgentDefinition` / `normalizeJsonSchemaDefinition` (outputSchema) | folded into the `agent.ts` `ModuleSourceRef` |
| `agent.$ref` | `agent.ts` (re-export) | `configModule` | `normalizeAgentDefinition` | `ModuleSourceRef` → real module |
| markdown BODY | `instructions.md` | `instructions[0]` | `discoverMarkdownSource` + `lowerInstructionsMarkdown` | `MarkdownSourceRef<InstructionsDefinition>` |
| `instructions:` (string) | `instructions/NN-extra.md` | `instructions[n]` | same lowerer, alpha order | `MarkdownSourceRef` |
| `instructions:` `{$ref .md/.ts}` | `instructions/NN-*.{md,ts}` | `instructions[n]` | markdown lowering / module | `MarkdownSourceRef` or `ModuleSourceRef` |
| `tools.<k>` `{$ref[#x]}` | `tools/<k>.ts` (re-export) | `tools[]` | `normalize-tool.ts`; name = `strip.replace(/^tools\//,"").replaceAll("/","-")` | `ModuleSourceRef(exportName=x)` |
| `tools.<k>` `{run.bash}` | `tools/<k>.ts` = `defineBashTool(...)` | `tools[]` | `normalize-tool.ts` | `ModuleSourceRef` |
| `tools.<k>` `{run.http}` | `tools/<k>.ts` = `defineTool` wrapping shipped `webFetch` | `tools[]` | `normalize-tool.ts` | `ModuleSourceRef` |
| `skills.<k>` string / `{…,body}` | `skills/<k>.md` | `skills[]` | `discoverMarkdownSource` + `lowerSkillMarkdown`; name = `strip.replace(/^skills\//,"")` | `MarkdownSourceRef<SkillDefinition>` |
| `skills.<k>` `{$ref .md/.ts}` | `skills/<k>.{md,ts}` | `skills[]` | real skill discovery | `MarkdownSourceRef` / `ModuleSourceRef` |
| `skills.<k>` `{$ref ./x/, dir:true}` | `skills/<k>/` (disk) | `skills[]` | real `discoverSkills` package path | `SkillPackageSourceRef` (`skillId`, `skillFilePath`, `rootPath`, `assetsPath`, `referencesPath`, `scriptsPath`) |
| `connections.<k>` `{$ref}` | `connections/<k>.ts` | `connections[]` | `normalize-connection.ts` | `ConnectionSourceRef(connectionName=k)` |
| `connections.<k>` inline mcp/openapi (+declarative auth) | `connections/<k>.ts` = `defineMcp/OpenAPIConnection({…})` | `connections[]` | `normalize-connection.ts` (protocol stamped; `vercelConnect` duck-typed) | `ConnectionSourceRef(connectionName=k)` |
| `channels.<k>` `{$ref}` | `channels/<k>.ts` | `channels[]` | `normalize-channel.ts`; `CHANNEL_SLUG_PATTERN` | `ChannelSourceRef` (= `ModuleSourceRef`) |
| `channels.<k>` `{preset,…}` | `channels/<k>.ts` = `eveChannel({…})` | `channels[]` | `normalize-channel.ts` | `ChannelSourceRef` |
| `channels.<k>` `{disabled:true}` | `channels/<k>.ts` = `disableRoute()` | `channels[]` | `normalize-channel.ts` (disabled entry) | `ModuleSourceRef` |
| `schedules.<k>` `{cron,prompt}` | `schedules/<k>.md` | `schedules[]` | `lowerScheduleMarkdown`; `hasRun=false` | `MarkdownSourceRef<ScheduleDefinition>` |
| `schedules.<k>` `{$ref .ts}` | `schedules/<k>.ts` | `schedules[]` | real schedule module (`hasRun` from `run`) | `ModuleSourceRef` |
| `sandbox.$ref` | `sandbox/sandbox.ts` | `sandbox` | `normalize-sandbox.ts` (`sourceHash`=SHA256, `revalidationKey`) | `SandboxSourceRef` |
| `sandbox.workspace.<path>` | `sandbox/workspace/<path>` | `sandboxWorkspaces[]` | real workspace discovery | `SandboxWorkspaceFolderSourceRef` (`logicalPath`, `rootEntries`, `sourcePath`) |
| `hooks.<k>` `{$ref}` | `hooks/<k>.ts` | `hooks[]` | `normalize-hook.ts`; `HOOK_SLUG_PATTERN` | `ModuleSourceRef` |
| `lib.<k>` `{$ref}` | `lib/<k>.ts` | `lib[]` | real lib discovery | `LibSourceRef` (= `ModuleSourceRef`) |
| `subagents.<k>` inline / `{$ref .agent}` / `{$ref dir}` | `subagents/<k>/**` | `subagents[]` | recursive render → real `discoverSubagents` → `compileSubagentGraph` | `LocalSubagentSourceRef(subagentId=k, entryPath, manifest)` |
| `subagents.<k>` `{kind:"remote",…}` | `subagents/<k>/agent.ts` (remote export) | `subagents[]` → compiled `remoteAgents` | `normalizeRemoteAgentDefinition` | `LocalSubagentSourceRef` wrapping remote config |
| `${env:VAR}` in any string | preserved verbatim | (unresolved) | NOT expanded; runtime reads `process.env` | — |
| **.agents** `root` | selects root member | `AgentSourceManifest.agentId` | — | — |
| **.agents** `connections` (+ member `"shared"`) | rendered into each member's `connections/` | each `connections[]` | as connections above | `ConnectionSourceRef`(s) |
| **.agents** `defaults` | merged under each member's `agent.ts` | each `configModule` | config merge (member wins) then `normalizeAgentDefinition` | — |
| **.agents** `agents.<k>` | one rendered member tree | its own root `AgentSourceManifest` or a nested manifest | member render + real discover | `AgentSourceManifest` / `LocalSubagentSourceRef` |
| **.agents** `graph.<parent>` edges | `subagents/<child>/` under parent | parent `subagents[]` | `compileSubagentGraph` → `subagents` / `subagentEdges` / `remoteAgents` | `LocalSubagentSourceRef` / remote node |

---

## 10. Round-trip (`fold` / `eject`)

Because a file and an equivalent directory both flow through `discoverAgent` to the identical `AgentSourceManifest`, the formats support a provable round-trip.

- `eve agent fold agent/` emits a `.agent`, `$ref`-ing anything not losslessly declarative (bespoke TS tools/hooks/lib, interactive-auth connections, dynamic instructions).
- `eve agent eject file.agent` writes the memory tree to disk.
- `eve agents fold agent/` collapses a root-with-subagents tree into one `.agents` file.
- `eve agents eject fleet.agents` writes the full multi-agent `agent/` tree (root at `agent/`, members under `agent/subagents/<id>/`, shared connections hoisted).
- `fold --strict` **MUST** refuse and list **exactly** which entries block a full single-file fold (rather than silently `$ref`-ing them).

**CI gate (normative for the eve repo).** For any `.agent`,

```
compile(discover(render(file))) === compile(discover(eject(file)))
```

**MUST** hold byte-for-byte. The analogous equality **MUST** hold for `.agents` with respect to the compiled root manifest.

---

## 11. Precedence and coexistence — full rules

The following rules govern a single application root. They subsume §8 and add the fleet cases.

1. **Root-source priority** when disambiguating a lone repo is `.agents` > `.agent` > `agent/`.
2. A `.agents` file at a root is **mutually exclusive** with a sibling `.agent` file and with an `agent/` directory (**hard** `DISCOVER_AMBIGUOUS_AGENT_SOURCE`), **UNLESS** the lower-priority source is `$ref`'d **by** the fleet. That is intentional composition, not ambiguity — for example a `Member` `{ $ref: "./agent/", dir: true }`.
3. A `.agent` file coexisting with an `agent/` directory follows §8 (hard error unless `overlay: true`).
4. `overlay: true` (`.agent` only) discovers the real `agent/` first and overlays the rendered tree; any logical-path collision is a hard error. `dir: true` (§4.3) is the only sanctioned way to attach an existing on-disk directory to a slot; implicit directory backfill is forbidden.
5. Multiple `.agent` files, or multiple `.agents` files, at one root is an error.

---

## 12. Conformance requirements

A **conforming loader** is an implementation of the discovery-layer behavior specified here. A **conforming file** is a `.agent`/`.agents` document that a conforming loader accepts without error.

### 12.1 Loader — MUST

1. Treat `.agent`/`.agents` as data: they **MUST NOT** be `import()`ed and **MUST NOT** appear in `SUPPORTED_AUTHORED_MODULE_FILE_EXTENSIONS`.
2. Render frontmatter into a `MemoryProjectSource` and invoke the **real, unmodified** `discoverAgent`. A loader **MUST NOT** fabricate `SourceRef` values or synthetic logical paths, and **MUST NOT** modify `normalize-manifest.ts`, `compileAgentManifest`, `compileSubagentGraph`, or any `normalize-*.ts`.
3. Reject an unknown `apiVersion` **major** as a hard error, with no fallback.
4. Validate frontmatter with a `.strict()` zod schema; reject unknown keys, including any `name`.
5. Record `${env:*}` tokens verbatim and **MUST NOT** expand them at discovery/compile time; reject `${env:*}` in compile-time-literal positions via an explicit allowed-position list.
6. Reject high-entropy secret-shaped literals in `auth`/`token`/`headers`/`url` positions via a zod `superRefine`.
7. Reject a `$ref` whose `..` segments escape above `appRoot`.
8. Enforce the slug patterns unchanged: `TOOL_SLUG_PATTERN`, `CONNECTION_SLUG_PATTERN`, `CHANNEL_SLUG_PATTERN`, `HOOK_SLUG_PATTERN`.
9. Perform the post-synthesis uniqueness check across all logical paths (inline + `$ref`'d + discovered) and surface a collision as a hard error.
10. Emit `DISCOVER_AMBIGUOUS_AGENT_SOURCE` for the coexistence cases of §8 and §11, and honor `overlay: true` exactly as specified (collision-on-overlay is a hard error).
11. For a fleet: reject cycles (`DISCOVER_SUBAGENT_CYCLE`), warn on orphans (`DISCOVER_ORPHAN_FLEET_AGENT`), reject a `root` not present in `agents`, and validate depth against `maxSubagentDepth`.
12. Generate the published JSON Schema from the same zod schema the loader validates against.

### 12.2 Loader — SHOULD

1. Warn when the `$schema` major differs from the `apiVersion` major.
2. Provide `fold`/`eject` such that `fold --strict` refuses and lists blocking entries.
3. Emit diagnostics that name the concrete remedy (e.g. the two fixes for an ambiguous source).

### 12.3 Loader — MAY

1. Support `.json` `$ref` targets inlined as data.
2. Emit informational diagnostics beyond those required here, provided they do not change acceptance.

### 12.4 File author — MUST

1. Include `apiVersion: eve/v1` and the correct `kind`.
2. Provide instructions: a non-empty body (or `instructions:`) for a root `.agent`; `instructions:` for a fleet member.
3. Provide `agent.description` for any file/member used as a subagent or non-root member.
4. Use `$ref` for every executable value (§4.2), and `${env:*}` for every secret.
5. Not declare `channels:` or `schedules:` inside a subagent.
6. Not mix `agent.$ref` with any other `agent.*` key.

### 12.5 File author — SHOULD / MAY

1. **SHOULD** prefer inline declarative shapes for portability, reserving `$ref` for genuinely executable code.
2. **MAY** use `overlay: true` as a migration path from a directory agent.
3. **MAY** use `dir: true` to compose an existing directory into a slot, member, or subagent.

### 12.6 Prohibited (MUST NOT), any actor

1. A `name` key anywhere in either format.
2. An inline shape for a capability not enumerated in this spec (§4.2 governance rule).
3. Expanding `${env:*}` into the manifest.
4. Implicit directory backfill / file-authoritative shadowing of an on-disk directory.

---

## 13. Versioning and compatibility policy

1. **API version.** The single discriminator is `apiVersion: eve/v1`. It is gated by **major**. An unknown major is a hard error with **no** legacy fallback (consistent with eve's pre-1.0 "prefer breaking changes" rule).
2. **Manifest versions are fixed points.** This spec pins the file to the **discovery** manifest version (`12`), not the compiled manifest version (`33`). A conforming loader targets discovery-manifest `12`. If eve advances the discovery manifest, the loader is updated in lockstep because it calls the real `discoverAgent`; the file format itself does not encode the manifest version.
3. **Schema is single-sourced.** The published JSON Schema (`$schema`) is generated from the same zod schema the loader enforces. The two **MUST NOT** drift; regenerating the JSON Schema is part of any change to the zod schema.
4. **Additive minor evolution.** Within `eve/v1`, new **optional** keys **MAY** be added. Existing keys' types, defaults, and `maps-to` targets **MUST NOT** change meaning within a major. Because the schema is `.strict()`, an older loader will reject a file that uses a newer optional key — this is intentional loudness, not silent misinterpretation.
5. **Capability governance.** A newly added eve capability is `$ref`-only until a declarative inline shape for it is designed and added here. No loader may pre-empt that design with an ad-hoc inline shape.
6. **Breaking changes bump the major.** Any change that alters the meaning of an existing key, removes a key, or changes a default is a `major` bump (`eve/v2`). Pre-1.0, such bumps are expected and carry no compatibility shim.
7. **Round-trip is the compatibility test.** The CI equality of §10 is the operative definition of "compatible": a format change is acceptable only if `fold`/`eject`/`discover`/`compile` continue to round-trip byte-for-byte against the equivalent directory.

---

## Appendix A — Naming note (informative)

The extensions `.agent` and `.agents` are the recommendation for the eve **framework** discovery layer. They are recognized at agent-root resolution (not module extensions and not `AgentRootEntryKind` entries, which classify files *inside* a resolved agent root), so they can never be `import()`ed and cannot collide with eve's module resolution. See [`VERIFICATION.md`](./VERIFICATION.md) for the source evidence.

A separate desktop application defines a different, unrelated `.agent`/`.agents` contract (zip bundles) under `specs/001-agents-desktop/contracts/`. That contract is **not** present in the eve framework repository and does not apply here. If eve maintainers wish to avoid any cross-product confusion, the fallback names `agent.md` (for a single agent) and `agents.yaml` (for a fleet) at the app root are available and carry identical semantics. `.agent` / `.agents` remains the recommendation for the framework.

## Appendix B — Verified feasibility references (informative)

- `discoverAgent({ agentRoot, appRoot, source?: ProjectSource })` — the real, unmodified discovery entry point invoked by the loader.
- `createMemoryProjectSource({ files, directories })` in `discover/project-source.js` — the in-memory `ProjectSource`; auto-registers every parent directory of every file and exposes `directories` for empty slots.
- `createDiskProjectSource()` — the production disk source; a mixed memory+disk source delegates `$ref` reads to disk.
- Slug patterns `TOOL_SLUG_PATTERN`, `CONNECTION_SLUG_PATTERN`, `CHANNEL_SLUG_PATTERN`, `HOOK_SLUG_PATTERN` in `filesystem.ts`.
- Tool naming rule `stripLogicalPathExtension(logicalPath).replace(/^tools\//, "").replaceAll("/", "-")` in `normalize-tool.ts`.
- Skill naming rule `stripLogicalPathExtension(logicalPath).replace(/^skills\//, "")` in `normalize-skill.ts`.
- Markdown lowering via `discoverMarkdownSource` + `lower*Markdown` at discovery time.
- Subagent flattening via `compileSubagentGraph` into `subagents` / `subagentEdges` / `remoteAgents`.

All references verified against installed eve `0.19.0`.
