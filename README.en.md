# kook-memory-bridge

[中文 README](README.md) · [Hindsight matrix](docs/hindsight-feature-matrix.md) · [Verification](docs/verification.md)

An encrypted long-term memory engine on KOOK, reimplementing the core memory loop of [vectorize-io/hindsight](https://github.com/vectorize-io/hindsight). **KOOK is the single source of truth; local indexes and vectors are disposable, rebuildable caches.** Dates and public tags remain readable. AES-256-GCM protects the body, private tags and retrieval hints in KOOK.

With embeddings disabled and an LLM configured, `queryPlanner=auto` can send a personal or historical query and the UTC date to the model when local evidence is insufficient. Set it to `off` to disable query planning. Optional LLM reranking is off by default. See the [Chinese upgrade and evaluation guide](docs/keyword-memory.md).

## Local studio

Device-specific facts are filtered before automatic recall. Use `node cli.js recall "workspace" --all-devices --view history` to review other devices manually. Device labels are retrieval hints and grant no access rights. Use `node cli.js mental plan default` to inspect stale references and candidate topics without generating summaries.

Run `node cli.js rebuild --dry-run` for per-channel diagnostics, `node cli.js mental audit default` for Hindsight page gaps, and `node cli.js mental maintain default` to preview shared topic excerpts offline. A confirmed plan can create or update up to three topics. Only the designated HTTP writer runs the optional `autoTopicBanks` loop. Upgrade all readers and schedulers first. Earlier builds may inject or refresh these excerpts as ordinary models.

For DSH over MCP, see [session scope, privacy and recovery](docs/reliability.md#dsh-手机端自动保存). The session watcher requires explicit `dshAutoSave: true` in the private configuration. Node 20 needs the system Zstd executable. Use `node cli.js dsh pause` and `node cli.js dsh resume` to exclude a private interval. Pending writes and status are separate from Codex.

To opt in to Codex CLI autosave, see [privacy and setup](docs/reliability.md#codex-自动保存). From a stable installation path run `KOOK_MEMORY_HOME="/existing/data/dir" node cli.js codex install`, restart Codex, then check `node cli.js codex status`. The user-level notifier covers all projects. Raw input and final output briefly travel in local process arguments. Only selected outcome sentences enter memory. Use `node cli.js codex uninstall` to remove the notification.

This branch is **0.7.0-dev.6**. The [deployment and recovery guide in Chinese](docs/reliability.md) covers a shared HTTP writer, revision checks, incremental sync, bank-scoped read tokens and manual evidence review. Run `node test/replay.mjs` for a synthetic offline benchmark, or `node cli.js evaluate /path/to/questions.jsonl default --compare-local` to test local hints on a private labelled dataset without updating the active index. Existing read tokens still cover every bank unless explicitly scoped.

Use Node.js 20 or later. Run `npm run demo` for an isolated, disposable sample or `npm start` to open an existing workspace. When no workspace is configured, the latter starts the demo. To always use a real directory, run `KOOK_MEMORY_HOME="$HOME/.dsh/kook-memory" npm start`. Open [the local dashboard](http://127.0.0.1:8787/).

![KOOK Memory graph with synthetic records](docs/studio.jpg)

Explore linked records, inspect evidence, compare recall with a DSH simulation, or preview a channel rebuild. The UI is in Chinese. Real workspaces require login. On loopback, the server creates `studio-admin.token` in the data directory if no admin token is configured. Set `KOOK_HTTP_READ_TOKEN` separately for read-only access to all banks. See the [studio guide in Chinese](docs/studio.md).

Call `kook_status({"localOnly":true})` to check the running MCP process. Run `node cli.js version` to identify the checkout on disk. Use `view=current` for active facts, `view=history` to inspect older records, or `asOf` with a timezone to evaluate effective dates. See the [upgrade guide in Chinese](docs/runtime-and-evidence.md).

## What works

- Full-history pagination and atomic cache rebuilds; stable IDs equal KOOK `msgId`
- Backward-compatible `kmb1` and structured `kmb2` MemoryUnits
- Banks, documents/chunks, world/experience/observation/opinion facts, dual timelines, entities, temporal/semantic/entity/causal links, evidence counts and source IDs
- Strict bank isolation and KOOK-persisted bank configuration, dispositions and missions
- All five retain modes: `concise`, `verbose`, `custom`, `verbatim`, `chunks`; explicit fallback to chunks without an LLM
- TEMPR-style retrieval: BM25, optional embeddings, controlled tag assistance, temporal windows/buckets, semantic-seed link expansion, RRF(k=60), multiplicative boosts and token budgets
- Cache-first automatic injection with relevance checks, source deduplication, empty results for weak matches, a 3.5-second search deadline and background vector warming
- Deterministic lexical-hash fallback, OpenAI-compatible embeddings, TEI/OpenAI-compatible reranking with RRF fallback
- Append-only and exact-strengthening observations offline; scoped LLM reconciliation with evidence and historical preservation
- Reflect-agent with bounded multi-round retrieval, decision-model evaluation, real-ID validation and evidence-only fallback when no LLM is configured
- Mental models with scoped staleness, watermarks, full/delta refresh, untouched-block preservation and page projection; at most 5 evidence IDs and 2 short history previews, chunked storage, per-model cron, min refresh intervals, after-consolidation and dry-run
- 46 upstream Defense patterns plus KOOK tokens, CJK-safe boundaries, Luhn/UUID filtering and fingerprint-only audit hits
- DSH plugin/lifecycle integration, CLI and standard MCP stdio with 14 tools, plus an optionally Bearer-authenticated localhost HTTP API

## Wire format

```text
[2026-11-15] #fact #project
kmb2:<base64(iv|authTag|json-ciphertext)>
```

The encrypted JSON includes bank, document/chunk IDs, fact type, context, occurrence and mention times, entities, links, proof count, source IDs and system payloads. Plaintext profile cards are not memory units.

## Setup

Node ≥20; no runtime npm dependencies.

```bash
git clone git@github.com:JFHSHX/kook-memory-bridge.git
cd kook-memory-bridge
npm test
node cli.js status
```

Create `~/.dsh/kook-memory/config.json` (mode 0600; override the directory with `KOOK_MEMORY_HOME`):

```json
{
  "botToken": "<KOOK bot token>",
  "channelId": "<text channel id>",
  "key": "<64 hex chars; or use passphrase+kdfSalt>",
  "embeddingProvider": "none",
  "llmBaseURL": "https://your-openai-compatible-gateway/v1",
  "llmModel": "your-model",
  "llmApiKeyEnv": "NS_API_KEY"
}
```

Provider options:

- `embeddingProvider=local`: deterministic lexical hashing, **not a neural embedding**
- `embeddingProvider=openai-compatible`: configure `embeddingBaseURL`, `embeddingModel`, `embeddingApiKeyEnv`; NVIDIA asymmetric models also use `embeddingQueryInputType=query` and `embeddingDocumentInputType=passage`; slow requests can be tuned with `embeddingTimeoutMs`
- `rerankerProvider=tei|openai-compatible`: configure `rerankerBaseURL`, `rerankerModel`, `rerankerApiKeyEnv`
- Without an LLM, reflect returns evidence only and consolidation is append-only/exact strengthening
- Optional multi-channel routing: set `channels` in config.json to route content to separate channels; without it everything goes to the main channel

```json
"channels": { "mental": "<mental-model channel id>", "exp": "<experience channel id>" }
```

`mental_model` units and their chunk messages go to `mental`; `experience` memories go to `exp`; everything else goes to the main channel. Rebuild walks every configured channel and merges results (`msgId` is globally unique, so no duplicates).

## Tools

`kook_status`, `kook_retain`, `kook_recall`, `kook_rebuild`, `kook_bank`, `kook_forget`, `kook_edit`, `kook_pin`, `kook_reflect`, `kook_consolidate`, `kook_mental_model`, `kook_directive`, `kook_pages`, `kook_http`.

```bash
dsh plugin --profile web add ~/.dsh/dsh-go/plugins/kook-memory-bridge
```

Restart the engine after code changes. Automatic capture requires `autoCapture=true` and a configured LLM. Capture runs at `turn/end`, with `turn-stopping` kept for compatibility. Set `autoCaptureFactType=experience` to route captures to the `exp` channel. Empty extractions and a narrow set of transient messages are skipped. Consolidation queues track the originating bank.

### Duplicate detection and retries

`retainDedup` defaults to `off`, preserving independent evidence across documents. `block` skips normalized exact matches among active facts with the same bank, type, event times, tags, entities, context, retrieval hints and explicit links. `reinforce` writes another record with `metadata.duplicateOf`. With `embeddingProvider=none`, duplicate checks use only local rules. If embeddings and duplicate checks are enabled, scores above or equal to `retainDedupNearThreshold` (default 0.93) surface in `similar` as suggestions. A near match can still contain a numerical correction or negation, so the new fact is retained.

The wire budget is 3980 characters including the header. Generated temporal, entity and semantic links can be pruned. Explicit links and causal edges are preserved. Only raw memory bodies can be split for transport. An oversized observation, document record or mental model fails before sending that unit. To resume a long write, repeat the same `documentId`, content and parameters. `count` and `ids` cover new messages only. `reusedIds` lists previously confirmed parts. The write lock coordinates retain calls that share a data directory on one host.

Set `autoStartRuntime=true` to manage the full runtime lifecycle. `autoConsolidate=true` explicitly enables on-demand consolidation (off by default), using the existing `kook_consolidate` path without rewriting raw facts. Configure `autoConsolidateThreshold` (10), `autoConsolidateIntervalMs` (21600000), `autoConsolidateBackoffMs` (60000), and `autoConsolidateMaxBackoffMs` (3600000).

Automatic injection returns at most 3 items and 900 tokens from 30 candidates, with `injectionTimeoutMs=3500`. It reads existing vector caches, warms missing vectors in a single-flight background task, and falls back to keyword+tag retrieval on timeout/provider failure. Semantic, BM25 and reranker scores must pass final relevance gates; raw facts and observations from the same evidence are deduplicated, and no-answer queries may inject nothing. Diagnostics contain IDs, numeric scores and fallback states, not raw prompts or memory text.

Only allowlisted generic topics can become public tags through model extraction. Explicit user `tags` remain public. Use `privateTags` for private project names. Model-generated project labels go into the encrypted retrieval hints. `kook_recall` combines explicit tags with AND, supports `/*` for descendants and `-#tag` for exclusions. Implicit topic matches alone cannot trigger injection.

## v0.4.0 second-stage capabilities

- `plugin/lib/reflect-agent.js`: bounded multi-round retrieval with a decision model, real-ID validation, answer_found/done/next_query decisions, and full tool traces.
- `plugin/lib/pages.js` + `kook_pages`: atomic Markdown generation from mental models, safe reads, and stale-driven background refresh.
- `plugin/lib/consolidation-state.js`: persistent state machine, cross-process locking, failure recovery, and exact/near-duplicate grouping.
- `plugin/lib/http-server.js` + `standalone/http.mjs`: tool discovery, generic execution, memory/model/page routes, and optional Bearer authentication.
- `standalone/cron.mjs` and the full scheduler: per-model `refresh_cron`, `full_refresh_cron`, `refresh_after_consolidation`, minimum refresh intervals, dry-run, and dynamic next-run calculation.

## Standalone Mental Model scheduler

Runs as an independent Node.js process without the Hindsight API, DSH `schedule_create`, or agent sessions. It provides hourly stale/delta checks, a weekly full-refresh gate, failure pausing and manual-success recovery:

```bash
node standalone/index.mjs --status
node standalone/index.mjs --once delta
node standalone/index.mjs --once full
node standalone/index.mjs --daemon
```

Reasoning models can set `llmDisableThinking=true` to send `chat_template_kwargs.enable_thinking=false`. Mental Model requests accept `mentalModelTimeoutMs` (default 120000). See [standalone/README.md](standalone/README.md).

## CLI and MCP

```bash
node cli.js retain "User prefers Vue" fact,project chunks
node cli.js recall "preference"
node cli.js recall "preference" default --relevant-only
node cli.js explain "preference"
node cli.js rebuild --dry-run
node cli.js reflect "What does the user prefer?"
node cli.js consolidate
node cli.js rebuild

node plugin/bin/mcp-stdio.js
```

MCP supports `initialize`, `ping`, `tools/list`, and `tools/call` over stdio, using the same 14 tool definitions as DSH.

## Verification and limits

```bash
npm test
npm run test:retain
cd plugin && npm test
```

Real KOOK tests cover cache rebuilds, three-channel routing, real LLM/embeddings, reflect, mental models, automatic capture and on-demand consolidation. In the 2026-12-06 validation, low-value input wrote zero memories; a useful project fact was stored and recalled through semantic and keyword arms. Automatic consolidation created 27 observations without changing raw facts. See [verification](docs/verification.md) and the [quality log](docs/quality-optimization.md).

Not implemented: PostgreSQL/Oracle, distributed queues, multi-tenancy, local neural embeddings, every upstream tool/transport, full fs mount/admin UI, or multimodal attachments. Reflect, consolidation and scheduling are zero-dependency implementations rather than line-by-line ports of every upstream provider/structured-output variant. Temporal parsing and retrieval are explicit subsets; no benchmark parity is claimed.

## License

MIT
