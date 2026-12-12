# KOOK 记忆质量优化清单

更新日期：2026-12-12；真实验收日期：2026-12-06。目标不是逐项复刻上游基础设施，而是让自动记忆更准确、简洁、可恢复。

## 范围

- 保留并优化现有 KOOK 密文事实源、自动 retain/recall、observations、reflect、Mental Models 与 Pages。
- 不把 PostgreSQL/Oracle、分布式队列、多租户、完整 39 工具、admin UI、fs mount、本地神经模型或全部 BM25 后端列为必要任务。
- 附件多模态和 benchmark 属于可选增强，不阻塞本轮质量优化。

## 实测基线

- 当前发布版本 v0.4.1；`ae2d7b2` 的 Mental 自动刷新修复已部署并通过真实验证。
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
- [x] 按真实 KOOK 4000 字符边界设置 3900 安全预算；自动抓取超限时优先裁剪 temporal/entity/semantic 弱链接，正文、因果边与裁剪计数保留，手动 retain 仍严格报错。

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
- [x] 直接加载部署目录执行真实钩子：低价值“继续”得到 `count=0`；有效项目事实得到 `count=1`、`degraded=null`、`linkPruned=7`，KOOK 记忆 id 为 `f0dfacc5-281b-4795-aed8-010049f34cb3`，自动整合 `pending=1`，低于阈值未误调用 LLM。

## 配置与启用边界

- `autoConsolidate` 默认 `false`，避免升级后未经确认自动调用 LLM；真实环境已显式设为 `true`、阈值 10，重启后随 runtime 生效。
- 默认阈值 10、最小间隔 6 小时、初始退避 60 秒、最大退避 1 小时。
- 自动整合失败不影响 retain/recall，pending 不丢失；状态随 KOOK runtime 启停。
- 真实验收均直接加载部署目录、真实 LLM 与真实 KOOK 完成；随后已重启 DSH 并复核：最新“已重启”输入 `extracted=0`、`persisted=0`，Knowledge Pages 正常运行，自动整合无待重试错误。

## 不在本轮删除旧数据

已有低价值自动记忆只作为过滤回归样本。任何真实旧记忆清理都单独列出候选项并取得用户确认，不在质量优化中静默删除。
