# 记忆注入降噪与验证

以下是 2026-12-31 降噪版的历史记录。后续版本增加了关键词、别名、私有标签和直接原因召回。新版调用条件与评估见[关键词记忆与标签升级交接](keyword-memory.md)。

本地改动基于 [KOOK v0.5.0 源码 b25ceb0](https://github.com/JFHSHX/kook-memory-bridge/tree/b25ceb0c00546f478093508ef45e0a189d642197)。这份记录适用于随附的修改版。没有发布新版本、部署到运行中的宿主或改写云端记忆。

## 怎么判断是否起效

DSH 会对本轮问题自动筛选。MCP 与 HTTP 的调用方可以给 `kook_recall` 传下面的参数。未设置 `relevantOnly` 时保留普通检索行为，适合核对原始事实或找回 ID。

```json
{ "query": "Atlas 项目的构建工具是什么？", "bank": "default", "relevantOnly": true }
```

```bash
# 在源码目录运行，只使用测试数据
npm run test:relevance
npm test

# 用已有本地索引检查一次注入。该命令关闭向量和重排服务，不写索引
node cli.js explain "Atlas 项目的构建工具是什么？" default

# 按运行配置返回相关片段。缺少索引会访问 KOOK，已配置的远端检索服务可能收到查询与候选正文
node cli.js recall "Atlas 项目的构建工具是什么？" default --relevant-only
```

`explain` 的输出省略问题和正文。`candidates` 是进入筛选的候选数，`rejected` 是未达到门槛的数量，`duplicates` 是因来源或同文被去重的数量。`resultIds` 和 `reasons` 对应最终片段。`returned=0` 表示本轮没有可注入内容。`fallback` 标明跳过或降级原因。可选的画像行计入 `returned`，单独用 `cardIncluded` 表示。

`kook_recall.count` 表示本次返回数量，`bankEntries` 表示所选库中的索引行数，`entries` 表示本地总索引行数，含配置、指令、观察及模型分块。`kook_status.counts` 按类型列出索引行数。以上数字都不能单独证明云端有多少条独立事实。核对云端需已有原密钥或口令与原盐、机器人凭据和频道读取权限。

```bash
node cli.js rebuild --dry-run
```

预检中的 `imported` 是可解析的记忆单元数，`scanned` 包括普通消息。预检不会替换索引。正式重建遇到解密失败、无效分页、扫描期间索引变化或意外空库时会中止。仅在确认正确频道确实为空后才使用 `node cli.js rebuild --allow-empty`。缓存缺失时，首次写入也需要先成功读取频道历史。

## 哪些内容会进入上下文

| 处理位置 | 行为 |
|---|---|
| `plugin/lib/index.js` 的 `agent/pre-step`、`buildInjectionDetails` | 去除宿主重放的旧注入，用本轮用户消息检索。跳过低价值续聊和纯时间提示。画像默认关闭，摘要参与正常筛选。最终预算包括说明文字、ID 和边界标记。 |
| `plugin/lib/search.js` 的 `searchableEntries` | 先按 bank、类型、显式标签、显式时间窗和模型范围过滤，再调用可选的外部检索服务。自动注入排除低价值自动抓取、抽取失败的原文、失去来源的观察、经明确纠正的旧证据及过期模型。 |
| `plugin/lib/retrieval.js` 与 `plugin/lib/injection-quality.js` | 关键词只用正文打分。长查询优先低频词。混合中英文技术问题检查标识符，减少相似项目串用。时间、图关联和普通标签别名无法单独触发注入。仅标签查询仍可按明确标签命中。 |
| `selectInjectionResults` 与 `evidenceExcerpt` | 合格观察优先，按证据来源及含日期的规范化正文去重。长文选取命中词较集中的片段，每段约 220 字符。仅有相似度时要求较高的分数，拒绝整批接近的高分。 |
| `plugin/lib/embeddings.js` | 远端查询使用本轮取消信号，超时降级到本地关键词。重排结果缺失或分数无效时回退 RRF。后台向量预热独立运行。 |

## 可调参数

下面是配置片段。请合并到已有配置并保留原密钥、盐和频道。无需新增模型或安装 Hindsight。

```json
{
  "autoInject": true,
  "injectionIncludeProfile": false,
  "injectionPreferObservations": true,
  "injectionLimit": 3,
  "injectionMaxTokens": 900,
  "injectionTimeoutMs": 3500,
  "injectionSemanticOnlyThreshold": 0.65,
  "injectionSemanticMargin": 0.04
}
```

- 仍觉得内容偏多时，可先把 `injectionLimit` 调到 1。`autoInject=false` 可关闭 DSH 自动注入，手动召回仍可用。
- `injectionFactTypes` 可限定类型，如 `["world", "observation"]`。开启 `injectionIncludeProfile` 后，仅默认库中与问题直接匹配的画像行有资格展示。画像仍是明文，禁止写入凭据。
- 纯语义放行下限使用绝对阈值。至少三个语义分数时，下限还需达到本批中位数加 `injectionSemanticMargin`。本地 lexical-hash 不能单独放行。启用远端重排时还要通过重排门槛。阈值是本项目默认值，模型变更后应重新评估。
- 远端向量、重排、生成式反思及模型刷新分别需要可用的兼容接口、模型和必要凭据。`explain` 仅用于本地词法排查。已启用远程服务时，实际结果与它可能不同。

## 复测记录

Node 24.24.0 下执行 `npm test` 通过。KOOK 和模型请求使用本地模拟，测试数据与用户索引隔离。

| 场景 | 原始提交 | 修改版 |
|---|---:|---:|
| 新增的完整上下文用例中，10 个应为空的问题仍收到文字 | 10/10 | 0/10 |
| 同一组中，5 个有答案的问题命中预期记忆 | 5/5 | 5/5 |
| 仓库原有 36 条合成问题中的有答案命中 | 24/24 | 24/24 |
| 原有问题中的无答案误注入 | 0/12 | 0/12 |

第一组使用 `plugin/test/injection-context.mjs` 的相同问题、画像、摘要和候选，通过两版 `buildInjectionDetails` 检查最终文本。第二组用 `plugin/test/fixtures/injection-quality.json` 运行两版 `searchInjection`。原有 `injection-quality.mjs` 打印的 `baseline` 是更早的简化算法，不能直接当作 v0.5.0 结果。新增用例还覆盖了 200 条干扰记录、项目名混淆、纠正和遗忘、过时摘要、模拟远程故障及标签过滤。

这些是合成回归结果，不能据此估算个人记忆库的准确率。真实校准建议给一组脱敏问题标注可接受的记忆 ID 或空集，分开看误注入率和有答案命中率。纯词法模式对同义改写及未出现的标识符偏保守。手工写入且缺少来源关联的旧记录不能自动推断为已被纠正。模型保留的 `basedOn` 仍有 5 个 ID 的上限。

## 其他改动与边界

- 编辑、删除和置顶要求目标属于所选 bank。按查询操作需要唯一命中。非默认库的 CLI 操作传 `--bank NAME`。多频道发现不唯一时需显式配置主频道。
- `plugin/test/index-integrity.mjs` 覆盖损坏配置保护、错误密钥、恢复索引、范围隔离、编辑与删除后观察失效、中文长文分块、重试和 MCP 错误标志。手动 `chunks` 多块写入显式指定相同 `documentId` 时可复用已确认的匹配分块。网络中断且无法确认远端是否接收时，应先对账。并发重建检测不能替代完整的跨进程事务。
- 观察按库和范围整合。一个范围超过 50 条时会分批处理，同批相同事实更新已有观察。`enableObservations=false` 会跳过整合并排除观察。反思读取同一份索引中的配置和适用指令。知识页读取会重组分块，并检查模型是否存在。
- 新建索引及诊断文件使用 `0600`。旧文件权限需要单独核对。根包与插件共用脱敏规则。HTTP 非回环监听需要令牌，`/healthz` 表示进程存活。调度预演 `node standalone/index.mjs --once dry-run` 使用现有本地索引，不创建默认模型或修改调度状态。
- 改动保留现有消息格式。没有删除存量低质量记忆，也没有验证线上机器人权限、真实模型分数分布或运行中宿主的加载状态。

## 参考实现

参考 [Hindsight 的当前用户问题提取与召回超时](https://github.com/hindsightai/hindsight/blob/37c5a45dd2dcba511d8e00ac9e5bf76522b60e58/hindsight-integrations/openclaw/src/index.ts#L3111-L3207)、[分数下限与观察优先](https://github.com/hindsightai/hindsight/blob/37c5a45dd2dcba511d8e00ac9e5bf76522b60e58/hindsight-api-slim/hindsight_api/engine/memory_engine.py#L11480-L11594)和 [BM25 的低频词选择](https://github.com/hindsightai/hindsight/blob/37c5a45dd2dcba511d8e00ac9e5bf76522b60e58/hindsight-api-slim/hindsight_api/engine/search/bm25_term_selection.py#L1-L25)。筛选规则、中文分词、默认阈值及评估集由本项目实现。
