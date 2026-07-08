/**
 * eve-dot-agent-loader.ts
 * =============================================================================
 * REFERENCE loader / adapter: how eve's discovery pipeline would recognize and
 * compile a `.agent` (single agent) and `.agents` (fleet) file into eve's
 * `AgentSourceManifest` SourceRefs.
 *
 * THE ONE LOAD-BEARING DECISION (verified against installed eve 0.19.0)
 * -----------------------------------------------------------------------------
 * We do NOT fabricate synthetic `ModuleSourceRef`s or synthetic `logicalPath`s.
 * That was every naive design's #1 risk (the compiler may not honor fabricated
 * refs; round-trip becomes lossy). Instead we RENDER the `.agent` frontmatter
 * into an in-memory `agent/` directory tree and run the REAL, UNMODIFIED
 * `discoverAgent` over a `createMemoryProjectSource`. Naming, slug validation,
 * markdown lowering, subagent recursion, slot collision, and manifest assembly
 * are then the genuine directory-walker code paths — so logicalPath fidelity,
 * sourceId stability, and dir<->file round-trip are exact BY CONSTRUCTION.
 *
 * Verified feasible: `discover/project-source.js` ships
 *   createMemoryProjectSource({ files, directories, rootDir? })
 * and `discover/discover-agent.js` exposes
 *   discoverAgent({ agentRoot, appRoot, source? }): Promise<{ diagnostics, manifest }>
 * The memory source keys reads on POSIX-normalized absolute paths (it strips a
 * leading drive letter and normalizes separators), so we address rendered files
 * with forward-slash absolute paths rooted at `agentRoot`.
 *
 * TOTAL NEW BLAST RADIUS this file implies for the eve package:
 *   1. Recognition of a `*.agent` / `*.agents` file at AGENT-ROOT RESOLUTION —
 *      the layer that today defaults `agentRoot` to `${appRoot}/agent`
 *      (see `compiler/compile-from-memory.ts`, verified: `agentRoot =
 *      input.agentRoot ?? \`${appRoot}/agent\``) and detects a project via
 *      `PROJECT_MARKER_FILE_NAMES = ["package.json","vercel.json"]`
 *      (`discover/filesystem.ts`). When a single-file agent is found there, this
 *      renderer runs. NOTE: `classifyAgentRootEntry` / `AgentRootEntryKind`
 *      classify entries *inside* an agent root and are UNCHANGED — the rendered
 *      in-memory tree yields exactly the entries they already recognize.
 *   2. This renderer module (produces a MemoryProjectSource; calls the EXISTING
 *      discoverAgent).
 *   3. The fleet renderer (same, for `.agents`).
 *   4. Two zod schemas (from which the published JSON Schemas are generated).
 *   ZERO changes to `normalize-manifest.ts`, `compileAgentManifest`, or any
 *   `normalize-*.ts` — discovery runs the real walker over the memory tree.
 *
 * This file prioritizes COMPILING-SHAPED, well-typed, well-commented reference
 * code over completeness. Deep leaf renderers are stubbed with explicit TODOs.
 * =============================================================================
 */

/* eslint-disable @typescript-eslint/no-unused-vars -- reference file: some
   imported symbols are documented for reviewers even where a stub omits use. */

import { posix } from "node:path";

import { z } from "zod";

// -----------------------------------------------------------------------------
// eve internals. VERIFICATION NOTE (vercel/eve @ HEAD): eve's `package.json`
// exports do NOT expose a public `./discover` (or `./compiler`) entry — the
// public surface is `.`, `./client`, `./react`, `./vue`, `./svelte`, `./next`,
// `./nuxt`, `./sveltekit`, `./tools`, `./tools/defaults`, `./tools/approval`,
// `./connections`, … So THIS FILE IS AN IN-PACKAGE MODULE (it belongs under
// `packages/eve/src/...`) and reaches discovery via eve's package-internal
// subpath imports (`#discover/...`, `#compiler/...`), exactly as the shipped
// source does (e.g. `compile-agent.ts` imports `#discover/discover-agent.js`).
// -----------------------------------------------------------------------------

// VERIFIED (discover/project-source.ts:140):
//   createMemoryProjectSource(input: MemoryProjectSourceInput): ProjectSource
import { createMemoryProjectSource } from "#discover/project-source.js";

// VERIFIED (discover/discover-agent.ts:59):
//   discoverAgent({ agentRoot, appRoot, source? }): Promise<DiscoverAgentResult>
import { discoverAgent } from "#discover/discover-agent.js";

// `compileAgentManifest(manifest)` lives in the compiler. The DISCOVERY manifest
// is version 12 (VERIFIED discover/manifest.ts:23); the compiled manifest carries
// its own, higher version — we NEVER touch either. (Exact compiler export path is
// an in-package detail; adjust to the real symbol at integration time.)
import { compileAgentManifest } from "#compiler/normalize-manifest.js";

// Key pre-validation. UNVERIFIED: these `*_SLUG_PATTERN` constants are NOT
// exported by `discover/filesystem.ts` at HEAD (that file exposes the classify*
// functions, PROJECT_MARKER_FILE_NAMES, SUPPORTED_AUTHORED_MODULE_FILE_EXTENSIONS,
// and path helpers — no slug-pattern constants). In eve, name validation runs via
// `create{Tool,Channel,Hook}NameDiagnostic` from `#discover/grammar.js`. Either
// call those, or inline the literals below. Kept as an explicit ASSUMPTION so a
// reviewer does not mistake it for verified fact.
const TOOL_SLUG_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const CONNECTION_SLUG_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
const CHANNEL_SLUG_PATTERN = /^(\.?[a-z][a-z0-9-]{0,63}|\[[a-zA-Z][a-zA-Z0-9_]{0,63}\])$/;
const HOOK_SLUG_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

// gray-matter: the SAME vendored dependency eve already uses to split skills /
// schedules / instructions frontmatter from body. Reusing it keeps `.agent`
// splitting byte-identical to how eve lowers every other markdown source.
// (In-package, this is eve's vendored `#compiled/gray-matter` form.)
import matter from "#compiled/gray-matter/index.js";

// -----------------------------------------------------------------------------
// Types re-declared locally at the shape we depend on. In-repo these come from
// eve's own `.d.ts`; re-declaring here keeps this reference file self-checking
// without pinning to private type paths that may move.
// -----------------------------------------------------------------------------

/**
 * The discovery-phase manifest (kind "eve-agent-discovery-manifest", version 12).
 * Only the fields this adapter reasons about are surfaced; the real type is the
 * authority. See EVE INTERNALS BRIEF for the full interface.
 */
export interface AgentSourceManifest {
  readonly agentId: string;
  readonly agentRoot: string;
  readonly appRoot: string;
  readonly kind: "eve-agent-discovery-manifest";
  readonly version: 12;
  // ...channels, connections, tools, skills, schedules, instructions,
  //    subagents, sandbox, sandboxWorkspaces, hooks, lib, configModule,
  //    diagnosticsSummary — all populated by the REAL walker, not by us.
  readonly [extra: string]: unknown;
}

/** VERIFIED signature shape of discoverAgent's result. */
interface DiscoverAgentResult {
  readonly diagnostics: readonly DiscoverDiagnostic[];
  readonly manifest: AgentSourceManifest;
}

/** Minimal diagnostic shape (the real one carries more). */
interface DiscoverDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly severity?: "error" | "warning";
}

/**
 * A ProjectSource is eve's read abstraction over a filesystem. `discoverAgent`
 * reads EXCLUSIVELY through it (never node:fs directly) — that is precisely why
 * a memory tree is indistinguishable from disk to the walker.
 */
interface ProjectSource {
  readonly kind: "disk" | "memory";
  readDirectory(path: string): Promise<ReadonlyArray<{ name: string; isFile(): boolean; isDirectory(): boolean }>>;
  readTextFile(path: string): Promise<string>;
  stat(path: string): Promise<"file" | "directory" | "missing" | "other">;
}

/**
 * Input to createMemoryProjectSource. `files` maps absolute POSIX path -> file
 * contents; `directories` lists empty directories that must exist even with no
 * files (rare, but e.g. an intentionally empty `tools/`).
 */
interface MemoryProjectSourceInput {
  readonly files: Record<string, string | { content: string }>;
  readonly directories?: readonly string[];
  readonly rootDir?: string;
}

// =============================================================================
// SECTION 1 — ZOD SCHEMAS (single source of truth; published JSON Schema is
//             generated FROM these, killing two-front drift with the walker).
// =============================================================================

/**
 * The universal `$ref` primitive: `{ $ref: "<posix-relative>[#<exportName>]" }`.
 * `.ts/.js/... -> ModuleSourceRef` (with exportName), `.md -> markdown lowering`,
 * `dir:true -> the real directory walker rooted at the ref`. This is the ONE
 * sanctioned way to inject a runtime symbol into an otherwise-declarative field.
 */
const refSchema = z
  .object({
    $ref: z
      .string()
      .min(1)
      // Reject `..` escapes above appRoot at parse time (also re-checked at
      // resolve time against the real appRoot). POSIX-relative only.
      .refine((p) => !p.startsWith("/") && !/(^|\/)\.\.(\/|$)/.test(p.split("#")[0] ?? p), {
        message: 'A $ref must be a posix-relative path within appRoot (no leading "/" or "..").',
      }),
  })
  .strict();

const refDirSchema = z
  .object({
    $ref: z.string().min(1),
    dir: z.literal(true),
  })
  .strict();

/** An env token: `${env:VAR}` or `${env:VAR:-default}`. Recorded verbatim. */
const ENV_TOKEN_RE = /\$\{env:[A-Z_][A-Z0-9_]*(?::-[^}]*)?\}/;

/**
 * Secret-shaped literal guard. A `superRefine` on auth/token/header/url value
 * positions rejects high-entropy literals and directs the author to `${env:*}`.
 * Heuristic, deliberately loud, deliberately conservative (false positives are
 * a one-line fix, false negatives leak secrets into the manifest).
 */
function looksLikeBakedSecret(value: string): boolean {
  if (ENV_TOKEN_RE.test(value)) return false; // already env-tokenized: fine
  // Long, high-entropy, base64/hex-ish, or common secret prefixes.
  const highEntropy = value.length >= 24 && /^[A-Za-z0-9._\-+/=]+$/.test(value);
  const knownPrefix = /^(sk-|pk-|ghp_|xox[baprs]-|AIza|AKIA|Bearer\s+[A-Za-z0-9])/.test(value);
  return highEntropy || knownPrefix;
}

// --- agent: config block (declarative subset of PublicAgentDefinition) --------

const reasoningEnum = z.enum([
  "provider-default",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

/**
 * Declarative-only `agent:` config. Mirrors `defineAgent`'s JSON-serializable
 * surface. Executable-valued fields (LanguageModel objects) are expressed as a
 * `$ref` at the leaf (`agent.model: { $ref: "./lib/model.ts#opus" }`). Strict:
 * an authored `name` is rejected here exactly as the compiler rejects it —
 * identity is path-derived.
 */
const agentConfigInlineSchema = z
  .object({
    // model may be a gateway string OR a $ref to a LanguageModel object module.
    model: z.union([z.string().min(1), refSchema]).optional(),
    reasoning: reasoningEnum.optional(),
    modelContextWindowTokens: z.number().int().positive().optional(),
    modelOptions: z
      .object({
        // Record<provider, JsonObject>. Pure JSON -> inline-legal even though
        // eve authors this in TS; it round-trips as data.
        providerOptions: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
      })
      .strict()
      .optional(),
    limits: z
      .object({
        maxSubagentDepth: z.number().int().nonnegative().optional(),
        maxSubagents: z.number().int().nonnegative().optional(),
        maxInputTokensPerSession: z.number().int().positive().optional(),
        maxOutputTokensPerSession: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    compaction: z
      .object({
        thresholdPercent: z.number().min(0).max(1).optional(),
        modelContextWindowTokens: z.number().int().positive().optional(),
        // string (gateway id) inline OR $ref for a LanguageModel object.
        model: z.union([z.string().min(1), refSchema]).optional(),
      })
      .strict()
      .optional(),
    // JSON Schema object inline, OR a $ref to a StandardSchema symbol module.
    outputSchema: z.union([z.record(z.string(), z.unknown()), refSchema]).optional(),
    experimental: z
      .object({
        workflow: z
          .object({
            // npm package name — a COMPILE-TIME-LITERAL position: env tokens are
            // FORBIDDEN here (see superRefine on the top-level schema).
            world: z.string().min(1).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    build: z
      .object({
        // Also a compile-time-literal position: no env tokens.
        externalDependencies: z.array(z.string().min(1)).optional(),
      })
      .strict()
      .optional(),
    // Root: informational. REQUIRED when this file is used as a subagent (§8);
    // enforced contextually in renderSubagent, not here.
    description: z.string().optional(),
  })
  .strict();

/** `agent.$ref` full escape hatch — mutually exclusive with every inline key. */
const agentConfigSchema = z.union([agentConfigInlineSchema, refSchema]);

// --- tools: (map keyed by tool name; identity from KEY) -----------------------

const approvalEnum = z.enum(["never", "always", "once"]);

/** Inline bash tool -> renders `defineBashTool({ description })`. */
const inlineBashToolSchema = z
  .object({
    description: z.string().min(1),
    run: z
      .object({
        bash: z.union([z.literal(true), z.object({ description: z.string().optional() }).strict()]),
      })
      .strict(),
    approval: approvalEnum.optional(),
  })
  .strict();

/** Inline http tool -> renders a defineTool wrapping the shipped `webFetch`. */
const inlineHttpToolSchema = z
  .object({
    description: z.string().min(1),
    // Authored as JSON Schema (eve accepts JSON Schema for tool input).
    inputSchema: z.record(z.string(), z.unknown()).optional(),
    approval: approvalEnum.optional(),
    run: z
      .object({
        http: z
          .object({
            method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
            // May contain `${env:*}` (auth) and `{{input.*}}` (validated-input
            // interpolation performed by the shipped wrapper, never author-side).
            url: z.string().min(1),
            headers: z.record(z.string(), z.string()).optional(),
            query: z.record(z.string(), z.string()).optional(),
            body: z.unknown().optional(),
            expect: z.enum(["json", "text", "response"]).optional(),
          })
          .strict(),
      })
      .strict(),
  })
  .strict();

const toolSchema = z.union([refSchema, inlineBashToolSchema, inlineHttpToolSchema]);

// --- skills: (markdown-native; inline is first-class) -------------------------

const inlineSkillObjectSchema = z
  .object({
    description: z.string().optional(),
    license: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    files: z.record(z.string(), z.unknown()).optional(),
    body: z.string().min(1),
    // NOTE: a `name` key is intentionally absent -> `.strict()` rejects it.
  })
  .strict();

const skillSchema = z.union([
  z.string().min(1), // raw markdown body
  inlineSkillObjectSchema,
  refSchema, // .md / .ts
  refDirSchema, // skill PACKAGE dir -> SkillPackageSourceRef
]);

// --- connections: (declarative auth inline; callback auth -> $ref) ------------

/**
 * Inline auth is limited to DECLARATIVE strategies. Secrets ONLY via `${env:*}`.
 * Anything interactive/callback-based (OAuth, defineInteractiveAuthorization,
 * per-caller resolvers) MUST use a connection `$ref`.
 */
const declarativeAuthSchema = z.union([
  z.object({ app: z.object({ token: z.string() }).strict() }).strict(),
  z.object({ user: z.object({ token: z.string() }).strict() }).strict(),
  // vercelConnect is detected structurally by the compiler's existing
  // `auth.vercelConnect.connector` duck-type — we just pass it through.
  z.object({ vercelConnect: z.object({ connector: z.string() }).strict() }).strict(),
]);

const inlineMcpConnectionSchema = z
  .object({
    protocol: z.literal("mcp").optional(), // default MCP
    url: z.string().min(1),
    description: z.string().min(1),
    principalType: z.enum(["app", "user"]).optional(),
    approval: approvalEnum.optional(),
    tools: z.array(z.string()).optional(), // client-side allow filter
    headers: z.record(z.string(), z.string()).optional(),
    auth: declarativeAuthSchema.optional(),
  })
  .strict();

const inlineOpenApiConnectionSchema = z
  .object({
    protocol: z.literal("openapi"),
    spec: z.string().min(1), // URL to OpenAPI 3.x doc (or inline doc)
    baseUrl: z.string().min(1),
    description: z.string().min(1),
    operations: z.array(z.string()).optional(),
    approval: approvalEnum.optional(),
    headers: z.record(z.string(), z.string()).optional(),
    auth: declarativeAuthSchema.optional(),
  })
  .strict();

const connectionSchema = z.union([refSchema, inlineMcpConnectionSchema, inlineOpenApiConnectionSchema]);

// --- channels: (root-only) ----------------------------------------------------

const channelSchema = z.union([
  refSchema,
  z.object({ disabled: z.literal(true) }).strict(),
  z
    .object({
      preset: z.literal("eve"),
      auth: z.array(z.enum(["authjsSession", "vercelOidc", "localDev"])).optional(),
      cors: z.unknown().optional(),
      uploadPolicy: z.unknown().optional(),
    })
    .strict(),
]);

// --- schedules: (root-only) ---------------------------------------------------

const scheduleSchema = z.union([
  z
    .object({
      cron: z.string().min(1),
      prompt: z.string().min(1),
    })
    .strict(),
  refSchema, // defineSchedule module (may have `run`)
]);

// --- sandbox: (root-only, single) ---------------------------------------------

const sandboxSchema = z
  .object({
    $ref: z.string().min(1), // -> sandbox/sandbox.ts (SandboxSourceRef)
    // Optional workspace tree -> sandbox/workspace/** (SandboxWorkspaceFolderSourceRef)
    workspace: z.record(z.string(), z.string()).optional(),
  })
  .strict();

// --- subagents: (map keyed by subagentId) -------------------------------------

const remoteSubagentSchema = z
  .object({
    kind: z.literal("remote"),
    url: z.string().min(1),
    path: z.string().optional(),
    description: z.string().min(1),
    outputSchema: z.record(z.string(), z.unknown()).optional(),
    auth: z.unknown().optional(), // ${env:*}-only; validated by superRefine
    headers: z.record(z.string(), z.string()).optional(),
  })
  .strict();

// The recursive inline-subagent schema references the top-level `.agent` schema.
// z.lazy defers the reference so the mutual recursion type-checks and runs.
const subagentSchema: z.ZodTypeAny = z.lazy(() =>
  z.union([
    dotAgentInlineSubagentSchema, // recursive `.agent`-shaped object
    refSchema, // ./x.agent
    refDirSchema, // ./x/ (real discoverSubagents)
    remoteSubagentSchema,
  ]),
);

// --- hooks: / lib: (executable only -> $ref per key) --------------------------

const refOnlyMapEntry = refSchema;

// --- top-level `.agent` frontmatter schema ------------------------------------

/**
 * Shared capability blocks for both the root `.agent` and inline subagents. A
 * subagent MUST NOT declare `channels`/`schedules` (matches the walker's
 * `classifyLocalSubagentEntry` -> `invalid-schedules-directory`), so those keys
 * live only on the root schema, not on `dotAgentInlineSubagentSchema`.
 */
const capabilityBlocks = {
  agent: agentConfigSchema.optional(),
  instructions: z
    .array(z.union([z.string(), refSchema]))
    .optional(), // body-first, then these in array order
  tools: z.record(z.string(), toolSchema).optional(),
  skills: z.record(z.string(), skillSchema).optional(),
  connections: z.record(z.string(), connectionSchema).optional(),
  subagents: z.record(z.string(), subagentSchema).optional(),
  sandbox: sandboxSchema.optional(),
  hooks: z.record(z.string(), refOnlyMapEntry).optional(),
  lib: z.record(z.string(), refOnlyMapEntry).optional(),
} as const;

/** Root discriminators shared by `.agent` and `.agents`. */
const discriminators = {
  apiVersion: z.literal("eve/v1"),
  $schema: z.string().url().optional(),
} as const;

/**
 * `.agent` frontmatter (`kind: "Agent"`). NOTE: the markdown BODY is validated
 * separately (it is the primary instructions), not by this schema.
 */
export const dotAgentSchema = z
  .object({
    ...discriminators,
    kind: z.literal("Agent"),
    ...capabilityBlocks,
    // Root-only slots:
    channels: z.record(z.string(), channelSchema).optional(),
    schedules: z.record(z.string(), scheduleSchema).optional(),
  })
  .strict()
  .superRefine(secretAndEnvPositionGuard);

/**
 * Inline-subagent shape: everything in `.agent` MINUS root-only slots and MINUS
 * `apiVersion/kind/$schema` (inherited from the enclosing file). `instructions`
 * is still optional here because a subagent may carry its own body via a
 * `{ $ref }` instructions entry — but discovery will emit the real
 * DISCOVER_REQUIRED_INSTRUCTIONS_MISSING if neither body nor instructions exist.
 */
const dotAgentInlineSubagentSchema = z
  .object({
    ...capabilityBlocks,
    // A subagent used as a delegate REQUIRES agent.description; enforced in
    // renderSubagent (contextual — the same field is optional at root).
  })
  .strict()
  .superRefine(secretAndEnvPositionGuard);

export type DotAgent = z.infer<typeof dotAgentSchema>;

// --- top-level `.agents` fleet schema -----------------------------------------

/** A fleet member: inline `.agent`-shaped, a $ref, a dir, or a remote peer. */
const fleetMemberSchema: z.ZodTypeAny = z.lazy(() =>
  z.union([
    // Inline `.agent`-shaped MINUS apiVersion/kind/$schema and MINUS body.
    // `instructions` becomes REQUIRED for an inline member (no body to fall back
    // on). Enforced by `.refine` below.
    dotAgentInlineMemberSchema,
    refSchema, // ./weather.agent
    refDirSchema, // ./agents/weather/ (real discoverAgent)
    remoteSubagentSchema, // remote peer
  ]),
);

const dotAgentInlineMemberSchema = z
  .object({
    ...capabilityBlocks,
    // Members may opt out of shared fleet connections.
    inheritConnections: z.boolean().optional(),
  })
  .strict()
  .superRefine(secretAndEnvPositionGuard)
  .refine(
    (m) => m.instructions !== undefined && m.instructions.length > 0,
    { message: "An inline fleet member has no markdown body; `instructions:` is required." },
  );

const fleetEdgeSchema = z.union([
  z.string().min(1), // childKey
  z.object({ id: z.string().min(1), as: z.enum(["subagent", "remote"]).optional() }).strict(),
]);

export const dotAgentsFleetSchema = z
  .object({
    ...discriminators,
    kind: z.literal("Fleet"),
    app: z.object({ name: z.string().optional(), description: z.string().optional() }).strict().optional(),
    // `defaults` merges UNDER each member's agent block (member-local wins).
    defaults: agentConfigInlineSchema.partial().optional(),
    // SHARED connections (same grammar as `.agent` §7).
    connections: z.record(z.string(), connectionSchema).optional(),
    // Fleet channels attach to the ROOT member only.
    channels: z.record(z.string(), channelSchema).optional(),
    root: z.string().min(1), // entry-point member key; exactly one
    agents: z.record(z.string(), fleetMemberSchema),
    // Delegation DAG. Omitted -> default "root delegates to every other member".
    graph: z.record(z.string(), z.array(fleetEdgeSchema)).optional(),
  })
  .strict()
  .superRefine((fleet, ctx) => {
    // A `root` not present in `agents` is a hard error.
    if (!(fleet.root in (fleet.agents as Record<string, unknown>))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Fleet root "${fleet.root}" is not a member of \`agents\`.`,
        path: ["root"],
      });
    }
  });

export type DotAgentsFleet = z.infer<typeof dotAgentsFleetSchema>;

/**
 * superRefine: (1) reject baked secrets in auth/token/header/url positions;
 * (2) reject `${env:*}` in compile-time-literal positions (an allowed-position
 * LIST, not a heuristic). Walks the parsed object shallowly at the known
 * secret- and literal-bearing key paths.
 */
function secretAndEnvPositionGuard(data: unknown, ctx: z.RefinementCtx): void {
  const SECRET_KEYS = new Set(["token", "auth", "headers", "url"]);
  // Positions the compiler bakes as literals — env tokens FORBIDDEN here.
  const LITERAL_ONLY_PATHS = [
    ["agent", "experimental", "workflow", "world"],
    ["agent", "build", "externalDependencies"],
  ];

  const visit = (node: unknown, path: (string | number)[]): void => {
    if (typeof node === "string") {
      const parentKey = path[path.length - 1];
      if (typeof parentKey === "string" && SECRET_KEYS.has(parentKey) && looksLikeBakedSecret(node)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Secret-shaped literal in "${parentKey}"; use \${env:VAR} instead of baking it into the manifest.`,
          path,
        });
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((child, i) => visit(child, [...path, i]));
      return;
    }
    if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) visit(v, [...path, k]);
    }
  };
  visit(data, []);

  for (const literalPath of LITERAL_ONLY_PATHS) {
    const value = literalPath.reduce<unknown>((acc, key) => (acc as Record<string, unknown> | undefined)?.[key], data);
    const flat = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
    for (const s of flat) {
      if (typeof s === "string" && ENV_TOKEN_RE.test(s)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `\${env:*} is not allowed in "${literalPath.join(".")}" (compiled as a literal).`,
          path: literalPath,
        });
      }
    }
  }
}

// =============================================================================
// SECTION 2 — RENDER TARGET: an in-memory `agent/` tree + registered disk refs.
// =============================================================================

/**
 * A `$ref` does NOT copy bytes into the memory tree. Instead we register the
 * real on-disk path so the composite source delegates that read to disk. That
 * gives us a MIXED memory+disk source: rendered wrappers in memory, referenced
 * modules read straight from disk (preserving their real logicalPath identity
 * only insofar as the wrapper re-exports them — see renderToolModule).
 *
 * ASSUMPTION: the shipped createMemoryProjectSource is memory-only. To support
 * `$ref` reads we either (a) pre-read referenced files and inline their bytes
 * into `files` (simplest; what the stubs below do), or (b) add a tiny composite
 * source that tries memory then falls back to a disk source. (a) is lossless for
 * our purposes because the rendered wrapper module is what the walker classifies;
 * the referenced file's own identity only matters through the wrapper's import.
 */
interface RenderTarget {
  /** absolute POSIX path -> file contents, addressed under `agentRoot`. */
  readonly files: Record<string, string>;
  /** empty directories that must exist (rare). */
  readonly directories: string[];
  /** logicalPaths we intend to occupy — used for the post-synthesis uniqueness check. */
  readonly claimedLogicalPaths: Set<string>;
}

function createRenderTarget(): RenderTarget {
  return { files: {}, directories: [], claimedLogicalPaths: new Set() };
}

/** Absolute-POSIX join under the agent root; also records the logicalPath. */
function put(target: RenderTarget, agentRoot: string, logicalPath: string, contents: string): void {
  const abs = posix.join(toPosix(agentRoot), logicalPath);
  if (target.claimedLogicalPaths.has(logicalPath)) {
    // Caught here early; also re-checked post-discovery against the walker's
    // computed logicalPaths (catches a/b vs a-b flatten collisions).
    throw new LoaderError("DISCOVER_DUPLICATE_LOGICAL_PATH", `Duplicate rendered logicalPath "${logicalPath}".`);
  }
  target.files[abs] = contents;
  target.claimedLogicalPaths.add(logicalPath);
}

function toPosix(p: string): string {
  return p.replaceAll("\\", "/");
}

/** Loader-level error with a stable code mirroring eve's DISCOVER_* codes. */
export class LoaderError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "LoaderError";
  }
}

// =============================================================================
// SECTION 3 — PUBLIC ENTRY POINTS
// =============================================================================

export interface LoadDotAgentInput {
  /** Raw UTF-8 contents of the `.agent` / `.agents` file. */
  readonly raw: string;
  /** Absolute path of the `.agent` file (its basename seeds agentId). */
  readonly filePath: string;
  /** Absolute app root (for $ref resolution + appRoot in the manifest). */
  readonly appRoot: string;
  /**
   * Where the rendered `agent/` tree is rooted. For a lone `.agent` at repo
   * root this is typically `<appRoot>/agent`. Kept explicit so `.agents`
   * members can be rooted at nested `subagents/<id>` paths.
   */
  readonly agentRoot: string;
  /** If an `agent/` directory ALSO exists, require `overlay:true` to merge. */
  readonly overlay?: boolean;
}

/**
 * Dispatch on `kind`. Recognized upstream by a new `classifyAgentRootEntry`
 * mapping `*.agent -> "agent-file"` and `*.agents -> "agents-fleet"`. This
 * function is what that classification would call.
 */
export async function loadDotAgentFile(input: LoadDotAgentInput): Promise<DiscoverAgentResult> {
  // (1) Split frontmatter/body with the SAME gray-matter eve already vendors.
  const { data, content } = matter(input.raw) as { data: Record<string, unknown>; content: string };

  // (2) Hard version gate BEFORE schema validation (pre-1.0: no fallback).
  if (data.apiVersion !== "eve/v1") {
    throw new LoaderError(
      "DISCOVER_UNSUPPORTED_API_VERSION",
      `Unsupported or missing apiVersion (expected "eve/v1"), got ${JSON.stringify(data.apiVersion)}.`,
    );
  }

  // (3) Dispatch on kind.
  if (data.kind === "Agent") {
    return renderAgentFileAndDiscover(data, content, input);
  }
  if (data.kind === "Fleet") {
    // A `.agents` file has no meaningful body; content is ignored.
    return renderFleetAndDiscover(data, input);
  }
  throw new LoaderError(
    "DISCOVER_UNKNOWN_KIND",
    `Unknown kind ${JSON.stringify(data.kind)} (expected "Agent" or "Fleet").`,
  );
}

/** Convenience: full discover -> compile, for callers that want the v33 output. */
export async function compileDotAgentFile(input: LoadDotAgentInput) {
  const { manifest } = await loadDotAgentFile(input);
  // UNCHANGED compiler. version 12 -> version 33.
  return compileAgentManifest(manifest as never);
}

// =============================================================================
// SECTION 4 — `.agent` RENDER + DISCOVER
// =============================================================================

async function renderAgentFileAndDiscover(
  rawData: Record<string, unknown>,
  body: string,
  input: LoadDotAgentInput,
): Promise<DiscoverAgentResult> {
  // (4) Validate frontmatter (.strict + superRefine). Throws on unknown keys
  //     (incl. `name`), baked secrets, and env tokens in literal positions.
  const parsed = dotAgentSchema.parse(rawData);

  // (5) Render the in-memory `agent/` tree.
  const target = createRenderTarget();
  renderAgentTree(target, input.agentRoot, parsed, body, { requireDescription: false });

  // (6) Build the memory source. `rootDir` improves error messages.
  const source = createMemoryProjectSource({
    files: target.files,
    directories: target.directories,
    rootDir: toPosix(input.agentRoot),
  } satisfies MemoryProjectSourceInput) as unknown as ProjectSource;

  // (9) Precedence check against a coexisting real `agent/` directory.
  //     TODO(precedence): stat the real agent/ via a disk source; if present and
  //     !overlay -> throw DISCOVER_AMBIGUOUS_AGENT_SOURCE; if overlay -> discover
  //     the disk agent/ FIRST, then re-run with the memory tree overlaid and
  //     hard-error on any colliding logicalPath. Omitted from this reference to
  //     keep the happy path legible; the algorithm is specified in §11.
  if (input.overlay) {
    // ASSUMPTION: overlay merges two DiscoverAgentResults. Left as TODO.
    throw new LoaderError("NOT_IMPLEMENTED", "overlay:true merge is specified in §11 but stubbed in this reference.");
  }

  // (7) Run the REAL, UNMODIFIED discoverAgent over the memory tree.
  const result = (await discoverAgent({
    agentRoot: input.agentRoot,
    appRoot: input.appRoot,
    source,
  } as never)) as DiscoverAgentResult;

  // (8) Post-synthesis uniqueness check across inline + $ref'd + discovered
  //     logicalPaths (catches flatten collisions the per-file `put` cannot see,
  //     e.g. tools/a/b.ts and tools/a-b.ts both flatten to tool "a-b").
  assertUniqueLogicalPaths(result.manifest);

  return result;
}

/**
 * Render every frontmatter block into files under `agentRoot`. This is the heart
 * of the adapter; each block maps 1:1 to a directory slot the real walker knows.
 */
function renderAgentTree(
  target: RenderTarget,
  agentRoot: string,
  agent: DotAgent | z.infer<typeof dotAgentInlineSubagentSchema>,
  body: string,
  opts: { requireDescription: boolean },
): void {
  // --- instructions: body -> instructions.md; then `instructions:` entries ---
  const hasBody = body.trim().length > 0;
  const extraInstructions = (agent as DotAgent).instructions ?? [];
  if (hasBody) {
    put(target, agentRoot, "instructions.md", body);
  } else if (extraInstructions.length === 0) {
    // Mirror the directory form: the real walker emits this exact code, but we
    // fail fast with the same code so the author sees it at the frontmatter.
    throw new LoaderError(
      "DISCOVER_REQUIRED_INSTRUCTIONS_MISSING",
      "A .agent must have a markdown body OR an `instructions:` entry.",
    );
  }
  extraInstructions.forEach((entry, i) => {
    // Alphabetical order is what the walker uses; NN prefix pins it.
    const nn = String(i + 1).padStart(2, "0");
    if (typeof entry === "string") {
      put(target, agentRoot, posix.join("instructions", `${nn}-extra.md`), entry);
    } else {
      // { $ref: "./x.md" } | { $ref: "./x.ts" } -> re-export/copy under instructions/
      renderRefEntry(target, agentRoot, posix.join("instructions", `${nn}-ref`), entry.$ref);
    }
  });

  // --- agent.ts config module ------------------------------------------------
  if (agent.agent !== undefined) {
    if (opts.requireDescription) {
      const desc = "$ref" in agent.agent ? undefined : agent.agent.description;
      if (desc === undefined) {
        throw new LoaderError(
          "DISCOVER_SUBAGENT_DESCRIPTION_REQUIRED",
          "A subagent's `agent.description` is required (surfaced to the parent as the delegate tool description).",
        );
      }
    }
    put(target, agentRoot, "agent.ts", renderAgentConfigModule(agent.agent));
  }
  // If `agent:` is omitted, no agent.ts is rendered -> eve applies its default
  // model. (Verified: model defaults to anthropic/claude-sonnet-5 when omitted.)

  // --- tools/<k>.ts ----------------------------------------------------------
  for (const [key, tool] of Object.entries((agent as DotAgent).tools ?? {})) {
    validateSlug(key, TOOL_SLUG_PATTERN, "tool", { allowSlashes: true });
    put(target, agentRoot, posix.join("tools", `${key}.ts`), renderToolModule(key, tool));
  }

  // --- skills/<k>.md|ts ------------------------------------------------------
  for (const [key, skill] of Object.entries((agent as DotAgent).skills ?? {})) {
    // Skill keys keep `/` (name = strip skills/ prefix; slashes preserved).
    renderSkillEntry(target, agentRoot, key, skill);
  }

  // --- connections/<k>.ts ----------------------------------------------------
  for (const [key, conn] of Object.entries((agent as DotAgent).connections ?? {})) {
    validateSlug(key, CONNECTION_SLUG_PATTERN, "connection", { allowSlashes: false });
    put(target, agentRoot, posix.join("connections", `${key}.ts`), renderConnectionModule(key, conn));
  }

  // --- subagents/<k>/** (recursive) -----------------------------------------
  for (const [key, sub] of Object.entries((agent as DotAgent).subagents ?? {})) {
    renderSubagent(target, agentRoot, key, sub);
  }

  // --- sandbox/sandbox.ts + sandbox/workspace/** -----------------------------
  if ((agent as DotAgent).sandbox !== undefined) {
    renderSandbox(target, agentRoot, (agent as DotAgent).sandbox!);
  }

  // --- hooks/<k>.ts, lib/<k>.ts (executable-only; $ref per key) --------------
  for (const [key, ref] of Object.entries((agent as DotAgent).hooks ?? {})) {
    validateSlug(key, HOOK_SLUG_PATTERN, "hook", { allowSlashes: true });
    renderRefEntry(target, agentRoot, posix.join("hooks", key), ref.$ref);
  }
  for (const [key, ref] of Object.entries((agent as DotAgent).lib ?? {})) {
    renderRefEntry(target, agentRoot, posix.join("lib", key), ref.$ref);
  }

  // --- ROOT-ONLY slots: channels/, schedules/ --------------------------------
  // Present only on the root schema; on an inline subagent these keys are absent
  // by construction (dotAgentInlineSubagentSchema omits them), so this narrows
  // safely.
  const rootAgent = agent as DotAgent;
  for (const [key, channel] of Object.entries(rootAgent.channels ?? {})) {
    validateSlug(key, CHANNEL_SLUG_PATTERN, "channel", { allowSlashes: false });
    put(target, agentRoot, posix.join("channels", `${key}.ts`), renderChannelModule(key, channel));
  }
  for (const [key, schedule] of Object.entries(rootAgent.schedules ?? {})) {
    renderScheduleEntry(target, agentRoot, key, schedule);
  }
}

// =============================================================================
// SECTION 5 — LEAF RENDERERS (module/markdown text generators)
//
// Each renderer returns the exact `.ts`/`.md` a human would author, so the
// walker + compiler treat it as authored data. Where the generated body calls
// into shipped eve runtime (defineBashTool, webFetch, eveChannel, ...), house
// rule #7 holds: no author-supplied logic is generated, only a call into eve.
// =============================================================================

/** agent.ts — `export default defineAgent({...})` OR a re-export for `$ref`. */
function renderAgentConfigModule(config: z.infer<typeof agentConfigSchema>): string {
  if ("$ref" in config) {
    // Full escape hatch: re-export the referenced config module verbatim.
    const { specifier, exportName } = splitRef(config.$ref);
    const imported = exportName ?? "default";
    return [
      `// GENERATED from .agent \`agent.$ref\` — re-export of an executable config module.`,
      `export { ${imported === "default" ? "default" : `${imported} as default`} } from ${JSON.stringify(specifier)};`,
      "",
    ].join("\n");
  }

  // Inline: lower `${env:*}` and `$ref` model leaves into a defineAgent literal.
  // We serialize the JSON-safe subset directly; model/compaction.model/outputSchema
  // that are `$ref`s become imported symbols.
  const imports: string[] = [];
  const model = renderModelExpr(config.model, imports, "model");
  const compactionModel = config.compaction?.model
    ? renderModelExpr(config.compaction.model, imports, "compactionModel")
    : undefined;
  const outputSchema =
    config.outputSchema && "$ref" in (config.outputSchema as object)
      ? renderRefExpr((config.outputSchema as { $ref: string }).$ref, imports, "outputSchema")
      : config.outputSchema
        ? JSON.stringify(config.outputSchema)
        : undefined;

  // Build the object literal. `${env:*}` tokens survive as string literals and
  // are resolved at runtime by eve (never expanded here).
  const fields: string[] = [];
  if (model) fields.push(`  model: ${model},`);
  if (config.reasoning) fields.push(`  reasoning: ${JSON.stringify(config.reasoning)},`);
  if (config.modelContextWindowTokens) fields.push(`  modelContextWindowTokens: ${config.modelContextWindowTokens},`);
  if (config.modelOptions) fields.push(`  modelOptions: ${JSON.stringify(config.modelOptions)},`);
  if (config.limits) fields.push(`  limits: ${JSON.stringify(config.limits)},`);
  if (config.compaction) {
    const c = { ...config.compaction } as Record<string, unknown>;
    delete c.model; // handled separately (may be a $ref import)
    const parts = Object.keys(c).length ? `...${JSON.stringify(c)},` : "";
    fields.push(`  compaction: { ${parts}${compactionModel ? ` model: ${compactionModel},` : ""} },`);
  }
  if (outputSchema) fields.push(`  outputSchema: ${outputSchema},`);
  if (config.experimental) fields.push(`  experimental: ${JSON.stringify(config.experimental)},`);
  if (config.build) fields.push(`  build: ${JSON.stringify(config.build)},`);
  if (config.description) fields.push(`  description: ${JSON.stringify(config.description)},`);

  return [
    `// GENERATED from .agent frontmatter \`agent:\` block. Do not edit by hand.`,
    `import { defineAgent } from "eve";`,
    ...imports,
    ``,
    `export default defineAgent({`,
    ...fields,
    `});`,
    ``,
  ].join("\n");
}

/** model leaf: gateway string literal, or an imported LanguageModel symbol. */
function renderModelExpr(
  model: string | { $ref: string } | undefined,
  imports: string[],
  hint: string,
): string | undefined {
  if (model === undefined) return undefined;
  if (typeof model === "string") return JSON.stringify(model); // gateway id (may hold ${env:*}? no — model is literal)
  return renderRefExpr(model.$ref, imports, hint);
}

/** Turn a `$ref` into an imported identifier, appending the import statement. */
function renderRefExpr(ref: string, imports: string[], hint: string): string {
  const { specifier, exportName } = splitRef(ref);
  const local = `__${hint}${imports.length}`;
  imports.push(
    exportName
      ? `import { ${exportName} as ${local} } from ${JSON.stringify(specifier)};`
      : `import ${local} from ${JSON.stringify(specifier)};`,
  );
  return local;
}

/**
 * tools/<k>.ts. Three sanctioned shapes; each renders a module wrapping shipped
 * eve runtime (no new tool executor is invented — the rejected D-path).
 */
function renderToolModule(key: string, tool: z.infer<typeof toolSchema>): string {
  // 1) $ref -> re-export the referenced defineTool (with optional #named export).
  if ("$ref" in tool) {
    const { specifier, exportName } = splitRef(tool.$ref);
    const imported = exportName ?? "default";
    return [
      `// GENERATED tool "${key}" — re-export of a referenced defineTool module.`,
      `export { ${imported === "default" ? "default" : `${imported} as default`} } from ${JSON.stringify(specifier)};`,
      "",
    ].join("\n");
  }

  // 2) run.bash -> defineBashTool (shipped sandbox shell primitive).
  if ("run" in tool && "bash" in tool.run) {
    const approval = renderApproval((tool as { approval?: "never" | "always" | "once" }).approval);
    return [
      `// GENERATED tool "${key}" — inline bash. Wraps shipped defineBashTool; no author logic.`,
      `import { defineBashTool } from "eve/tools"; // VERIFIED public export (public/tools/index.ts:37)`,
      approval.import,
      ``,
      `export default defineBashTool({`,
      `  description: ${JSON.stringify(tool.description)},`,
      approval.field,
      `});`,
      ``,
    ]
      .filter(Boolean)
      .join("\n");
  }

  // 3) run.http -> defineTool whose execute is a thin wrapper over shipped webFetch.
  //    The wrapper substitutes {{input.*}} from VALIDATED input and resolves
  //    ${env:*} at runtime — all inside shipped eve code, never here.
  const http = (tool as z.infer<typeof inlineHttpToolSchema>).run.http;
  const approval = renderApproval((tool as { approval?: "never" | "always" | "once" }).approval);
  const inputSchema = (tool as z.infer<typeof inlineHttpToolSchema>).inputSchema;
  return [
    `// GENERATED tool "${key}" — inline http. execute delegates to shipped webFetch; no author logic.`,
    `import { defineTool } from "eve/tools"; // VERIFIED public export (public/tools/index.ts:9)`,
    `import { webFetch } from "eve/tools/defaults"; // VERIFIED public ToolDefinition (public/tools/defaults.ts:53)`,
    `import { fromJsonSchema } from "eve/tools/schema"; // UNVERIFIED: no ./tools/schema export at HEAD — confirm the JSON-Schema->validator adapter`,
    approval.import,
    ``,
    `// The HTTP spec is DATA. webFetch performs {{input.*}} substitution from the`,
    `// validated input object and resolves \${env:*} at call time.`,
    `const __spec = ${JSON.stringify(http)} as const;`,
    ``,
    `export default defineTool({`,
    `  description: ${JSON.stringify(tool.description)},`,
    inputSchema ? `  inputSchema: fromJsonSchema(${JSON.stringify(inputSchema)}),` : `  // no inputSchema`,
    approval.field,
    `  async execute(input, ctx) {`,
    `    // NOTE: webFetch is a ToolDefinition object (not a bare fn). Exact wrapping`,
    `    // mechanics — spread { ...webFetch } vs. call webFetch.execute(...) — to be`,
    `    // confirmed against the shipped shape; the capability (a shipped web fetch`,
    `    // tool authors wrap) is VERIFIED (public/tools/defaults.ts:53).`,
    `    return webFetch.execute({ ...__spec, ...input }, ctx);`,
    `  },`,
    `});`,
    ``,
  ]
    .filter(Boolean)
    .join("\n");
}

/** approval enum -> `{ import, field }` referencing shipped eve/tools/approval. */
function renderApproval(approval: "never" | "always" | "once" | undefined): { import: string; field: string } {
  if (!approval) return { import: "", field: "" };
  return {
    import: `import { ${approval} } from "eve/tools/approval";`,
    field: `  approval: ${approval}(),`,
  };
}

/** skills/<k>.md (inline / object) or via $ref / dir. */
function renderSkillEntry(target: RenderTarget, agentRoot: string, key: string, skill: z.infer<typeof skillSchema>): void {
  if (typeof skill === "string") {
    // Raw markdown body (frontmatter-less) -> lowered by real lowerSkillMarkdown.
    put(target, agentRoot, posix.join("skills", `${key}.md`), skill);
    return;
  }
  if ("$ref" in skill && "dir" in skill) {
    // Skill PACKAGE dir -> real discoverSkills package path -> SkillPackageSourceRef.
    // TODO(refdir): register the referenced directory tree into the memory source
    // (or composite disk source) so discoverSkills walks it and produces the
    // package ref (skillId, assetsPath, referencesPath, scriptsPath).
    target.directories.push(posix.join(toPosix(agentRoot), "skills", key));
    return;
  }
  if ("$ref" in skill) {
    renderRefEntry(target, agentRoot, posix.join("skills", key), skill.$ref);
    return;
  }
  // Inline object: assemble frontmatter + body, lowered identically to a file.
  const fm: Record<string, unknown> = {};
  if (skill.description) fm.description = skill.description;
  if (skill.license) fm.license = skill.license;
  if (skill.metadata) fm.metadata = skill.metadata;
  if (skill.files) fm.files = skill.files;
  const frontmatter = Object.keys(fm).length ? `---\n${toYaml(fm)}---\n` : "";
  put(target, agentRoot, posix.join("skills", `${key}.md`), `${frontmatter}${skill.body}\n`);
}

/** connections/<k>.ts calling defineMcpClientConnection / defineOpenAPIConnection. */
function renderConnectionModule(key: string, conn: z.infer<typeof connectionSchema>): string {
  if ("$ref" in conn) {
    const { specifier, exportName } = splitRef(conn.$ref);
    const imported = exportName ?? "default";
    return [
      `// GENERATED connection "${key}" — re-export of a referenced connection module.`,
      `export { ${imported === "default" ? "default" : `${imported} as default`} } from ${JSON.stringify(specifier)};`,
      "",
    ].join("\n");
  }
  const isOpenApi = "protocol" in conn && conn.protocol === "openapi";
  const factory = isOpenApi ? "defineOpenAPIConnection" : "defineMcpClientConnection";
  // The connection descriptor is JSON-serializable data (declarative auth only);
  // `${env:*}` tokens in auth/headers/url survive as literals and resolve at runtime.
  return [
    `// GENERATED connection "${key}". connectionName is path-derived (= "${key}").`,
    `import { ${factory} } from "eve/connections";`,
    ``,
    `export default ${factory}(${JSON.stringify(conn)});`,
    ``,
  ].join("\n");
}

/** channels/<k>.ts — $ref, disableRoute(), or eveChannel(preset). */
function renderChannelModule(key: string, channel: z.infer<typeof channelSchema>): string {
  if ("$ref" in channel) {
    const { specifier, exportName } = splitRef(channel.$ref);
    const imported = exportName ?? "default";
    return [
      `// GENERATED channel "${key}" — re-export of a referenced channel module.`,
      `export { ${imported === "default" ? "default" : `${imported} as default`} } from ${JSON.stringify(specifier)};`,
      "",
    ].join("\n");
  }
  if ("disabled" in channel) {
    return [
      `// GENERATED channel "${key}" — disabled.`,
      `import { disableRoute } from "eve/channels";`,
      ``,
      `export default disableRoute();`,
      ``,
    ].join("\n");
  }
  // preset: "eve" -> eveChannel({ auth: [...] }) with named built-in auth policies.
  const authImports = (channel.auth ?? []).map((a) => a).join(", ");
  const authCalls = (channel.auth ?? []).map((a) => `${a}()`).join(", ");
  const rest: Record<string, unknown> = {};
  if (channel.cors !== undefined) rest.cors = channel.cors;
  if (channel.uploadPolicy !== undefined) rest.uploadPolicy = channel.uploadPolicy;
  const restJson = Object.keys(rest).length ? `, ...${JSON.stringify(rest)}` : "";
  return [
    `// GENERATED channel "${key}" — eve preset. Custom auth callbacks require $ref.`,
    `import { eveChannel } from "eve/channels/eve";`,
    authImports ? `import { ${authImports} } from "eve/channels/auth";` : "",
    ``,
    `export default eveChannel({ auth: [${authCalls}]${restJson} });`,
    ``,
  ]
    .filter(Boolean)
    .join("\n");
}

/** schedules/<k>.md ({cron,prompt}) or $ref .ts. Keys keep `/`. */
function renderScheduleEntry(target: RenderTarget, agentRoot: string, key: string, schedule: z.infer<typeof scheduleSchema>): void {
  if ("$ref" in schedule) {
    renderRefEntry(target, agentRoot, posix.join("schedules", key), schedule.$ref);
    return;
  }
  // Markdown schedule: cron frontmatter + prompt body (hasRun:false).
  const md = `---\ncron: ${JSON.stringify(schedule.cron)}\n---\n${schedule.prompt}\n`;
  put(target, agentRoot, posix.join("schedules", `${key}.md`), md);
}

/** sandbox/sandbox.ts + sandbox/workspace/**. */
function renderSandbox(target: RenderTarget, agentRoot: string, sandbox: z.infer<typeof sandboxSchema>): void {
  renderRefEntry(target, agentRoot, posix.join("sandbox", "sandbox"), sandbox.$ref);
  for (const [wsPath, contents] of Object.entries(sandbox.workspace ?? {})) {
    // Contents may hold ${env:*}, resolved at mount (verbatim in the manifest).
    put(target, agentRoot, posix.join("sandbox", "workspace", wsPath), contents);
  }
}

/** subagents/<k>/** — inline (recursive), $ref .agent, $ref dir, or remote. */
function renderSubagent(target: RenderTarget, agentRoot: string, key: string, sub: unknown): void {
  const subRoot = posix.join(toPosix(agentRoot), "subagents", key);

  if (isRefDir(sub)) {
    // Existing agent/-style directory -> register for the real discoverSubagents.
    // TODO(refdir): mount the referenced directory into the source at subRoot.
    target.directories.push(subRoot);
    return;
  }
  if (isRef(sub)) {
    // ./x.agent -> recursively LOAD that file and render its tree at subRoot.
    // TODO(nested-file): read the referenced .agent, matter-split, validate with
    // dotAgentInlineSubagentSchema, and renderAgentTree(...) rooted at subRoot
    // with requireDescription:true. Left as a stub to bound this reference.
    throw new LoaderError("NOT_IMPLEMENTED", `subagent "${key}" via { $ref } is specified in §8 but stubbed here.`);
  }
  if (isRemote(sub)) {
    // Remote peer -> render the remote config module (real normalizeRemoteAgentDefinition).
    put(
      target,
      subRoot.slice(toPosix(agentRoot).length + 1), // logicalPath relative to agentRoot
      "", // placeholder; see note below
      "",
    );
    // NOTE: `put` expects an agentRoot + logicalPath; for nested trees we render
    // relative to the SAME agentRoot so the walker's recursion sees them. The
    // remote module is a tiny config export:
    const rel = posix.join("subagents", key, "agent.ts");
    // Overwrite the placeholder we just claimed with the real content:
    target.files[posix.join(toPosix(agentRoot), rel)] = renderRemoteSubagentModule(sub as z.infer<typeof remoteSubagentSchema>);
    return;
  }

  // Inline `.agent`-shaped object: validate + recurse. A subagent REQUIRES
  // agent.description and MUST NOT declare channels/schedules (schema-forbidden).
  const parsedSub = dotAgentInlineSubagentSchema.parse(sub);
  renderAgentTree(
    // Recurse with a *nested* agentRoot so all leaves land under subagents/<key>/.
    { ...target, claimedLogicalPaths: target.claimedLogicalPaths },
    subRoot,
    parsedSub,
    // Inline subagents have no markdown body; instructions must come via
    // `instructions:` entries (the walker will error if none exist).
    "",
    { requireDescription: true },
  );
}

/** subagents/<k>/agent.ts for a remote peer. */
function renderRemoteSubagentModule(remote: z.infer<typeof remoteSubagentSchema>): string {
  // Remote config is DATA; ${env:*} in auth/headers resolves at runtime.
  return [
    `// GENERATED remote subagent — no local slots allowed (normalizeRemoteAgentDefinition).`,
    `const remote = ${JSON.stringify(remote)} as const;`,
    `export default remote;`,
    ``,
  ].join("\n");
}

// =============================================================================
// SECTION 6 — `.agents` FLEET RENDER + DISCOVER
// =============================================================================

async function renderFleetAndDiscover(rawData: Record<string, unknown>, input: LoadDotAgentInput): Promise<DiscoverAgentResult> {
  const fleet = dotAgentsFleetSchema.parse(rawData);

  // F2. Build the delegation graph. Default = root -> every other member.
  const graph = resolveFleetGraph(fleet);
  assertDagRootedAt(fleet.root, graph, Object.keys(fleet.agents));

  const target = createRenderTarget();

  // F3. Render the ROOT member at agentRoot; render each edge child under
  //     <parent>/subagents/<childKey>/**, recursively (dedupe child by key).
  //     Shared connections + `defaults` are merged into each local member.
  renderFleetMember(target, input, fleet, fleet.root, input.agentRoot, /* isRoot */ true, new Set());

  const source = createMemoryProjectSource({
    files: target.files,
    directories: target.directories,
    rootDir: toPosix(input.agentRoot),
  } satisfies MemoryProjectSourceInput) as unknown as ProjectSource;

  // F4. One discoverAgent over the whole tree -> the root manifest already
  //     carries the nested LocalSubagentSourceRef graph; compileSubagentGraph
  //     flattens it downstream. No new graph runtime.
  const result = (await discoverAgent({
    agentRoot: input.agentRoot,
    appRoot: input.appRoot,
    source,
  } as never)) as DiscoverAgentResult;

  assertUniqueLogicalPaths(result.manifest);
  return result;
}

/** Render one member (root or child) and recurse into its graph edges. */
function renderFleetMember(
  target: RenderTarget,
  input: LoadDotAgentInput,
  fleet: DotAgentsFleet,
  memberKey: string,
  memberRoot: string,
  isRoot: boolean,
  rendered: Set<string>,
): void {
  if (rendered.has(memberKey)) return; // a child referenced by multiple parents renders once
  rendered.add(memberKey);

  const member = (fleet.agents as Record<string, unknown>)[memberKey];

  // TODO(fleet-member-forms): handle the four Member forms:
  //   - inline `.agent`-shaped: merge `defaults` UNDER member.agent, attach
  //     shared connections (unless inheritConnections:false), require
  //     agent.description for non-root, then renderAgentTree(...) at memberRoot.
  //   - { $ref: "./x.agent" }: load+render that file's tree at memberRoot; KEY
  //     wins as the fleet-local id (basename does not override).
  //   - { $ref: "./agents/x/", dir:true }: mount the existing agent/ dir.
  //   - remote: render remote config module (no local slots).
  // Only the inline path is sketched here to keep the reference bounded.
  if (isInlineMember(member)) {
    const merged = mergeDefaults(fleet.defaults, member as Record<string, unknown>);
    const withShared = attachSharedConnections(fleet, member as Record<string, unknown>, merged);
    const parsed = dotAgentInlineMemberSchema.parse(withShared);
    renderAgentTree(target, memberRoot, parsed as never, /* no body */ "", { requireDescription: !isRoot });

    // Fleet channels attach to the ROOT member only.
    if (isRoot && fleet.channels) {
      for (const [key, channel] of Object.entries(fleet.channels)) {
        validateSlug(key, CHANNEL_SLUG_PATTERN, "channel", { allowSlashes: false });
        put(target, memberRoot, posix.join("channels", `${key}.ts`), renderChannelModule(key, channel));
      }
    }
  } else {
    throw new LoaderError("NOT_IMPLEMENTED", `Fleet member "${memberKey}" form is specified in §4 but stubbed here.`);
  }

  // Recurse into edges: A->B renders B under <memberRoot>/subagents/<B>.
  const edges = resolveFleetGraph(fleet)[memberKey] ?? [];
  for (const edge of edges) {
    const childKey = typeof edge === "string" ? edge : edge.id;
    const as = typeof edge === "string" ? "subagent" : edge.as ?? "subagent";
    if (as === "remote") continue; // rendered as a remote node, not a subtree
    const childRoot = posix.join(toPosix(memberRoot), "subagents", childKey);
    renderFleetMember(target, input, fleet, childKey, childRoot, /* isRoot */ false, rendered);
  }
}

/** Default graph = root delegates to every other member as a subagent. */
function resolveFleetGraph(fleet: DotAgentsFleet): Record<string, Array<string | { id: string; as?: "subagent" | "remote" }>> {
  if (fleet.graph) return fleet.graph as never;
  const others = Object.keys(fleet.agents).filter((k) => k !== fleet.root);
  return { [fleet.root]: others };
}

/** DAG rooted at `root`: cycle -> hard error; unreachable -> warning (TODO). */
function assertDagRootedAt(
  root: string,
  graph: Record<string, Array<string | { id: string; as?: string }>>,
  allKeys: string[],
): void {
  const visiting = new Set<string>();
  const done = new Set<string>();
  const childrenOf = (k: string) => (graph[k] ?? []).map((e) => (typeof e === "string" ? e : e.id));
  const dfs = (node: string): void => {
    if (done.has(node)) return;
    if (visiting.has(node)) {
      throw new LoaderError("DISCOVER_SUBAGENT_CYCLE", `Delegation cycle detected at "${node}".`);
    }
    visiting.add(node);
    for (const child of childrenOf(node)) dfs(child);
    visiting.delete(node);
    done.add(node);
  };
  dfs(root);
  // TODO(orphans): keys in allKeys not in `done` -> DISCOVER_ORPHAN_FLEET_AGENT
  // (warning; excluded from the compiled graph unless an additional entry point).
  void allKeys;
}

/** Merge fleet `defaults` UNDER a member's agent block (member-local wins). */
function mergeDefaults(defaults: unknown, member: Record<string, unknown>): Record<string, unknown> {
  if (!defaults) return member;
  const memberAgent = (member.agent as Record<string, unknown> | undefined) ?? {};
  // Shallow merge is sufficient for the declarative scalar subset; nested
  // objects (limits, compaction) TODO: deep-merge with member precedence.
  return { ...member, agent: { ...(defaults as object), ...memberAgent } };
}

/** Resolve `connections: { linear: "shared" }` and `{ from:"shared", as:"linear" }`. */
function attachSharedConnections(
  fleet: DotAgentsFleet,
  member: Record<string, unknown>,
  merged: Record<string, unknown>,
): Record<string, unknown> {
  // TODO(shared-connections): expand "shared" sentinels and { from:"shared" }
  // renames against fleet.connections, unless member.inheritConnections === false.
  // Tools/skills are intentionally NOT shared (subagent isolation, house rule #7).
  void fleet;
  void member;
  return merged;
}

// =============================================================================
// SECTION 7 — SHARED HELPERS
// =============================================================================

/** `{ $ref: "path#name" }` -> `{ specifier, exportName? }`. */
function splitRef(ref: string): { specifier: string; exportName?: string } {
  const hash = ref.indexOf("#");
  if (hash === -1) return { specifier: ref };
  return { specifier: ref.slice(0, hash), exportName: ref.slice(hash + 1) || undefined };
}

/**
 * Register a `$ref` at a target logicalPath by rendering a re-export wrapper.
 * The wrapper's extension is inferred from the referenced file so the walker
 * classifies it correctly (.md -> markdown lowering; .ts -> module).
 *
 * ASSUMPTION: referenced bytes are made readable to the memory source (inlined
 * or via a composite disk fallback — see RenderTarget doc). This function only
 * writes the wrapper; the byte-availability of the *target* of the $ref is the
 * composite-source concern flagged above.
 */
function renderRefEntry(target: RenderTarget, agentRoot: string, logicalBase: string, ref: string): void {
  const { specifier, exportName } = splitRef(ref);
  const ext = posix.extname(specifier).toLowerCase();
  if (ext === ".md") {
    // TODO(ref-md): inline the referenced markdown bytes so lowerX sees them.
    // For a wrapper we cannot "re-export" markdown; the memory source must serve
    // the referenced file's content at `${logicalBase}.md`.
    put(target, agentRoot, `${logicalBase}.md`, `<!-- $ref -> ${specifier} (markdown bytes inlined at build) -->\n`);
    return;
  }
  if (ext === ".json") {
    // TODO(ref-json): read + inline the JSON as data.
    put(target, agentRoot, `${logicalBase}.json`, `{}`);
    return;
  }
  // Module: emit a re-export wrapper so identity is path-derived at logicalBase.
  const imported = exportName ?? "default";
  put(
    target,
    agentRoot,
    `${logicalBase}.ts`,
    [
      `// GENERATED re-export wrapper for $ref "${ref}".`,
      `export { ${imported === "default" ? "default" : `${imported} as default`} } from ${JSON.stringify(specifier)};`,
      "",
    ].join("\n"),
  );
}

/** Validate a frontmatter map KEY against a real eve slug pattern. */
function validateSlug(
  key: string,
  pattern: RegExp,
  kind: string,
  opts: { allowSlashes: boolean },
): void {
  const segments = opts.allowSlashes ? key.split("/") : [key];
  for (const seg of segments) {
    if (!pattern.test(seg)) {
      throw new LoaderError(
        "DISCOVER_INVALID_SLUG",
        `Invalid ${kind} key segment "${seg}" in "${key}" (must match ${pattern}).`,
      );
    }
  }
}

/**
 * Post-synthesis uniqueness check across inline + $ref'd + discovered
 * logicalPaths. Catches flatten collisions (tools/a/b.ts and tools/a-b.ts both
 * compile to tool "a-b") that per-file rendering cannot see. Walks the manifest
 * SourceRef arrays that carry `logicalPath`.
 */
function assertUniqueLogicalPaths(manifest: AgentSourceManifest): void {
  const seen = new Set<string>();
  const arrays = ["tools", "skills", "channels", "connections", "schedules", "instructions", "hooks", "lib"] as const;
  for (const arr of arrays) {
    const refs = (manifest[arr] as ReadonlyArray<{ logicalPath?: string }> | undefined) ?? [];
    for (const ref of refs) {
      if (!ref.logicalPath) continue;
      if (seen.has(ref.logicalPath)) {
        throw new LoaderError(
          "DISCOVER_DUPLICATE_LOGICAL_PATH",
          `Two sources resolved to the same logicalPath "${ref.logicalPath}".`,
        );
      }
      seen.add(ref.logicalPath);
    }
  }
  // NOTE: subagent trees carry their own manifests; a full check recurses into
  // manifest.subagents[].manifest. TODO(recurse-uniqueness).
}

/** Minimal YAML emitter for the small frontmatter maps we synthesize. */
function toYaml(obj: Record<string, unknown>): string {
  // TODO(yaml): use eve's vendored YAML serializer for full fidelity. This is a
  // deliberately tiny scalar/one-level emitter sufficient for skill frontmatter.
  return (
    Object.entries(obj)
      .map(([k, v]) => `${k}: ${typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v)}`)
      .join("\n") + "\n"
  );
}

// --- narrow type guards for the union member shapes (used by renderers) -------
function isRef(v: unknown): v is { $ref: string } {
  return !!v && typeof v === "object" && "$ref" in (v as object) && !("dir" in (v as object));
}
function isRefDir(v: unknown): v is { $ref: string; dir: true } {
  return !!v && typeof v === "object" && "$ref" in (v as object) && "dir" in (v as object);
}
function isRemote(v: unknown): v is z.infer<typeof remoteSubagentSchema> {
  return !!v && typeof v === "object" && (v as { kind?: unknown }).kind === "remote";
}
function isInlineMember(v: unknown): boolean {
  return !!v && typeof v === "object" && !isRef(v) && !isRefDir(v) && !isRemote(v);
}

/*
 * =============================================================================
 * ACCEPTANCE CONTRACT (MANIFEST MAPPING — abbreviated; full table in the spec)
 * -----------------------------------------------------------------------------
 * Every format key -> rendered memory path -> REAL normalizer -> SourceRef:
 *   markdown BODY            -> instructions.md          -> lowerInstructionsMarkdown -> MarkdownSourceRef<InstructionsDefinition>
 *   agent:                   -> agent.ts                 -> normalizeAgentDefinition  -> ModuleSourceRef (configModule)
 *   tools.<k> {$ref|bash|http} -> tools/<k>.ts           -> normalize-tool           -> ModuleSourceRef
 *   skills.<k>               -> skills/<k>.md|ts|/        -> lowerSkillMarkdown / discoverSkills -> Markdown|Module|SkillPackageSourceRef
 *   connections.<k>          -> connections/<k>.ts        -> normalize-connection     -> ConnectionSourceRef(connectionName=k)
 *   channels.<k>             -> channels/<k>.ts           -> normalize-channel        -> ChannelSourceRef
 *   schedules.<k> {cron,prompt} -> schedules/<k>.md       -> lowerScheduleMarkdown    -> MarkdownSourceRef<ScheduleDefinition>
 *   sandbox.$ref / workspace -> sandbox/sandbox.ts, sandbox/workspace/** -> normalize-sandbox -> Sandbox(+Workspace)SourceRef
 *   hooks.<k>/lib.<k> {$ref} -> hooks/<k>.ts, lib/<k>.ts  -> normalize-hook / lib      -> ModuleSourceRef / LibSourceRef
 *   subagents.<k>            -> subagents/<k>/**          -> discoverSubagents -> compileSubagentGraph -> LocalSubagentSourceRef
 *   .agents root/graph/defaults/connections -> rendered member trees + edges -> discoverAgent -> nested manifests
 *   ${env:*} anywhere        -> preserved verbatim; resolved at runtime; never baked.
 *
 * CI GATE (round-trip, provable not asserted): for any file,
 *   compile(discover(render(file))) === compile(discover(ejected_dir))  byte-for-byte,
 * because both flow through the identical discoverAgent + compileAgentManifest.
 * =============================================================================
 */
