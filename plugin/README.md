# kook-memory-bridge（DSH 插件）

KOOK 唯一事实源的 Hindsight 风格记忆引擎。日期与公开标签明文，正文、私有标签和检索提示使用 AES-256-GCM。本地 `index.jsonl` 与 `vectors.json` 都是可重建缓存。`kmb2` 保存 MemoryUnit、bank、文档、双时间轴、实体、链接与证据。

## 工具（14）

在 MCP 客户端调用 `kook_status({"localOnly":true})` 可离线读取进程版本与本地索引计数。`kook_recall` 和 `kook_reflect` 支持 `view=current`、`view=history` 与 `asOf`。如何标注互斥事实、核实观察和恢复本地索引见[升级指南](../docs/runtime-and-evidence.md)。

- 基础：`kook_status` / `kook_retain` / `kook_recall` / `kook_rebuild`
- 管理：`kook_bank` / `kook_edit` / `kook_forget` / `kook_pin`
- Hindsight：`kook_reflect` / `kook_consolidate` / `kook_mental_model` / `kook_directive`
- 运行时：`kook_pages` / `kook_http`

retain 支持 `concise/verbose/custom/verbatim/chunks`；无 LLM 明确降级 chunks。recall 使用 TEMPR＋受控标签辅助＋RRF，可选 local/OpenAI embedding 和 TEI/OpenAI rerank。自动注入复用缓存向量，带最终相关性门槛、同源去重、3.5 秒超时降级与后台预热；无答案可零注入。reflect 无 LLM 时只返回分层证据。consolidation 无 LLM 时只做 append-only＋精确强化。

## 关键词与标签

私有信息用 `privateTags`，显式 `tags` 在频道公开。多标签取交集，支持 `#topic/检索/*` 和 `-#project/示例`。关闭 embedding 且已配置 LLM 时，默认 `queryPlanner=auto` 可将本地证据不足的个人或历史问题及日期发送给模型。设为 `off` 可关闭规划。`llmRerank` 默认关闭。详见[升级交接与验证](../docs/keyword-memory.md)。

## 控制自动注入

DSH 默认只放入本轮有证据的记忆。摘要参与筛选，明文画像默认关闭。`autoInject=false` 可关闭自动注入。MCP 和 HTTP 调用 `kook_recall` 时加 `relevantOnly=true`，即可按同一套门槛获取片段。普通召回仍可用于查看历史。`kook_rebuild` 传 `dryRun=true` 可预检云端记录，保留本地索引。HTTP 监听非回环地址需配置 `httpToken` 或 `KOOK_HTTP_TOKEN`。

## 配置

真实 HTTP 工作区在本机默认创建管理员令牌文件 `studio-admin.token`。已有 `httpToken` 或 `KOOK_HTTP_TOKEN` 时沿用原配置。可用 `httpReadToken` 或 `KOOK_HTTP_READ_TOKEN` 单独授权只读访问所有库。

`~/.dsh/kook-memory/config.json`（0600，可用 `KOOK_MEMORY_HOME` 覆盖）：

```json
{
  "botToken": "<KOOK bot token>",
  "channelId": "<文字频道 id>",
  "key": "<64 hex；或 passphrase+kdfSalt>",
  "embeddingProvider": "none",
  "llmBaseURL": "https://your-gateway/v1",
  "llmModel": "your-model",
  "llmApiKeyEnv": "NS_API_KEY"
}
```

可选：`embeddingProvider=local`、`embeddingBaseURL/Model/ApiKeyEnv`、`rerankerProvider=tei`、`rerankerBaseURL/Model/ApiKeyEnv`。自动注入候选/超时可由 `injectionCandidateLimit=30`、`injectionTimeoutMs=3500` 调整；分事实标签只从 `retrievalTagAllowlist` 选择，默认仅通用 `#topic/*`，明文标签禁止私密实体。`autoCapture=true` 且配置 LLM 后才会自动沉淀；`autoStartRuntime=true` 管理完整运行时生命周期，`autoConsolidate=true` 显式开启按需自动整合（默认关闭）。配置项与默认值见仓库 `README.md` 和 `docs/quality-optimization.md`。

## 安装、测试与 MCP

```sh
npm test
dsh plugin --profile web add ~/.dsh/dsh-go/plugins/kook-memory-bridge
node bin/mcp-stdio.js
```

MCP stdio 支持 initialize/tools/list/tools/call。lib 改动后在 App「引擎」页重启。完整功能与限制见仓库 `README.md`、`README.en.md` 和 `docs/hindsight-feature-matrix.md`。
