# 交接说明 / Handoff

## 0.7.0-dev.6 开发分支

[给手机端 DSH 的回信](reply-to-dsh-go.md)记录了检查起点。升级前请看[手机端配置和暂停步骤](reliability.md#dsh-手机端自动保存)。保留手机上的原数据目录、密钥、设备状态和队列。先停止旧监视进程，再升级集中服务与客户端。原先仅设置 `autoCapture` 的试用环境需明确开启 `dshAutoSave`。先检查首次扫描结果，再用新会话验证，避免把既有历史当作新任务。

客户端提取逻辑分别在 `plugin/lib/dsh-capture.js` 和 `plugin/lib/codex-capture.js`。共用投递与去重保护见 `plugin/lib/autosave.js`、`capture-profiles.js` 和 `retain.js`。排查时分开查看两个来源的队列，切勿公开真实会话、队列、日志或设备标识。

## 0.7.0-dev.5 开发分支

[Codex 自动保存](reliability.md#codex-自动保存)需要每台设备单独启用。先看 `node cli.js codex status` 的最近通知与待发送数量，再检查服务端设备是否一致。无通知时核对实际安装路径、Codex 配置和重启情况。有待发送时先检查队列原属设备与目标库，避免反复手动写入。通知入口在 `plugin/bin/codex-notify.js`，筛选与重试分别在 `plugin/lib/codex-capture.js` 和 `plugin/lib/codex-autosave.js`。回退到旧版前先卸载通知。

## 0.7.0-dev.4 开发分支

优先[全量核对频道](reliability.md#核对频道和历史来源)，检查主记录与正文能否拼全。有旧 Hindsight 页时按页码对照原始材料。缺号不能证明发生了删除。只有人工核实的来源清单才能写回关联。先在所有设备升级，再[预览和维护主题](reliability.md#共享主题维护)。默认不启动自动写入。自动摘录按共享证据变化更新，原有 LLM 调度不负责此类模型。

## 0.7.0-dev.3 开发分支

本轮加入设备范围、心智模型覆盖检查和口语问句回归。具体操作见[跨设备工作](reliability.md#跨设备工作)和[心智模型覆盖检查](reliability.md#心智模型覆盖检查)。换机时检查实际检出目录与已发布提交，保留原机 `device.id`，新机独立生成。启用集中模式时同步升级服务和客户端。`node cli.js mental plan default` 只预览，创建主题和调用模型刷新需要另外操作。

## 0.7.0-dev.2 开发分支

本次只需更新代码并重启正在使用的 MCP 或 HTTP 进程。版本检查、回退、过滤原因和离线评测见[试用说明](reliability.md)。查看本地运行版本请用 `kook_status({"localOnly":true})`，仅换目录不会改变已加载的进程。既有索引和配置可沿用。

优先复核跨版本问句、缺少所问属性的近似记录和口语改写。`npm run test:relevance` 包含独立合成回归。`node cli.js evaluate 标注文件.jsonl default --compare-local` 会显示首条命中和补全前后的变化。真实标注文件保存在仓库外，不能从通用合成题的收益推定某个库也适合全量补全。

## 0.7.0-dev.1 开发分支

完整操作步骤见[本轮交接](reliability.md)，评测和限制见[验证记录](verification.md)。首次切换请先在演示库验证，保留原密钥和数据目录副本。多端使用时先升级写入服务，再切换 CLI、MCP 客户端。通过 `kook_status({"localOnly":true})` 区分本进程和服务器版本。不要混用旧写入端。

待验证的重点是经脱敏标注的真实改写问句、人工核实候选来源的正确率、真实跨设备部署以及 GitHub Actions 结果。仓库中的合成数据和本机模拟服务无法替代这些验证。以下保留各版本的历史交接。

## 0.5.4 记忆控制台与证据核验

请先阅读[运行版本、证据与恢复](runtime-and-evidence.md)和[验证记录](verification.md)。核对每个客户端连接的进程版本，统一升级写入端。下文按版本保留历史操作记录。

## 0.5.3 写入修正版

基于 `v0.5.2` 的 `0c2f802`。根包和插件包均标为 `0.5.3`。本次改动集中在 `plugin/lib/`，供 CLI、DSH、MCP 和 HTTP 共享。`src/` 的旧实现保持原状。

### 升级与回退

1. 在单独目录解压。沿用原有 `KOOK_MEMORY_HOME` 或 `~/.dsh/kook-memory`，保留机器人凭据、密钥、盐、频道和原配置。无需批量重写记忆，也无需启用 embedding。
2. 使用 Node.js 20 或更新版本，在仓库根目录运行 `npm test`。写入专项可单独运行 `npm run test:retain`，注入专项运行 `npm run test:relevance`。
3. 停止旧进程，切换代码路径，重启对应的 DSH、MCP 或 HTTP 服务。需要核对云端时，使用有读取权限的机器人和原密钥运行 `node cli.js rebuild --dry-run`，检查 `imported` 和 `failed`。只有确认频道及结果正确且需要重建时才执行 `node cli.js rebuild`。
4. 回退时先处理未完成的上传，再切回旧源码并重启。旧版解码分片时可能移除边界空白，也不识别本版的断点信息。保留当前配置和索引备份。

### 配置与行为

保持纯关键词检索、关闭向量和查询侧模型时，可将以下字段合并到原配置。LLM 事实抽取仍由已有模型配置和写入模式决定。`chunks`、`verbatim` 不需要抽取模型。

```json
{
  "embeddingProvider": "none",
  "queryPlanner": "off",
  "rerankerProvider": "none",
  "llmRerank": false,
  "retainDedup": "off"
}
```

- 需要跳过跨文档精确重复时选 `block`，需要保留独立证据并关联重复来源时选 `reinforce`。默认 `off` 仍保留原有自动抓取过滤。范围变化、失效后重新启用和仅相似的事实都能写入。`duplicates` 列出精确命中，`similar` 仅给出相似候选的 ID 和分数。
- 手动传入的链接会被保留。单片连一个字符和必要字段都装不下时会在该条发送前报错。自动整理使用实际写入的 `bank`，这次升级不会重分配历史排队计数。

### 长文断点恢复

对可重试的长文建议指定稳定的 `documentId`，按原文保存使用 `verbatim`。`chunks` 默认带重叠，需直接拼接时显式指定 `overlap: 0`。例如，对 `kook_retain` 使用以下参数，重试时保持整份请求相同。

```json
{
  "bank": "work",
  "documentId": "weekly-0042",
  "mode": "verbatim",
  "privateTags": ["#project/银杉"],
  "text": "这里替换为完整原文"
}
```

1. 每片收到 KOOK 消息 ID 后立即追加索引。分片发送失败时错误会列出已确认 ID 与未确认位置。下次写入遇到 `retain.pending` 会先读取频道历史，核对失败则保留标记并中止写入。标记文件只含请求摘要。
2. 按 `metadata.chunkIndex` 和 `metadata.splitIndex` 从零开始排序。`count` 和 `ids` 只计本次新增，`reusedIds` 列出复用 ID。同一显式文档的完整多片请求重放应新增 0 条。单条事实仍遵循去重配置。
3. `retain.lock/` 串行化同一主机、同一数据目录下的 retain 提交。不同设备各自维护索引，两个设备同时写同一频道仍可能重复。远端核对依赖历史消息可见、原密钥可用以及分页读取完成。重新运行 LLM 抽取若产生不同事实，不能保证复用上次分片。
4. 旧版已经丢失的空白、漏写的事实或缺少请求标识的残片无法自动还原。请按原始材料核对，避免盲目重放。升级不会删除或合并旧消息。

### 上传 GitHub

把解压后包含 `package.json`、`plugin/` 和 `docs/` 的目录内容放在仓库根目录。仅添加 Release 附件不会更新 `main`。旧版根目录的 `kook-memory-bridge-keywords-from-v0.5.0.patch`、`kook-memory-bridge-keywords-incremental.patch` 和 `kook-memory-bridge-keywords-zh.md` 已从本版源码移除。用网页覆盖上传时需要另外移除这三个旧文件，历史副本仍在 `v0.5.2`。不要上传本地数据目录。

## 2027-01-01 关键词与标签版

详见[关键词与标签升级交接](keyword-memory.md)。已添加按需查询规划、私有层级标签、词组与别名匹配、时间筛选和本地旧记录补全。自动注入仍为最多 3 条，普通召回默认 8 条。部署前核对 `queryPlanner`、`llmRerank` 和外部模型的数据范围。

## 2026-12-31 本地修改版

基于 `v0.5.0` 的 `b25ceb0` 修改，未发布或部署。优先阅读[降噪参数与测试记录](relevance.md)。使用 `npm run test:relevance` 复查召回质量，用 `npm test` 检查完整回归。现有 KOOK 配置和原密钥需保留。

## 历史版本与位置

- 此节记录 v0.4.1 及之后一段时间的交接状态。
- 主仓库：`/root/workspace/kook-memory-bridge`。
- KOOK 主库与本地缓存/向量分离；频道 ID 与密钥只在本地配置，不进入仓库。

## 已交付模块

1. `plugin/lib/reflect-agent.js`：完整多轮 reflect 与 decision model。
2. `plugin/lib/pages.js`：Knowledge Pages 文件后端与 `kook_pages`。
3. `plugin/lib/consolidation-state.js`：状态机、锁、恢复、去重。
4. `plugin/lib/http-server.js`：HTTP API 与 `kook_http`；`standalone/http.mjs` 独立启动。
5. `standalone/cron.mjs`、`standalone/scheduler-core.mjs`：每模型 cron、最小间隔、after-consolidation、dry-run 和动态 next-run。
6. `plugin/lib/capture-quality.js`：保守去噪、同文档幂等和完整会话指纹。
7. `plugin/lib/auto-consolidation.js`：按实际新增计数、阈值触发、失败退避和可观测状态。
8. `plugin/lib/injection-quality.js`：自动注入最终质量门槛、证据去重和匿名合成指标。
9. `plugin/lib/search.js` 与 `plugin/lib/index.js`：缓存优先混合注入、3.5 秒超时降级、后台单飞向量预热和无原文诊断。

## 验证命令

```bash
npm test
node standalone/scheduler.test.mjs
node standalone/cron.test.mjs
node standalone/scheduler-cron.test.mjs
node standalone/index.mjs --status
node standalone/index.mjs --once dry-run
node standalone/http.mjs
```

真实验收还验证了 HTTP 14 工具、真实 reflect、consolidation committed、三频道 `195/0` 重建，以及自动抓取和按需自动整合。临时验收脚本不进入仓库；少量真实项目进展保留为 `#auto-capture` 记忆，旧低价值记忆不静默删除。

## 配置提醒

- `KOOK_BOT_TOKEN`、`KOOK_CHANNEL_ID`、AES key 与模型 API key 通过本地配置或环境变量提供。
- 中转密钥环境变量名按用户当前配置为 `a`；不要在文档、日志、Release 或记忆中写入实际值。
- 可选频道映射：`channels.mental` 与 `channels.exp`；不配时保持单频道兼容。
- `llmDisableThinking=true` 用于推理模型；慢速 embedding 可调整 `embeddingTimeoutMs`；Mental Model 单次请求超时可调整 `mentalModelTimeoutMs`（默认 120000）。
- `autoCapture=true` 开启 turn-stopping 自动沉淀；`autoCaptureFactType=experience` 让自动写入进入 `exp` 频道，默认 world 进主频道。
- `autoConsolidate=true` 显式开启按需自动整合（默认关闭）；阈值默认 10、最小间隔 6 小时，失败保留 pending 并指数退避。详见 `docs/quality-optimization.md`。
- 自动注入默认 `injectionCandidateLimit=30`、`injectionTimeoutMs=3500`；`retrievalTagAllowlist` 限制模型生成的明文分事实标签，默认仅通用主题，不批量回填历史 tags。

## 未完成边界

- 未复刻 PostgreSQL/Oracle、分布式队列、多租户、附件多模态、完整上游 39 工具协议、完整 fs mount/admin UI。
- HTTP 是 localhost JSON API，默认无 TLS；生产使用应放在反向代理之后并配置 `KOOK_HTTP_TOKEN`。
- `reflect-agent` 不是上游所有 structured-output/provider 变体的逐行移植。

## 后续建议

1. 持续观察真实 auto_capture 的 quality 计数与 auto_consolidation 状态；本轮部署和真实 KOOK 验收已完成。
2. 旧低价值记忆只列候选，取得用户确认后再清理；不静默删除 raw facts。
3. 非必要的上游基础设施、完整 39 工具与 admin UI 不作为当前质量目标。
