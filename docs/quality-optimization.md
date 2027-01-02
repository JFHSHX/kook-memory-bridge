# KOOK 记忆质量优化清单

## 0.7.0-dev.5

Codex 自动保存只收录最终回答中明确交代成果的短句。测试数量、准备动作或“已重启”不能单独触发。先用 `node cli.js codex preview`对模拟通知检查筛选结果，再按 `#codex` 复核是否遗漏项目名、否定条件或错误归属了设备。该规则不验证回答真伪，未做语义去重。

## 0.7.0-dev.4

跨频道按消息来源计数，先检查主记录和正文，再判断证据是否有效。历史迁移的页面分组不直接参与当前事实排序。自动维护选择公开标签下不同文档的共享事实，生成带日期、可追溯的原文摘录。普通问题仍检索具体证据，只有明确点名主题并请求概况时才直接注入自动摘要。回归测试同时覆盖精确主题、同名前缀、具体版本和本机路径。

## 0.7.0-dev.3

`plugin/test/colloquial.mjs` 检查所问的主体和属性是否同时匹配，以及发布内容和发布状态的区别。`plugin/test/devices.mjs` 检查来源标签、另一设备的上下文、手动历史、重建、主题候选及模拟模型取证。后续复核优先使用新采集、经人工判定的问句。分别记录相关答案丢失、目标设备不符和证据未经核实，避免通过放宽阈值找回其他电脑的路径。

## 0.7.0-dev.2

`plugin/test/query-precision.mjs` 覆盖版本混淆、主题相同但属性缺失、数量和时长、不同来源与同源观察等情形。下一步使用使用者独立标注的自然问句，分别复核未命中和额外结果，尤其要检查只含项目名和宽泛主题的短问。训练用例与复核用例分开记录。先对比首条命中、无答案误注入和额外结果行号，再决定是否写入本地补全文件。评测字段见[无向量评测](reliability.md#无向量评测)。

## 0.7.0-dev.1

已加入 `test/replay.mjs` 的 60 题分组回放，`plugin/test/evidence.mjs` 的观察来源核实，以及 `plugin/test/coordinator.mjs` 和 `plugin/test/sync.mjs` 的并发与恢复测试。用 `node cli.js evaluate 标注文件.jsonl default --compare-local` 检查指定库。评测只返回行号和统计。详细用法见[本轮交接](reliability.md)。

下一步在仓库外标注真实问句，给出所有可接受的事实和观察 ID。单独统计短问、改写、同名项目、时效和无答案。检查漏召回能否补充有证据的别名。不要把候选来源自动升级为可信观察。

## 0.5.4

运行版本、状态冲突、观察来源和同步对账的验收步骤见 [v0.5.4 交接](runtime-and-evidence.md)。以下版本号均为各阶段记录。

## 0.5.3 写入与恢复

- [x] 手动和自动路径共用去重范围。跨项目、状态变化、数值、否定和显式关系的变化不会仅因相似度而被丢弃。
- [x] 同目录的 retain 在重建后读取最新索引。多块文档按位置复用，每一片成功后即登记。回执丢失后先核对频道。
- [x] 自动整理按库记账。加密消息预算固定为 3980 字符，保留手动关系与分片边界空白，超长观察在发送前失败。

验收命令为 `npm run test:retain`，测试场景见[验证记录](verification.md)。生产环境的跨设备竞争和远端消息可见性仍需独立核对，详见[写入交接](handoff.md)。

## 历史记录

2026-12-31 补充了[完整上下文回归和本地诊断](relevance.md)。本轮变更覆盖 DSH 自动注入与按需调用的 `relevantOnly` 模式。以下清单为历史记录。

更新日期：2026-12-12；真实验收日期：2026-12-06。目标不是逐项复刻上游基础设施，而是让自动记忆更准确、简洁、可恢复。

## 范围

- 保留并优化现有 KOOK 密文事实源、自动 retain/recall、observations、reflect、Mental Models 与 Pages。
- 不把 PostgreSQL/Oracle、分布式队列、多租户、完整 39 工具、admin UI、fs mount、本地神经模型或全部 BM25 后端列为必要任务。
- 附件多模态和 benchmark 属于可选增强，不阻塞本轮质量优化。

## 实测基线

- v0.4.1 阶段记录中，`ae2d7b2` 的 Mental 自动刷新修复已部署并通过当时的真实验证。
- 自动抓取、OpenAI-compatible Embedding、语义检索和 Mental 自动刷新均已真实运行。
- 2026-12-05 样本：26 条 `#auto-capture` 记忆中，13 条规范化后不超过 16 个字符；存在“已重启”重复及“继续”“像Hindsight一样”等低价值内容。

## 任务清单

### Q1：自动抓取去噪与同文档幂等（已完成）

- [x] 强化抽取提示：纯问答、闲聊、确认、续聊指令和短暂状态可返回空数组，不改写输入凑事实。
- [x] 自动模式下 `facts: []` 真正跳过；只有抽取异常才按既有策略保留脱敏原文。
- [x] 增加保守的后置低价值过滤；不按长度或问号一刀切，保留短偏好、决定、约束、纠正和项目进展。
- [x] 只在同 bank/factType、同 contentHash、同事发时间和规范化文本下幂等去重；跨文档同文保留给 consolidation。
- [x] 保留数字内部标点及实体内部空白，不合并版本号、Foo Bar/Foobar 或否定变化。
- [x] 诊断记录抽取数、空结果数、过滤数、重复数、最终写入数和弱链接裁剪数。
 - [x] 按真实 KOOK 4000 字符边界设置 3980 安全预算（2026-12-19 实测复核：4000 字符通过、4012 拒绝，code=40000 内容长度过长）；超限时优先裁剪 temporal/entity/semantic 弱链接，正文、因果边与裁剪计数保留；正文仍超预算时把记忆按码点拆成多条子记忆逐条上传（splitIndex/splitTotal 标记），其余单条语义写入仍严格报错。

验收：瞬时短句不写库；“先不推”“用户偏好 Vue”等短但重要的内容保留；同文档重试不重复，纠错原文不丢。

### Q2：去重与纠正边界核验（已完成）

- [x] raw facts 不被自动合并或改写，纠正仍由 observations 保存证据与历史。
- [x] 回归同文重复、近似但不同事实、否定变化、数字变化和实体变化。
- [x] 双 hook 用完整 prompt+assistant 判定；KOOK 首次写入失败时第二 hook 可重试，成功后才记录 captured 标记。

验收：只抑制同文档精确重试，任何语义不确定的候选都保留给 consolidation，不自动猜测冲突。

### Q3：按需自动 consolidation（已完成，默认关闭）

- [x] 手动 retain 与自动抓取均只在实际写入新记忆后累计待处理数。
- [x] 支持 `autoConsolidateThreshold`、最小运行间隔、失败退避和持久化状态。
- [x] 复用现有 `kook_consolidate.execute`；不自动 full/factIds，raw facts 只读。
- [x] 每个 dataDir 单飞，锁含 PID/owner token/心跳，支持死锁原子接管、失败释放和损坏状态恢复。
- [x] 提供 pending、lastSuccessAt、lastError、nextRetryAt 等可观测状态。
- [x] observation 对账校验全部输入 fact 的覆盖、fact/observation 证据 id 和 scope；模型空答或伪造 id 时反馈校验错误并最多纠正一次，不放宽证据约束。

验收：低于阈值不调用 LLM；达到阈值只运行一次；并发通知不重入；失败后保留待处理数并可恢复。生产 wiring 测试已验证两条 retain 触发一次真实 `kook_consolidate`。

### Q4：测试、部署与真实验收（已完成）

- [x] 定向测试、插件全量测试和新增生产 wiring/锁回归。
- [x] 更新 README、handoff 与本清单状态。
- [x] 根仓库测试与 `git diff --check`。
- [x] 真实 KOOK 自动整合验证：前两次模型分别返回空 decisions、伪造 fact id，均拒绝写入并保留 `pending=2`；有界纠正后第三次成功，`pending=0`、`deleted=0`、`updated=0`，raw facts 未改动。
- [x] 本次真实运行同时处理既有未覆盖事实，创建 27 条 observations、跳过 12 条；两条新进展原始事实仍保留。
- [x] 直接加载部署目录执行真实钩子：低价值“继续”得到 `count=0`；有效项目事实得到 `count=1`、`degraded=null`、`linkPruned=7`，自动整合 `pending=1`，低于阈值未误调用 LLM。

### Q5：自动注入相关性、同源去重与受控标签（已完成实现）

- [x] 自动注入复用现有混合搜索，默认 30 个候选、最多 3 条、900 tokens；整体搜索预算 `injectionTimeoutMs=3500`。
- [x] 只读现有向量缓存，缺失向量后台单飞预热；超时、冷缓存或 provider 故障降级关键词＋标签，不阻塞 agent。
- [x] 语义、BM25 与可选 reranker 后增加最终质量门槛；时间/图扩展不能单独触发注入，证据不足允许空注入。
- [x] 按 `sourceMemoryIds` 证据交集和规范化同文对 raw fact/observation 去重，不修改 raw facts，不合并纠正或不同日期的进展。
- [x] 显式 `#tag` 与 recall `tag` 参数严格过滤；普通标签及中英文别名只辅助召回，不能单独触发注入。
- [x] 分事实标签最多 3 个，只能来自 `retrievalTagAllowlist`；默认通用主题，项目标签需显式配置。KOOK 明文 tags 禁止私密实体，用户显式全局 tags 不受影响。
- [x] 新增 `inject_search` 诊断，只含 ID、数值、延迟与降级状态，不含原始查询或记忆正文。
- [x] 长查询的单词条弱匹配不再单独注入；完整短语、标签联合证据、语义或 reranker 仍可放行。“继续”等低价值续聊直接跳过检索。
- [x] 自动注入禁用 embedding/reranker 额外重试；向量缓存并发写入使用短写锁、写前重读合并、唯一临时文件和原子替换。

离线合成验收：`plugin/test/fixtures/injection-quality.json` 含 12 条匿名记忆、36 条查询（24 有答案、12 无答案），不是用户真实数据，也不是上游 benchmark。Turn Hit@3 保持 1；Precision@3 从 0.5652（26/46）提升到 1（24/24）；12 条无答案查询均拒识；同源重复从 4 轮降为 0。冷缓存、暖缓存、显式标签、无答案、远程超时/500 和诊断隐私均有专项回归。该结果只用于本合成集回归，不代表真实流量 Precision/Recall。

## 配置与启用边界

- `autoConsolidate` 默认 `false`，避免升级后未经确认自动调用 LLM；真实环境已显式设为 `true`、阈值 10，重启后随 runtime 生效。
- 默认阈值 10、最小间隔 6 小时、初始退避 60 秒、最大退避 1 小时。
- 自动整合失败不影响 retain/recall，pending 不丢失；状态随 KOOK runtime 启停。
- 自动注入新增 `injectionCandidateLimit=30`、`injectionTimeoutMs=3500`；质量阈值集中在 `plugin/lib/injection-quality.js`，调整前必须重跑 36 条合成回归。
- `retrievalTagAllowlist` 是模型分事实标签允许列表，不过滤用户显式全局 tags；不回填或批量改写历史记忆标签。
- 真实验收均直接加载部署目录、真实 LLM 与真实 KOOK 完成；随后已重启 DSH 并复核：最新“已重启”输入 `extracted=0`、`persisted=0`，Knowledge Pages 正常运行，自动整合无待重试错误。Q5 的定量指标仅声明匿名合成集结果，另有三条真实索引定向复核，不外推为线上命中率。

## 不在本轮删除旧数据

已有低价值自动记忆只作为过滤回归样本。任何真实旧记忆清理都单独列出候选项并取得用户确认，不在质量优化中静默删除。
