# `.agent` / `.agents` — a single-file format for eve

> **Status:** Proposal · Experimental — targeting [`vercel/eve`](https://github.com/vercel/eve)
> **Author:** HKTITAN &lt;harshitkhemani@gmail.com&gt;
> **Verified against:** [`vercel/eve`](https://github.com/vercel/eve) @ HEAD · discovery manifest `v12` · compiled manifest `v33` (untouched) — evidence in [`VERIFICATION.md`](./VERIFICATION.md)

An agent in eve today is a **directory** — `agent/agent.ts`, `agent/instructions.md`, `agent/tools/*.ts`, and so on. That directory form is excellent and stays the source of truth. This proposal adds a **file** form beside it, for the many agents whose wiring is entirely declarative:

- **`.agent`** — one self-contained agent. YAML frontmatter for config, a markdown body that *is* `instructions.md`.
- **`.agents`** — a fleet. One root agent plus named members, a shared connection block, and a delegation graph.

The bet, in one line: **a `.agent` is not a new runtime — it is a directory the loader renders in memory and hands to the real, unmodified `discoverAgent`.** Naming, slug validation, markdown lowering, subagent recursion, slot-collision, and manifest assembly all run through eve's genuine directory walker. Fidelity is exact *by construction*, not by asserted invariant.

---

## 30 seconds: what it looks like

**A minimal `.agent`** — frontmatter is config, the body is the system prompt:

```
---
apiVersion: eve/v1
kind: Agent
agent:
  model: anthropic/claude-opus-4.8
tools:
  get_weather:
    $ref: ./tools/get_weather.ts
---

You are a concise weather assistant. Call `get_weather` before
answering any forecast or temperature question, then reply in one line.
```

That renders, in memory, to `agent/agent.ts` (`export default defineAgent({ model: "anthropic/claude-opus-4.8" })`), `agent/instructions.md` (the body), and `agent/tools/get_weather.ts` (a re-export of the referenced module) — then runs the real `discoverAgent` over it. Identity is path-derived, exactly as it would be on disk. There is no `name` field, anywhere — the loader's zod schema is `.strict()` and rejects it.

**A minimal `.agents`** — a root that delegates to one member:

```
apiVersion: eve/v1
kind: Fleet
root: concierge

connections:
  linear:
    url: https://mcp.linear.app/mcp
    description: Linear issue tracker
    auth: { app: { token: "${env:LINEAR_TOKEN}" } }

agents:
  concierge:
    agent: { model: anthropic/claude-opus-4.8 }
    instructions: You triage requests. Delegate research to `researcher`.
    connections: { linear: shared }
  researcher:
    agent:
      model: anthropic/claude-sonnet-5
      description: Deep-dives a topic and returns a cited summary.
    instructions: { $ref: ./members/researcher.md }

graph:
  concierge: [researcher]
```

The fleet renders `concierge` at the agent root and `researcher` under `agent/subagents/researcher/`, hoists the shared `linear` connection into each local member, then lets the real `compileSubagentGraph` flatten the delegation DAG. Same loader, same walker, one root manifest out.

---

## Why

- **It's the surface eve already authors.** Skills, schedules, and instructions are all gray-matter (`--- yaml ---` + markdown body) today. A `.agent` is that same shape scaled up to a whole agent — the lowest learning curve for a maintainer, and it reuses the vendored `gray-matter` already in the tree.
- **Nothing is fabricated.** Every candidate design's #1 risk was "the loader must invent synthetic modules and logical paths the compiler may not honor." That risk is *dissolved*: `discoverAgent({ agentRoot, appRoot, source })` reads through a `ProjectSource`, and eve ships `createMemoryProjectSource({ files, directories })`. The loader renders a memory tree and calls the genuine walker. `$ref`'d files stay on disk; the memory source delegates those reads back to the filesystem.
- **One law decides inline vs. reference.** *Inline anything eve can serialize into the manifest; `$ref` anything eve re-imports at runtime.* Model strings, limits, cron+prompt, declarative auth, skill markdown → inline. A `LanguageModel` object, a tool's `execute`, an auth callback, a channel handler → `{ $ref: "./path.ts#export" }`. The one exception is two sanctioned inline tool shapes (`run.bash`, `run.http`) that render a module calling only shipped eve runtime (`defineBashTool`, `webFetch`) — never author-supplied logic, so the "all runtime lives in eve" house rule holds.
- **Round-trip is provable.** Because the file and the directory both flow through `discoverAgent` to the *identical* `AgentSourceManifest`, `compile(discover(render(file)))` equals `compile(discover(ejected_dir))` byte-for-byte. `eve agent fold` collapses a directory to a file; `eve agent eject` writes it back.
- **The blast radius is small.** Single-file recognition at agent-root resolution (`agentRoot` defaults to `${appRoot}/agent`), one renderer, one fleet renderer, two zod schemas (from which the JSON Schemas are generated). `classifyAgentRootEntry`/`AgentRootEntryKind` are unchanged. **Zero** changes to `normalize-manifest.ts`, `compileAgentManifest`, or any `normalize-*.ts`. Every internals claim is evidenced in [`VERIFICATION.md`](./VERIFICATION.md).

---

## What's in this repo

| Path | What it is |
| --- | --- |
| [`SPECIFICATION.md`](./SPECIFICATION.md) | The normative spec — encoding, frontmatter discipline, every capability block, precedence rules, and the full **manifest-mapping table** (each format key → `AgentSourceManifest` field → real normalizer → `SourceRef`). Start here. |
| [`schema/dot-agent.schema.json`](./schema/dot-agent.schema.json) | Published JSON Schema (draft 2020-12) for a `.agent` file's frontmatter, mirroring the same zod schema the loader validates against — one source of truth, no two-front drift. |
| [`schema/dot-agents.schema.json`](./schema/dot-agents.schema.json) | Published JSON Schema for `.agents` (fleet). |
| [`examples/`](./examples/) | Runnable samples — [`hello.agent`](./examples/hello.agent) (the minimal one-file agent), [`support-triage.agent`](./examples/support-triage.agent) (inline `run.http` tool + `$ref` tool, a skill, a Slack channel, a schedule), and [`acme-support.agents`](./examples/acme-support.agents) (a fleet with a shared connection and a delegation graph). |
| [`reference/eve-dot-agent-loader.ts`](./reference/eve-dot-agent-loader.ts) | The reference loader — gray-matter split, zod validation, frontmatter → in-memory `agent/` tree, then a call into the **real, unmodified** `discoverAgent`. Ends with the acceptance-contract / manifest-mapping table. |
| [`proposal/`](./proposal/) | The [RFC](./proposal/RFC-0001-dot-agent-format.md) and the [draft PR](./proposal/PR_BODY.md) against `vercel/eve` — motivation, the memory-source design, the exact new-code surface, and the migration/precedence story. |
| [`.changeset/dot-agent-format.md`](./.changeset/dot-agent-format.md) | The eve-style changeset (minor bump) that ships with the PR. |

---

## How it works, end to end

```
  file.agent ──▶ gray-matter split ──▶ zod validate (.strict + superRefine)
                                              │
                                              ▼
                        render to an in-memory agent/ tree
                        (instructions.md, agent.ts, tools/*.ts,
                         skills/*.md, connections/*.ts, subagents/**)
                                              │
                                              ▼
                 createMemoryProjectSource({ files, directories })
                                              │
                                              ▼
              discoverAgent({ agentRoot, appRoot, source })   ← real, unmodified
                                              │
                                              ▼
              AgentSourceManifest (v12) ──▶ compileAgentManifest (v33)
```

`$ref` and `dir: true` entries are **not** copied into the memory tree — the loader registers their real on-disk paths so the source delegates those reads to the filesystem. Executable code (bespoke TS tools, hooks, `lib/`, interactive-auth connections) always lives on disk and is referenced, never inlined.

---

## Coexisting with an `agent/` directory

Precedence is deterministic and loud — never silent shadowing:

1. **Only `agent/`** → today's behavior, untouched.
2. **Only `<name>.agent`** → render + discover; `agentId` is the file basename.
3. **Both present** → hard `DISCOVER_AMBIGUOUS_AGENT_SOURCE`. The error names the two fixes: delete one, or opt into `overlay: true`.
4. **`overlay: true`** → discover the real `agent/` first, then merge the rendered tree over it. A rendered logical path that collides with a discovered file is a hard error. This is the migration path: keep executable code in `agent/**`, lift declarative wiring into the file.

---

## Naming

The recommendation for the eve **framework's** discovery layer is `.agent` / `.agents` — recognized at agent-root resolution (not as module extensions), so they are never `import()`ed (they live outside `SUPPORTED_AUTHORED_MODULE_FILE_EXTENSIONS`; they are parsed as text — data). A direct check of `vercel/eve` @ HEAD found no conflicting `.agent`/`.agents` usage in the framework repo ([`VERIFICATION.md`](./VERIFICATION.md), row 12). If maintainers prefer to avoid any cross-product confusion, the fallback names are `agent.md` / `agents.yaml` at the app root. See [`proposal/`](./proposal/) for the trade-off.

---

## Status & scope

This is a **proposal**, published experimental, targeting [`vercel/eve`](https://github.com/vercel/eve). It changes the discovery grammar and adds a renderer; it does **not** touch the compiler or invent any runtime. It follows eve's contribution rules — Apache-2.0, DCO sign-off plus a verified signature, and a changeset for any change to the published `eve` package. Feedback, especially from eve maintainers on the memory-source approach and the extension-name choice, is the point of shipping it this way.

---

*Authored by **HKTITAN** &lt;harshitkhemani@gmail.com&gt;. eve is Vercel's agentic framework; this package is an independent proposal, not an official Vercel release.*
