# 验证记录 / Verification log

## 2027-01-01 开发构建 0.7.0-dev.2

本机 Linux 的归档解压副本通过 Node.js 20.20.2、22.24.0、24.24.0 的 `npm test`，以及 Node.js 24 的 `npm run test:studio`。后者使用演示频道和 Chromium。随后删除两处旧验证记录中的真实记忆标识，保留验证结论。未运行远端 CI。

`npm run test:relevance` 新增 `plugin/test/query-precision.mjs`。覆盖带前缀与无前缀版本、预发布和构建后缀、IPv4、同版本不同项目、跨版本对比、错误版本的关联原因、数量与时长、并列答案和预算。`test/cli.mjs` 与 `test/replay.mjs` 检查首条命中、对比行号以及输出不泄露问题和 ID。

随仓库提供的 60 道合成题在无向量路径上维持上一版分数。原始状态首条和前三条均命中 35/40，返回的 40 条均在标注中。临时补全后两项均为 37/40，返回的 42 条均在标注中。两次无答案误注入均为 0/20。`changes.gainedLines` 为第 3 和 15 行，无丢失命中或新增未标注结果。真实索引、私有问句及标注不随仓库分发。这组结果没有比较在线模型。

## 2027-01-01 开发构建 0.7.0-dev.1

Linux 本机验证。`npm test` 在 Node.js 20.20.2、22.24.0 和 24.24.0 上通过。此处记录本机结果，远端工作流须在 GitHub 运行后另查。运行命令、配置与限制见[本轮交接](reliability.md)。

### 相关性

使用相同的 `test/replay.mjs` 合成问题及 `standalone/evaluate.mjs` 计分。旧版在临时目录的 `555df15` 代码上仅移入评测脚本。关闭向量、模型规划、画像及外部重排。每次最多选 3 条。新规则开发时查看过这套题，结果适合回归，无法用来估计真实用户准确率。

| 运行方式 | 短问 | 改写 | 同名项目 | 时间更正 | 无答案误注入 | 有答案命中 | 已返回条目精确率 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.5.4 | 4/10 | 6/10 | 10/10 | 10/10 | 5/20 | 30/40 | 35/40 |
| 0.5.4 加本地补全 | 4/10 | 6/10 | 10/10 | 10/10 | 5/20 | 30/40 | 35/40 |
| 当前默认词法 | 9/10 | 6/10 | 10/10 | 10/10 | 0/20 | 35/40 | 40/40 |
| 当前加本地补全 | 10/10 | 7/10 | 10/10 | 10/10 | 0/20 | 37/40 | 42/42 |

历史问题可以返回两条有效标注。最后一行漏掉第 11、12、18 题，对应月底汇总、小流量上线比例和消息中间件。原有 36 题注入回归、包含 563 条词面干扰的 15 题回归也通过。无真实标签集和在线向量对照。

### 可追溯性、同步和权限

- `KOOK_TEST_ROUNDS=100 node plugin/test/coordinator.mjs` 用两个客户端目录和同一模拟写入服务并发。编辑与编辑、编辑与删除各 100 轮，每轮仅一个成功，重建预检差异为 0。另测独立 CLI 和标准输入输出 MCP、拒绝旧修订、错误令牌、断开服务后无本地补写。未测试各主机绕开服务直连频道。
- `plugin/test/sync.mjs` 覆盖末页新增、连续变化、增量合并、锚点删除、满期全扫、旧消息更正及删除。CLI、MCP、HTTP 分别模拟错误密钥、备份路径异常和连接中断，旧索引逐字节一致。另测恢复到新目录、清理预览、状态落盘失败回滚。进程被强制终止或存储设备断电的完整恢复过程尚未实测。
- `plugin/test/trust.mjs` 核验运行版本正反例和混合提问。`plugin/test/evidence.mjs` 验证 30 组模拟观察、候选不自动采信、同库核对、驳回、撤销、修订变化、删除和重建。`plugin/test/scopes.mjs` 验证授权库过滤、跨会话切换、写后可见、派生缓存和时间边界。
- `test/studio.mjs` 使用 Playwright 1.66.1 与 Chromium 演示频道，覆盖登录、图谱、关联与撤销、编辑、全量和近期同步、窄屏布局。在临时副本改坏图谱选择器后返回非零退出码。

### 快照性能

`npm run bench:studio -- --browser --rounds 30`，Node.js 24.24.0，同一机器每档 30 轮。下表时间均为毫秒，按 P50 / P95 排列。浏览器首屏按导航开始到图谱统计可见计算，复用浏览器和服务端。详情、搜索直接测服务端快照函数，冷读每次新建工作区对象，热读复用已经预热的对象，两项均不含网络传输。查询峰值为独立 Node 进程的最大 RSS，含冷热两部分，不包含 Chromium。多轮执行受机器其他负载影响。

| 数量 | 图谱首屏 | 详情冷读 | 详情热读 | 搜索冷读 | 搜索热读 | 查询峰值 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 597 / 893 | 12.65 / 40.45 | 0.25 / 0.56 | 12.38 / 27.51 | 1.00 / 5.64 | 219 MiB |
| 10,000 | 786 / 971 | 103.60 / 158.55 | 0.32 / 0.67 | 112.28 / 157.99 | 9.71 / 16.58 | 443 MiB |

两档均能检索并打开最旧的记录。缓存按服务实例、数据目录、授权范围、记忆库和索引、提示文件的状态隔离。在事实生效、过期或时钟回拨时失效。仍保留 JSONL。图谱首次读取和全文搜索仍随数据量增长。

## 2027-01-01 正式版 0.5.4

相对 `0.5.4-dev.1`，正式版增加同一数据目录内的消息写入锁。模拟频道复现了两个请求从同一版本开始修改正文和标签，后写覆盖先写的问题。`plugin/test/trust.mjs` 同时发起编辑与删除，检查过期版本被拒绝。未指定版本时，另测正文与标签能分别保存，重建预检无差异。跨设备并发仍需错开写入。运行进程的核对步骤见[升级与验收](runtime-and-evidence.md)。

## 2027-01-01 开发构建 0.5.4-dev.1

本地环境为 Linux 和 Node.js 24.24.0。回归测试使用合成记忆、模拟 KOOK 与模拟模型。真实库只用于单独的只读频道对账和本机恢复检查。未调用在线语言模型或向量服务。未在本机验证 Node.js 20、22 或 GitHub 托管工作流。

| 检查 | 结果 |
| --- | --- |
| `npm test` | 通过。`plugin/test/trust.mjs` 覆盖历史版本干扰、跨库状态、冲突、时点、观察核实、并发保存、过期预检和加密恢复。`plugin/test/http-server.mjs` 覆盖本机默认登录、只读权限、分页与跨库详情 |
| `npm run test:relevance` | 通过。加入长原句优先和模拟 DSH 的画像、关闭注入案例。`test/cli.mjs` 验证离线评测不输出正文、问题或标注 ID |
| `npm run test:studio` | 隔离 Chromium 回归通过。验证登录、图谱、版本、连续模拟去重、详情全文检索、状态字段、写入与删除、确认重建、窄屏导航 |

`npm run bench:studio -- --browser` 单次本机样本如下。每个投影使用单独 Node 子进程，快照耗时包含读取、生成和序列化，峰值为该进程的最大常驻内存。首屏测量从浏览器导航至图谱统计出现。两种规模都能搜索并打开最早一条记录的全文。

| 合成行数 | 原完整响应 / 字节 | 图谱摘要 / 字节 | 摘要 gzip / 字节 | 快照耗时，完整 → 摘要 | Node 峰值，完整 → 摘要 | 图谱首屏 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 1,383,211 | 502,527 | 23,351 | 46 → 43 ms | 84 → 70 MiB | 842 ms |
| 10,000 | 13,861,151 | 5,024,467 | 220,243 | 318 → 197 ms | 161 → 127 MiB | 988 ms |

合成正文重复度高，实际压缩率会变化。初始图谱仍会读全库和传输全部摘要。万条样本从 JSONL 导入 SQLite 内存表用时 192 ms，按主键读取并解码 1,000 次用时 11 ms。这项探测未覆盖磁盘持久化、权限和多进程一致性，未据此迁移生产索引。

一轮本机隔离试验暂存 20 条离线关键词。用 9 条具有唯一前缀的原文片段和 9 条预期无关的问题回放，补全前后均命中全部原文，9 条无关问题均未注入。长原文完整匹配优先后，前述 9 条定位问题额外返回的记录合计从 10 条降至 0 条。另一组 3 条较短原文前缀未命中指定原始 ID。样本由原文构造，未独立标注所有可接受的关联记录，无法推断真实对话的准确率或与向量检索的差距。未全量回填。

## 2027-01-01 写入修正版 0.5.3

在 Node.js 24.24.0 与临时数据目录中运行。模拟 KOOK 和远端模型，使用实际加解密、索引、工具入口、DSH 事件和本地向量实现。未接入真实频道或在线模型。3980 是本版代码预算，本轮没有重新测量服务端上限。

| 命令 | 结果与覆盖 |
|---|---|
| `npm run test:retain` | 原去重套件通过，新增 `plugin/test/retain-integrity.mjs` 的 25 项通过。包含项目隔离、数字和否定、时间和有效期、回执丢失、断点重建、跨进程并发与非默认库整理。 |
| `npm run test:relevance` | 注入、检索、上下文与关键词回归通过。合成测试保留 8 项命中与 7 项空注入，加入 563 条干扰记录后结果一致。 |
| `npm test` | 根目录、插件和独立调度测试通过。`plugin/test/units.mjs` 校验 3980 边界，`plugin/test/keyword-memory.mjs` 同时校验预算内保留提示和超限精简。 |

另用原审查脚本复核 `v0.5.2` 暴露的问题，19 项从 5 项通过提升到全部通过。它与仓库内的场景部分重叠，不能相加作为独立用例数或推算生产准确率。

## 2027-01-01 关键词与标签版

`npm test` 与 `npm run test:relevance` 在隔离环境中通过。详见[新旧对照和验证边界](keyword-memory.md#验证边界)。模拟了实际模型的接口，未连接真实 KOOK 和模型服务。

## 2026-12-31 本地修改版

见[记忆注入降噪与验证](relevance.md)。`npm test` 在隔离目录通过，新增测试直接检查最终注入文本、写入重试与重建失败保护。本轮未连接真实 KOOK 或模型服务。下文保留原有验证历史。

日期：2026-11-15。基线：上游 `vectorize-io/hindsight@5318be8`。

## 自动化测试

`npm test` 覆盖：

- 旧 CommonJS mock e2e、统一 CLI 子进程
- MemoryUnit/kmb1/kmb2、双时间轴、实体/链接、payload
- bank 隔离、bank config、文档 hash/切块、directives
- Defense 46＋1 类：CJK、特定前缀、GitHub 家族、支付、PEM/JWT/DB、Luhn/UUID、block/allow/policy
- TEMPR：BM25、cosine、受控标签辅助/显式过滤、时间窗/时间桶/传播、link expansion、RRF 数值、乘法 boost、预算
- 自动注入：冷/暖向量缓存、超时降级、最终质量门槛、同源证据去重、无答案拒识、诊断隐私；36 条匿名合成查询的基线/优化对照
- lexical-hash、OpenAI embeddings、向量缓存、TEI rerank、故障 RRF 回退
- LLM JSON/客户端/抽取/observation/reflect 引用校验
- append-only→精确强化→LLM 纠正保历史→reflect→mental model 完整闭环
- DSH 14 工具注册、生命周期注入去重、长文档 chunks、mock concise
- reflect-agent 多轮检索、decision model 真实 id 校验、Knowledge Pages 原子生成、consolidation 状态机与锁、HTTP 鉴权与通用执行、cron/dry-run
- 自动抓取去噪、完整会话幂等、KOOK 首次失败重试、KOOK 传输预算与弱链接裁剪
- 自动整合阈值/间隔/退避、生产 wiring、跨 bank 单飞、死锁接管、模型 fact/observation id 与证据覆盖校验
- MCP handler 与真实 stdio 子进程

## 真实 KOOK 实弹

使用独立 `validation` bank，结束后删除全部临时单元并重建：

1. 缓存备份后删除，从真实频道全量恢复；稳定 msgId 不变。
2. `kmb2` 的 bank/document/entities/links 重建后完整，原位编辑不丢字段。
3. bank config 的 disposition/retain mode 重建后保留。
4. reflect 无 LLM 时返回真实分层证据，不生成伪答案。
5. append-only observation 写入成功；重复事实强化为 proof=2，刷新缓存后保持。
6. directive 进入 reflect applied ids；mental model scoped stale 正确。
7. 显式 `embeddingProvider=local` 开启语义臂并生成向量缓存。
8. 清理后默认缓存恢复为 3 条真实开发/验证记忆，重建失败数 0。

## 未伪装成已验证的部分

- 已使用 OpenAI-compatible LLM 与 NVIDIA 8B embedding 做真实 concise、Semantic、Mental Model full/delta、reflect 与全量重建验收；历史未配置 LLM 时的记录仅作对照。
- lexical-hash 是确定性词汇回退，不是神经语义 embedding。
- 未运行上游 PostgreSQL/torch 服务，也未跑 LongMemEval/LoCoMo；不声称 benchmark 对齐。

## 2026-11-21 v0.4.0 真实验收

- HTTP `/healthz` 与 `/v1/tools` 均返回 14 个工具；`kook_http` 自身也包含在注册表中。
- 真实 reflect 返回 `mode=reflect`、`iterations=2`、decision model 启用，回答包含真实证据 ID；decision model 能识别证据不足。
- `kook_consolidate` 返回 `state=committed`；失败状态持久化并可恢复。
- 三频道 `文字频道/mental/exp` 路由实测通过；跨频道重建 `imported=195, failed=0`。
- embedding 上游拒绝时按预期回退关键词/RRF，reflect 不被单条拒绝拖垮。

## 2026-12-06 自动记忆质量真实验收

- 直接加载部署目录，以真实 OpenAI-compatible LLM、embedding 与 KOOK 执行，不仅依赖 mock。
- 低价值输入“继续”返回 `count=0`、`quality.empty=1`；宿主重启后的“已重启”同样得到 `extracted=0`、`persisted=0`。
- 有效项目事实返回 `count=1`、`degraded=null`；超长密文自动裁剪 7 条可重建弱链接，正文与因果边保留。该事实随后由 semantic 与 keyword 两个检索臂共同召回。
- 真实自动整合前两次分别遇到空 `decisions` 和伪造 fact id，均拒绝写入并保留 `pending=2`；有界纠正后第三次成功，`pending=0`、`created=27`、`skipped=12`、`updated=0`、`deleted=0`，raw facts 未修改。
- 重启后 `autoStartRuntime=true`，Knowledge Pages 正常运行且 `lastError=null`；自动整合状态可读、连续失败数为 0。
- 根仓库与插件全量测试通过。相关实现和提交范围见 [质量优化记录](quality-optimization.md)。

## 2026-12-12 自动注入质量离线验收

- 36 条匿名合成查询中，Turn Hit@3=1 保持不变，Precision@3 从 0.5652 提升到 1，同源重复 4→0，12 条无答案查询均未误注入。
- 冷缓存先降级并后台预热，暖缓存可进入语义臂；远程 embedding 超时和 HTTP 500 均有界回退，诊断不保存原始查询/正文。
- 该合成集不是 LongMemEval/LoCoMo，也不是用户真实流量；不能把此 Precision@3 当作线上命中率。真实部署复核单独记录。

## 2026-12-12 自动注入真实缓存复核

- 使用真实 OpenAI-compatible embedding、真实索引和源码执行定向回归，不修改记忆正文；只记录命中 ID、数量和耗时。
- 相关优化问题返回 1 条预期记忆，原因 `semantic`，耗时 2326ms，无降级；无关的火星烹饪问题返回 0 条，耗时 1859ms，无降级。
- 低价值“继续”返回 0 条，原因 `low-value-prompt`，耗时 2ms。远程重试在自动注入中禁用，整体预算为 3500ms。
- 同步部署目录后直接加载部署副本复验，三条数量仍分别为 1/0/0；该轮两个远程查询耗时 3950ms/3742ms，触发 `timeout` 后由关键词降级保持正确取舍，“继续”仍为 2ms。
- 这些定向样本只证明所列问题已修复，不代表真实流量 Precision/Recall；远程网络波动时，3500ms 预算保证有界降级，但不保证语义臂每轮都完成。
- 2026-12-12 重启后的宿主真实 pre-step 已出现新版诊断字段：“已重启”被 `low-value-prompt` 拦截，`durationMs=2`、`candidates=0`、`returned=0`，对应 `inject_unchanged chars=0`，确认当前宿主已加载部署副本。
