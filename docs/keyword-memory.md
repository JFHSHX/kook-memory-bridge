# KOOK 关键词记忆与标签升级交接

2027-01-01，基于本地降噪版 `be40329`。适用于仓库根目录的 CLI、`plugin/` 下的 DSH、MCP 和 HTTP 实现。旧 `src/` 兼容入口未接入这套检索。未发布、未部署，未改写现有频道。

## 安装与回退

1. 使用完整源码包时，解压到新目录，保留原有 `~/.dsh/kook-memory` 或 `KOOK_MEMORY_HOME`。不要用示例配置覆盖现有密钥、盐或频道。已有 Git 工作区也可用补丁，选择与当前源码相符的一份。
2. 在源码目录运行 `npm test` 和 `npm run test:relevance`。需要 Node.js 20 或更新版本。已有索引时，下面的三条 CLI 命令只读本地。`tags` 会显示私有名称，避免公开粘贴输出。
3. 将启动路径切到新代码并重启对应的 DSH、MCP 或 HTTP 进程。旧记忆立即可以按正文检索，补全为可选操作。当前设备若没有索引，先用原密钥、原频道及有读取权限的机器人执行 `node cli.js rebuild --dry-run`，核对数量后执行 `node cli.js rebuild`。
4. 需停用查询侧模型时，把 `queryPlanner` 设为 `off`，把 `llmRerank` 设为 `false`。需完全回退时切回旧代码并重启。旧代码能读取原有正文，但修改新格式的记录可能丢失新增字段。

```bash
node cli.js explain "我之前为什么不用向量检索了？" default
node cli.js tags default
node cli.js enrich default --limit 5
```

补丁使用示例，先确认当前目录没有待保存的冲突修改，路径替换为本机文件位置。

```bash
# 旧降噪版 be40329
git apply --check ../kook-memory-bridge-keywords-incremental.patch
git apply ../kook-memory-bridge-keywords-incremental.patch

# 原始 v0.5.0 b25ceb0 单独使用以下两行
git apply --check ../kook-memory-bridge-keywords-from-v0.5.0.patch
git apply ../kook-memory-bridge-keywords-from-v0.5.0.patch
```

## 配置与调用成本

将需要的字段合并到已有 `config.json`。个人别名按 bank 隔离，下面的项目和别名均为示例。

```json
{
  "embeddingProvider": "none",
  "rerankerProvider": "none",
  "queryPlanner": "auto",
  "queryPlannerTimeoutMs": 1200,
  "llmRerank": false,
  "injectionLimit": 3,
  "keywordAliases": { "default": { "银杉": ["小树", "老项目"] } }
}
```

- 纯本地检索可把上面的 `queryPlanner` 改成 `off`。`explain` 强制关闭查询规划、向量和外部重排，只给 ID、统计和原因。已关闭 embedding 时不会生成或预热向量，原有 `vectors.json` 保留。
- 所有模型能力依赖兼容 OpenAI Chat Completions 且支持 JSON 输出的服务，沿用 `llmBaseURL`、`llmModel` 和 `llmApiKeyEnv` 对应的环境变量，默认变量名为 `NS_API_KEY`。可用 `queryModel` 指定同一网关的较小模型。未配置 LLM 时查询保留本地路径。
- 使用 `concise`、`verbose` 或 `custom` 抽取时，原请求同时生成关键词、别名、私有主题、用途及可选失效时间。提示词和输出 token 会增加。`chunks` 和 `verbatim` 可由调用方直接提供 `retrieval`。每条事实最多保留 6 个正文短语、4 组别名和 3 个私有主题。传输超限会尝试裁剪检索提示并标记 `metadata.hintsPruned`，保留手动私有标签与失效信息。
- 默认 `auto` 在 embedding 关闭、LLM 已配置、候选非空、问题带个人或历史线索且本地证据不足时启用。每次最多发一次规划请求，只发送去掉显式标签和排除条件的问题及 UTC 日期。问题本身仍可能包含隐私。`always` 对符合输入检查的非空问题跳过本地充分性判断。进程内最多缓存 64 份规划，5 分钟有效。模型无法指定 bank 或放宽过滤条件。`needsMemory=false` 只可取消自动注入。
- `llmRerank=true` 允许在至少两条记录通过门槛时，向模型发送问题和候选片段，再请求一次排序或剔除。默认关闭。已有外部重排结果、带正向显式标签或已追加原因时跳过。`rerankerProvider` 为独立设置。
- 规划或重排失败沿用本地结果。自动注入默认总预算 3500 ms、3 条、900 tokens，普通 `kook_recall` 默认 8 条。`diagnostics.planner` 可为 `local`、`llm`、`cache`、`timeout`、`error`。`reasons` 中的 `lexical` 表示词组或别名证据，`cause` 表示一条有方向的直接原因。

## 标签和别名

| 字段 | 频道可见性与用途 |
|---|---|
| `tags` | KOOK 消息头明文。手动填写的全局标签保持原样，切勿放入私有信息。模型只能从允许列表选择公开的 `#topic` 主题。 |
| `privateTags` | 写入密文，最多 6 个，每个最长 64 字符。支持 `#project/项目` 和 `#topic/主题/子类`，路径总共最多 4 段。手动项目标签可帮助识别主体，普通问题还需要正文佐证。 |
| `retrieval.topics` | 密文内的推断标签。允许列表中的模型项目标签也进入这里。自然语言查询只做辅助排序，用户显式指定标签时参与匹配。 |
| `retrieval.aliases` | 密文中的原词到同义表达映射。键须在正文出现。单条声明只对该条生效。同一范围内两个不同文档和不同正文共同支持且无歧义时，才复用到其他记录。删除或移出范围后重新计算。 |

```bash
# 下面两条写入或编辑 KOOK，项目名写入密文。只改标签不需要重新提供正文
node cli.js retain "负责人是阿元" "#fact" verbatim --private-tags "#project/银杉,#topic/检索/排序"
node cli.js edit "消息ID" --private-tags "#project/银杉,#topic/检索/过滤"

# 组合筛选与排除，标签之间留空格
node cli.js recall "#project/银杉 #topic/retrieval/* -#topic/检索/排序" default --relevant-only
node cli.js recall "银杉的负责人是谁？" default --relevant-only
```

标签按大小写及全半角归一，内置部分中英主题别名，例如 `#topic/检索` 与 `#topic/retrieval`。精确标签只匹配本级，`/*` 只匹配后代。多标签取交集，`-#标签` 排除标签，`-Redis` 或 `排除“测试环境”` 排除正文词。HTTP GET `/v1/memories` 支持重复的 `tag` 参数，字面量 `#` 需编码成 `%23`。MCP 或 POST `/v1/recall` 可这样调用。

```json
{
  "bank": "default",
  "query": "负责人",
  "tags": ["#project/银杉", "#topic/检索/*"],
  "timeField": "mentioned",
  "window": { "start": "2026-12-01T00:00:00Z", "end": "2026-12-31T23:59:59.999Z" },
  "relevantOnly": true
}
```

- `timeField` 支持 `occurred`、`mentioned`、`created`、`edited`。显式窗口含两端。自然日期按 UTC 计算，次日零点归入次日。“昨天提到”和“昨天发生”使用不同字段。模型猜测的窗口只影响排序。`ended`、`superseded`、过期记录退出自动注入，普通召回仍可查阅。
- `kook_edit` 可单独传 `privateTags` 或 `retrieval` 整体替换，分别用 `[]` 或 `{}` 清空。正文改动会移除过时的推断主题、关键词和别名，保留手动标签、失效日期和状态。`node cli.js tags` 按记录去重，同名标签按公开、手工私有、推断的顺序统计一次。
- 询问原因时，仅在已采纳种子和剩余预算允许时追加一条原因。只解析方向正确、权重至少 0.7 的 `caused_by` 或逆向 `causes`。批内序号限定同一文档、分块、内容哈希及提及时间，重复序号跳过。

## 可选的旧记忆补全

```bash
node cli.js enrich default --limit 5
# 显式执行时会把选中旧记忆的正文交给已配置的 LLM
node cli.js enrich default --limit 5 --apply
```

每批最多 5 条，单次最多 200 条。只处理指定 bank 中尚无提示的原始记忆，跳过超长、抽取失败、命中密钥或提示注入检测的记录。检测有局限，务必使用可信的模型服务。按批落盘，重复执行跳过已有有效结果。`invalid` 表示缺少有效原词、别名或返回下标异常。

补全只更新本地 `retrieval-hints.json`，不会修改 `index.jsonl` 或 KOOK。新写入的密文提示可由 KOOK 重建。旧记录补全的提示仅保留在执行设备。索引与提示缓存均为本地明文，文件权限为 `0600`，请勿上传。修改或删除记录后旧缓存不会参与召回，旧缓存字节仍可能留在磁盘。需要清理本地派生提示时可删除该缓存文件，之后可重新补全。

## 验证边界

在 Node.js 24.24.0 上通过 `npm test` 和 `npm run test:relevance`。`plugin/test/keyword-memory.mjs` 使用合成记录和模拟接口，覆盖写入、编辑、加密往返、标签过滤、歧义、时间、因果、规划、超时及回填。

| 15 条开发用例 | 有答案命中 | 无答案保持为空 | 返回中相关条数 |
|---|---:|---:|---:|
| `be40329` | 3/8 | 6/7 | 3/6 |
| 新版关闭 embedding，含手工构造的检索提示 | 8/8 | 7/7 | 8/8 |
| 新版移除提示，保留原实体和公开标签 | 6/8 | 7/7 | 6/6 |

新增 563 条高重叠干扰项组成 570 条合成记录后，带提示的 15 组结果不变。原有 36 条合成回归继续通过。以上用例参与调试，不能据此推算真实准确率或宣称等同 embedding。尚未验证真实用户库、实际模型的别名质量、延迟及账单。没有共享词、标注或可靠别名时，跨表述召回仍可能失败。
