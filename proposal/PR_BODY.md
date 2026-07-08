# Add `.agent` / `.agents` single-file agent format

> Related issue: _link the tracking issue here before merge (CONTRIBUTING requires it)._

## What & why

Authoring an eve agent today means scaffolding an `agent/` directory of files. That's the right shape for a real project, but it's heavy for the common cases: a one-file demo, a snippet you paste into an issue, a fixture, an agent you want to `fold` into a single reviewable artifact, or a small fleet of subagents you want to see on one screen.

This PR adds two optional single-file surfaces that lower to the **exact same** `AgentSourceManifest` a directory walk produces:

- **`.agent`** — one self-contained agent. YAML frontmatter (declarative config + capability blocks) plus a markdown body that **is** `instructions.md`. Idiomatic for eve, which already authors skills / schedules / instructions as gray-matter frontmatter + markdown.
- **`.agents`** — a fleet: one root agent plus named members wired by a delegation DAG, sharing connections and config defaults.

The design principle is deliberately conservative: **the file is never parsed into fabricated `SourceRef`s.** The loader renders the frontmatter into an in-memory `agent/` tree and runs the real, unmodified `discoverAgent` over it. Identity, slug validation, markdown lowering, subagent recursion, slot collision, and manifest assembly are the genuine directory-walker code paths — so `logicalPath` fidelity, `sourceId` stability, and file↔directory round-trip are exact **by construction**, not by asserted invariant.

## What's in this PR

- **Normative spec** — `docs/agent-file-format.md`: the `.agent` and `.agents` grammar, frontmatter tables, the executable-vs-declarative law, precedence rules, and the manifest-mapping contract.
- **JSON Schemas** — `schema/agent/v1.json` and `schema/fleet/v1.json`, **generated from the same zod schemas the loader validates against** (single source of truth; no two-front drift). These back the optional `$schema` key for editor autocomplete.
- **Examples** — `docs/examples/`: a minimal `.agent` (body-only), an inline-tools `.agent`, a `$ref`-heavy `.agent` that mixes declarative wiring with bespoke TS, and a `.agents` fleet with a shared connection and a delegation graph.
- **Reference loader** — `packages/eve/src/discover/render-agent-file.ts` (+ `render-fleet.ts`): renders a `MemoryProjectSource` and calls the existing `discoverAgent`. Recognition happens at **agent-root resolution** (the layer that defaults `agentRoot` to `${appRoot}/agent`); `classifyAgentRootEntry`/`AgentRootEntryKind` are unchanged.
- **RFC** — `docs/rfcs/000-single-file-agent.md`: the decision record, rejected alternatives (fabricated `SourceRef`s; new declarative-tool runtime; implicit file-over-directory precedence), and the open questions for maintainers.
- **Changeset** — `.changeset/*.md` (`"eve": patch`), since this touches the published `eve` package.

## How it maps to `AgentSourceManifest`

Every format key renders a file into the memory tree; the **real** walker then produces the `SourceRef`. There is no synthetic constructor and no change to `normalize-manifest.ts`. Full table lives in the spec; the load-bearing rows:

| Format key | Rendered memory path | Manifest field | Real normalizer / lowering |
|---|---|---|---|
| markdown **body** | `instructions.md` | `instructions[0]` | `discoverMarkdownSource` + `lowerInstructionsMarkdown` |
| `agent:` block | `agent.ts` (`export default defineAgent({…})`) | `configModule` | `normalizeAgentDefinition` |
| `tools.<k>` `{$ref}` | `tools/<k>.ts` (re-export) | `tools[]` | `normalize-tool.ts` (name = path-flattened) |
| `tools.<k>` `{run.bash}` / `{run.http}` | `tools/<k>.ts` wrapping shipped `defineBashTool` / `webFetch` | `tools[]` | `normalize-tool.ts` |
| `skills.<k>` (string / body) | `skills/<k>.md` | `skills[]` | `lowerSkillMarkdown` |
| `connections.<k>` (inline / `$ref`) | `connections/<k>.ts` | `connections[]` | `normalize-connection.ts` (`connectionName` = key) |
| `channels.<k>`, `schedules.<k>`, `sandbox`, `hooks.<k>`, `lib.<k>` | respective slot files | respective fields | respective real normalizers |
| `subagents.<k>` (inline / `$ref` / remote) | `subagents/<k>/**` | `subagents[]` | recursive render → `discoverSubagents` → `compileSubagentGraph` |
| **`.agents`** `root` / `agents` / `graph` | one member tree per agent, edged | root manifest + nested `LocalSubagentSourceRef` | `compileSubagentGraph` → `subagents` / `subagentEdges` / `remoteAgents` |

**Identity is always path-derived** (house rule #5). There is no `name` key anywhere; the zod schema is `.strict()` and rejects one. The file is pinned to the **discovery** manifest (kind `eve-agent-discovery-manifest`, **version 12**); `compileAgentManifest` (→ version 33) is untouched.

**The one deciding law for inline vs `$ref`:** inline anything eve can serialize into the manifest (model string, reasoning, limits, JSON `providerOptions`, JSON `outputSchema`, connection url/spec/description, cron+prompt schedules, declarative auth, skill markdown). Anything eve re-imports at runtime (a `LanguageModel` object, tool `execute`, auth callbacks, channel handlers, schedule `run`, sandbox/hooks/lib) is a `$ref: "./path#exportName"` → `ModuleSourceRef.exportName`. The **only** non-`$ref` tool shapes (`run.bash`, `run.http`) render a module that just calls shipped eve runtime — no author logic is generated, so house rule #7 ("all runtime lives in the eve package") holds.

## Backward compatibility

**Purely additive.** No existing behavior changes.

- An `agent/` directory still discovers exactly as it does today. Nothing about the directory format is deprecated or altered.
- The two new extensions are recognized at **agent-root resolution**, not as module extensions — they are deliberately **not** in `SUPPORTED_AUTHORED_MODULE_FILE_EXTENSIONS`, so a `.agent` file can never be `import()`ed. It is parsed as text — data.
- Blast radius: single-file recognition at root resolution; one renderer module (+ one fleet renderer); two zod schemas. `classifyAgentRootEntry`/`AgentRootEntryKind` unchanged. **Zero** changes to `normalize-manifest.ts`, `compileAgentManifest`, or any `normalize-*.ts`. (Source evidence: [`../VERIFICATION.md`](../VERIFICATION.md).)

**Precedence (deterministic and loud):**

1. Only `agent/` → existing behavior.
2. Only `<name>.agent` → render + discover; `agentId` = file basename.
3. **Both** present → hard error `DISCOVER_AMBIGUOUS_AGENT_SOURCE`; the message names the two fixes (delete one, or set `overlay: true`).
4. `overlay: true` (opt-in) → discover the real `agent/` first as the base, then overlay the rendered tree: config scalars override; new slot keys are added; **a rendered `logicalPath` that collides with a discovered file is a hard error** (no silent shadowing); a non-empty body appends last as `instructions/zz-overlay.md`. This is the migration path — keep executable code in `agent/**`, lift declarative wiring into the file.
5. `.agents` is mutually exclusive with a sibling `.agent` or `agent/` **unless** the lower source is `$ref`'d by the fleet (intentional composition, not ambiguity). Multiple `.agent` files at one root → error; use `.agents`.

We reject the implicit "file wins, directory backfills" precedence some designs use — it's a silent-data-loss footgun. The `{ $ref: "./dir/", dir: true }` escape hatch is the explicit way to pull a directory into a slot.

_Note: the extensions `.agent` / `.agents` target the **eve framework's discovery layer**. If maintainers want to avoid any confusion with unrelated products, the fallback names are `agent.md` / `agents.yaml` at the app root — but `.agent` / `.agents` is the recommendation._

## Testing & adoption plan

**Tests (per the contribution tiers):**

- **Unit** (`render-agent-file.test.ts`) — frontmatter → memory-tree rendering; zod `.strict()` rejects `name` and unknown keys; the `superRefine` entropy guard rejects secret-shaped literals in `auth`/`token`/`headers`/`url` and directs to `${env:*}`; `${env:*}` rejected in compile-time-literal positions (`experimental.workflow.world`, `build.externalDependencies`).
- **Integration** (`render-agent-file.integration.test.ts`) — `render → discoverAgent` produces a manifest **byte-identical** to the equivalent hand-authored directory, over a matrix of every capability block. Post-synthesis uniqueness check across inline + `$ref`'d + discovered `logicalPath`s (catches `a/b` vs `a-b` flatten collisions).
- **Scenario** (`single-file-agent.scenario.test.ts`) — a `.agent` and its ejected directory both compile; asserts `compile(discover(render(file))) === compile(discover(ejected_dir))`. Fleet scenario: DAG cycle → `DISCOVER_SUBAGENT_CYCLE`; orphan member → `DISCOVER_ORPHAN_FLEET_AGENT` warning. Scenario content is inline `ScenarioAppDescriptor` objects — no committed fixture trees (CI-enforced).
- **CI gate** — the round-trip byte-equality assertion above runs for every example `.agent`/`.agents` in `docs/examples/`.

**Adoption (staged, no forced migration):**

1. Ship behind the additive grammar; docs land in `docs/` with `meta.json` ordering, `pnpm docs:check` green.
2. `eve agent fold agent/` / `eve agent eject file.agent` (and `agents fold` / `agents eject`) as the migration tooling; `fold --strict` refuses and lists exactly which entries block a full single-file fold (bespoke TS tools/hooks/lib, interactive-auth connections, dynamic instructions).
3. Convert one or two fixtures/examples to the single-file form to exercise it in-tree.
4. **Governance rule:** any new capability is `$ref`-only until a declarative shape is designed for it — the format never invents runtime.

## Checklist

- [ ] Linked to a related issue
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` pass
- [ ] Changeset added (`.changeset/*.md`, `"eve": patch`) — this touches the published `eve` package
- [ ] Docs added under `docs/` with `meta.json` nav; `pnpm docs:check` passes
- [ ] JSON Schemas regenerated from zod (no hand edits)
- [ ] No new fixture trees committed (scenario content is inline `ScenarioAppDescriptor`)
- [ ] No changes to `normalize-manifest.ts` / `compileAgentManifest` / any `normalize-*.ts`
- [ ] Framework name styled lowercase `eve` throughout
- [ ] Every commit `git commit -s` (DCO) **and** cryptographically signed with a GitHub-verified key (sign-off alone is not sufficient)

Signed-off-by: HKTITAN <harshitkhemani@gmail.com>