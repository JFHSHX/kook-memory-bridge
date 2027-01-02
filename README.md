# kook-memory-bridge

[English README](README.en.md) · [Hindsight 功能矩阵](docs/hindsight-feature-matrix.md) · [验证记录](docs/verification.md) · [质量优化](docs/quality-optimization.md) · [交接说明](docs/handoff.md)

KOOK 加密长期记忆引擎，参考 [Hindsight](https://github.com/hindsightai/hindsight) 的检索与证据筛选。**KOOK 保存加密记忆，本地索引和向量可以重建**。日期和公开标签以明文展示，正文、私有标签与检索提示使用 AES-256-GCM。

## DSH 手机端自动保存

使用 DSH 的 MCP 接入时，可在已有 KOOK 数据目录的私有 `config.json` 中添加 `"dshAutoSave": true`。仅开启原有 `autoCapture` 不会启动会话扫描。先看[会话目录、暂停和故障恢复](docs/reliability.md#dsh-手机端自动保存)，确认扫描范围后再启用。控制台的“记忆库设置”可分开查看 DSH 和 Codex 的状态。

## Codex 自动保存

每台电脑单独启用。在固定的安装目录运行 `KOOK_MEMORY_HOME="/已有数据目录" node cli.js codex install`，重启 Codex CLI 后用 `node cli.js codex status` 检查。先阅读[通知隐私、筛选规则和撤销步骤](docs/reliability.md#codex-自动保存)。该开关覆盖这个 Codex 用户配置下的所有项目。KOOK 只接收筛选后的加密成果摘要，原始通知会短暂出现在本机进程参数中。

## 确认运行版本

换机继续开发请先[核对设备和实际工作区](docs/reliability.md#跨设备工作)。`node cli.js mental plan default` 可以预览模型引用问题和有多份文档支持的候选主题，详见[覆盖检查](docs/reliability.md#心智模型覆盖检查)。

在当前 MCP 会话调用 `kook_status({"localOnly":true})` 查看实际进程的 `version`、索引分类和注入上限。运行 `node cli.js version` 查看该目录的代码版本。两者不同请核对 MCP 的启动路径并重启对应进程。历史发布记录只能说明当时发布过什么。

当前分支为 **0.7.0-dev.6 开发构建**。先读[运行、恢复与升级说明](docs/reliability.md)。多端可将 MCP 与 CLI 指向同一写入服务。已有只读令牌默认仍能查看所有库，分享前请先限定授权范围。旧版本资料见 [v0.5.4 升级与验收](docs/runtime-and-evidence.md)。

在「数据同步」预检各频道，或用 `node cli.js mental audit default` 检查历史 Hindsight 页面和分块。用 `node cli.js mental maintain default` 预览按公开主题整理的共享事实。预览不会写入。详见[频道核对](docs/reliability.md#核对频道和历史来源)和[主题维护](docs/reliability.md#共享主题维护)。多机使用请先升级所有读取端和调度器，再启用自动写入。

仅试验检索效果可运行 `node test/replay.mjs`。有本机标注集时运行 `node cli.js evaluate /path/to/questions.jsonl default --compare-local`，固定上限 3，离线比较本地关键词补全前后的结果，保留现有索引和提示。

## 本地控制台

使用 Node.js 20 或更高版本。在仓库根目录运行以下命令之一，然后打开 [本机控制台](http://127.0.0.1:8787/)。

```bash
npm run demo                            # 临时示例库，停止服务后清空
npm start                               # 使用已有的默认工作区，未配置时自动演示
KOOK_MEMORY_HOME="$HOME/.dsh/kook-memory" npm start  # 指定真实数据目录
```

![KOOK Memory 图谱，使用本地模拟数据](docs/studio.jpg)

- 在图谱上点选实体或标签，沿引用关系打开原文。按 `Ctrl K` 或 `⌘ K` 搜索当前库。
- 用「召回调试」检查回答前可能注入的片段，展开未返回的候选查看筛选原因。
- 在「数据同步」先预检频道，确认可解密条数后再决定是否重建全部库的本地索引。

真实工作区默认需要登录。本机首次启动时如未配置 `KOOK_HTTP_TOKEN` 或 `httpToken`，请从数据目录的 `studio-admin.token` 读取管理员令牌。可以另设 `KOOK_HTTP_READ_TOKEN` 用于只读浏览。详见[连接已有记忆库、权限与诊断](docs/studio.md)。

## 关闭 embedding 后的检索

新版把关键词、别名和分层主题放进已有的事实抽取请求。召回先在本地匹配。已配置 LLM 且关闭 embedding 时，默认 `queryPlanner=auto` 会在个人或历史问题证据不足时把问题和日期发给模型。将它设为 `off` 可关闭查询规划。候选片段的 LLM 重排默认关闭。

详见[关键词记忆与标签升级交接](docs/keyword-memory.md)，包含私有标签、旧记忆补全预览、计费边界和合成对照测试。

## 排查记忆噪声

DSH 自动注入默认关闭固定画像，摘要与普通记忆接受相同的相关性检查。MCP 和 HTTP 可调用 `kook_recall` 并指定 `relevantOnly=true`。普通召回仍可核对原始记录。详见[降噪参数、验证数据与适用边界](docs/relevance.md)。

```bash
npm run test:relevance
node cli.js explain "为什么需要切换构建工具？"
node cli.js recall "为什么需要切换构建工具？" default --relevant-only
```

`explain` 需要已有本地索引，只输出离线检索诊断。`count` 是本次返回数，`entries` 是本地索引总行数。用 `node cli.js rebuild --dry-run` 扫描云端并验证可解密数量，保留现有索引。缺少索引时，首次写入或召回需要先从 KOOK 读取历史。

## 已实现

- **存储**：全量分页、原子重建、稳定 id=`msgId`；`kmb1` 向后兼容，`kmb2` 保存 MemoryUnit JSON
- **数据模型**：bank、document/chunk、world/experience/observation/opinion、双时间轴、实体、temporal/semantic/entity/causal links、proof/source ids
- **banks**：严格隔离；disposition、retain/observations/reflect mission、配置也存 KOOK 并可重建
- **retain**：`concise / verbose / custom / verbatim / chunks`；无 LLM 时明确降级 chunks，长文档与实体/时间/语义链接
- **自动质量**：turn/end 自动抓取、保守去噪、同文档幂等、完整会话指纹、KOOK 长度预算下弱链接裁剪；可选按阈值/间隔整合，失败保留 pending 并退避
- **TEMPR**：BM25 关键词、可选 embedding 语义、受控标签辅助、时间窗与时间桶、语义种子的 link expansion、RRF(k=60)、三类乘法 boost、token 预算
- **自动注入**：缓存优先混合检索、最终相关性门槛、同源证据去重、无答案空注入、3.5 秒超时降级与后台向量预热
- **providers**：确定性 lexical-hash 回退、OpenAI-compatible embeddings、TEI/OpenAI-compatible rerank；故障回退 RRF
- **观察与反思**：append-only/精确强化、LLM create/update/delete/skip、scope 隔离、证据与历史保留；reflect-agent 多轮检索、真实 id 校验、decision model 与 evidence-only 降级
- **mental models**：scoped stale、watermark、full/delta、未变块保留、最多 5 个证据 ID、2 条历史预览、分块存储、独立 cron、min interval、after-consolidation 与 dry-run
- **Defense**：上游当前 46 类＋KOOK token；CJK 边界、Luhn/UUID、指纹审计，可选 prompt-injection 检测
- **接入**：DSH 插件与生命周期注入、CLI、标准 MCP stdio（14 工具）、可选 Bearer 鉴权的 localhost HTTP API

## 消息格式

```text
[2026-11-15] #fact #project
kmb2:<base64(iv|authTag|json-ciphertext)>
```

`kmb2` 解密后包含 `bank/documentId/chunkId/text/factType/context/occurredStart/occurredEnd/mentionedAt/entities/links/proofCount/sourceMemoryIds/payload` 等字段。明文画像卡不进入记忆缓存。

## 安装与配置

要求 Node ≥20，无 npm 运行依赖。

```bash
git clone git@github.com:JFHSHX/kook-memory-bridge.git
cd kook-memory-bridge
npm test
node cli.js status
```

配置 `~/.dsh/kook-memory/config.json`（0600；可用 `KOOK_MEMORY_HOME` 覆盖）：

```json
{
  "botToken": "<KOOK bot token>",
  "channelId": "<文字频道 id>",
  "key": "<64 位 hex；或改用 passphrase+kdfSalt>",
  "embeddingProvider": "none",
  "queryPlanner": "auto",
  "llmRerank": false,
  "llmBaseURL": "https://your-openai-compatible-gateway/v1",
  "llmModel": "your-model",
  "llmApiKeyEnv": "NS_API_KEY"
}
```

可选 provider：

- `embeddingProvider=local`：离线 lexical-hash，**不是神经语义模型**
- `embeddingProvider=openai-compatible`：另配 `embeddingBaseURL/embeddingModel/embeddingApiKeyEnv`；NVIDIA 非对称模型（如 `nvidia/nemotron-3.5-embed-8b`）再设 `embeddingQueryInputType=query`、`embeddingDocumentInputType=passage`
- `rerankerProvider=tei|openai-compatible`：另配 `rerankerBaseURL/rerankerModel/rerankerApiKeyEnv`
- 推理模型可设 `llmDisableThinking=true` 关闭 `chat_template_kwargs.enable_thinking`；慢速 embedding 可设 `embeddingTimeoutMs`（默认 30000）；Mental Model 单次请求可设 `mentalModelTimeoutMs`（默认 120000）
- 未配置 LLM 时，reflect 返回分层证据，consolidation 只做 append-only/精确强化
- 多频道路由（可选）：在 config.json 配置 `channels`，把不同内容路由到不同频道；不配置则全部走主频道

```json
"channels": { "mental": "<Mental Model 频道 id>", "exp": "<经验日志频道 id>" }
```

`mental_model` 及其分块消息 → `mental`；`experience` 记忆 → `exp`；其余记忆/观察/配置 → 主频道。重建自动遍历所有配置频道合并（msgId 全局唯一，无重复）。

## DSH 工具

`kook_status`、`kook_retain`、`kook_recall`、`kook_rebuild`、`kook_bank`、`kook_forget`、`kook_edit`、`kook_pin`、`kook_reflect`、`kook_consolidate`、`kook_mental_model`、`kook_directive`、`kook_pages`、`kook_http`。

```bash
dsh plugin --profile web add ~/.dsh/dsh-go/plugins/kook-memory-bridge
```

代码变更后在 App「引擎」页重启。`autoCapture` 默认关闭，开启且配置 LLM 后会在每个 `turn/end` 自动抽取，并保留 `turn-stopping` 兼容触发；`autoCaptureFactType=experience` 时自动写入 `exp` 频道，未设置则写入主频道。

设置 `autoStartRuntime=true` 后，DSH 启动会自动启动完整 KOOK 运行时（Mental Model 调度、Knowledge Pages 与可选自动整合），引擎停止时自动清理；无需再手动运行 standalone daemon。

自动抓取会过滤续聊词和独立重启状态。对同一份输入，空抽取结果直接跳过，重复事实只在范围和事件时间一致时过滤。自动整合按事实所属的 `bank` 记账。

### 去重与长文重试

`retainDedup` 默认 `off`，保留跨文档的独立证据。`block` 跳过同一范围内规范化后完全相同的有效事实，`reinforce` 仍写入并在密文内标记 `metadata.duplicateOf`。比较范围包括库、事实类型、发生时间、公开与私有标签、实体、上下文、检索提示和显式关系。失效事实不会拦下重新启用的同文事实。

`embeddingProvider=none` 时去重只使用本地规则。启用向量且开启去重时，达到 `retainDedupNearThreshold`（默认 0.93）的近似命中只在 `similar` 里提示，仍保留数字、版本和否定等变化。若要修改原记录，使用 `kook_edit`。

每条加密消息连同明文头最多 3980 字符。超限时可裁剪程序生成的时间、实体和语义链接，保留显式关系与因果边。正文仍过长只拆分普通记忆。单条观察、文档记录和心智模型超限会报错。长文重试请沿用相同的 `documentId`、正文和参数。`count` 与 `ids` 只统计新写入，`reusedIds` 列出已确认的分块或分片。详见[升级、重试与回退](docs/handoff.md)。

`autoConsolidate=true` 可开启按需自动整合（默认关闭），复用 `kook_consolidate` 且不改写 raw facts；阈值、最小间隔和退避分别由 `autoConsolidateThreshold`（10）、`autoConsolidateIntervalMs`（21600000）、`autoConsolidateBackoffMs`（60000）与 `autoConsolidateMaxBackoffMs`（3600000）控制。状态写入 `auto-consolidation-state.json`，失败不影响 retain/recall。

自动注入默认最多 3 条、900 tokens、30 个候选，整体搜索预算为 `injectionTimeoutMs=3500`。它只使用已有向量缓存，缺失时在后台单飞预热；超时或 provider 故障会降级为关键词＋标签检索。语义/BM25/reranker 还须通过最终质量门槛，同源 raw fact/observation 只展示一份；证据不足允许零注入。诊断只记录 ID、数值和降级状态，不记录原始问题或正文。

`tags` 是明文标签。模型公开标签受 `retrievalTagAllowlist` 限制，模型项目标签放入密文。用户显式传入的 `tags` 会公开显示。私有项目请用 `privateTags`。`kook_recall` 的 `tag`、`tags` 与查询中的 `#标签` 同时生效，`/*` 选后代，`-#标签` 排除。普通主题别名只辅助排序。

## v0.4.0 第二阶段能力

- `plugin/lib/reflect-agent.js`：最多 10 轮检索/扩展，decision model 只接受真实检索 id，支持 answer_found/done/next_query 与完整 toolTrace。
- `plugin/lib/pages.js` + `kook_pages`：Mental Model 生成 Markdown，原子写盘、安全路径读取、stale 后台刷新。
- `plugin/lib/consolidation-state.js`：preparing/consolidating/committing/committed/failed 状态机、跨进程锁、失败恢复、精确与近似去重。
- `plugin/lib/http-server.js` + `standalone/http.mjs`：工具发现、通用执行、记忆/模型/页面路由与可选 Bearer 鉴权。
- `standalone/cron.mjs` + 完整 scheduler：每模型 `refresh_cron`、`full_refresh_cron`、`refresh_after_consolidation`、`min_refresh_interval_seconds`、dry-run 与动态 next-run。

## 独立 Mental Model 调度器

不使用 Hindsight API、DSH `schedule_create` 或 agent 会话。独立 Node.js 进程直接调用 KOOK 插件模块，支持小时级 stale/delta、每周 full、失败暂停与恢复：

```bash
node standalone/index.mjs --status
node standalone/index.mjs --once dry-run
node standalone/index.mjs --once delta
node standalone/index.mjs --once full
node standalone/index.mjs --daemon
```

详见 [standalone/README.md](standalone/README.md)。

## CLI 与 MCP

```bash
node cli.js retain "用户偏好 Vue" fact,project chunks
node cli.js recall "偏好"
node cli.js reflect "用户偏好什么？"
node cli.js consolidate
node cli.js rebuild

# MCP stdio
node plugin/bin/mcp-stdio.js
```

MCP 支持 `initialize`、`ping`、`tools/list`、`tools/call`，直接复用同一组 14 个 DSH 工具。

## 验证

```bash
npm test                 # 根 mock e2e + CLI + 插件全部测试
npm run test:retain      # 去重、断点续写、回执丢失与并发
cd plugin && npm test   # 单元、公式、闭环、MCP、KOOK mock
```

真实 KOOK 已验证：缓存重建、三频道路由、真实 LLM/embedding、reflect、Mental Model、自动抓取与按需整合。2026-12-06 验收中，低价值输入写入数为 0，有效事实写入并可由语义和关键词召回；自动整合创建 27 条 observations，raw facts 保持不变。详见 [验证记录](docs/verification.md) 与 [质量优化记录](docs/quality-optimization.md)。

## 与完整 Hindsight 的边界

不包含 PostgreSQL/Oracle、分布式队列、多租户、本地神经 embedding、上游全部 39 工具与所有传输、完整 fs mount/admin UI、附件多模态。reflect、consolidation 与调度器是本项目的零依赖实现，不逐行覆盖上游所有 provider/structured-output 变体；时间解析与检索也是明确子集，不声称 benchmark 对齐。完整对照见 [功能矩阵](docs/hindsight-feature-matrix.md)。

## License

MIT
