# 0.7.0-dev.2 交接与试用

本开发构建基于 `v0.5.4` 的 `555df15`。把集中写入、同步保护、离线评测、观察核实和控制台优化放在同一分支，便于整体验证。未创建中间版本的发布标签。

从 `0.7.0-dev.1` 升级可直接沿用原配置、密钥和索引。`dev.2` 主要改动是自动注入、`relevantOnly` 筛选和离线评测。升级不要求重建频道、回填关键词或开启向量。需要回退时恢复旧代码并重启对应客户端进程。

## 先验证运行版本

在仓库根目录运行 `node cli.js version`。MCP 标准输入输出进程在握手时返回 `serverInfo.version`，会话内调用 `kook_status({"localOnly":true})` 应返回同一版本。切换目录或解压 ZIP 后，已经运行的进程会继续报告启动时的版本。先检查客户端的启动路径，再重启那个进程。

`plugin/lib/identity.js` 将涉及运行版本的提问分流到本进程。历史、客户端、其他项目和仅询问发布版的提问继续走普通检索。混合提问的 `releaseVerified: false` 表示尚未核对 GitHub。版本识别是启发式规则，客户端最终如何组织回答由客户端决定。

可先运行 `npm run demo`，在临时频道体验下列操作。使用真实频道前应保留原配置、原密钥及本地数据目录的独立副本。

## 多台设备共用一个写入端

在持有 KOOK 配置和原密钥的设备启动 `node standalone/http.mjs`。建议在该设备私有 `config.json` 设置 `"requireWriteRevision": true`，覆盖普通 HTTP 工具调用。在回环地址未配置管理员令牌时，服务会在数据目录生成 `studio-admin.token`。其他设备可通过受保护的 HTTPS 服务或 SSH 本地转发访问。管理员令牌具有实例级权限，不能交给只需浏览的用户。

在客户端的独立数据目录使用 `bridgeURL` 和 `bridgeToken` 两个配置项，或成对提供环境变量。下面的 Bash 示例假定已将可信服务转发到本机 8787 端口。

```bash
export KOOK_MEMORY_HOME="$HOME/.config/kook-bridge-client"
export KOOK_BRIDGE_URL=http://127.0.0.1:8787
read -rsp "管理员令牌 " KOOK_BRIDGE_TOKEN
export KOOK_BRIDGE_TOKEN
node cli.js status --local
node cli.js status
node cli.js recall "目标关键词" default
```

在 MCP 客户端把相同环境传给 `node plugin/bin/mcp-stdio.js`。令牌存入设备的私密配置或凭据管理器。远程 URL 要求 HTTPS、根路径且不携带查询参数。工具请求拒绝重定向，服务不可用时不会改为直连 KOOK。提交超时后先核对实际状态，避免重复写入。

- `status --local` 查客户端，`status` 访问写入服务并检查频道。客户端召回、编辑、删除都经服务处理。离线 `explain`、`evaluate`、`tags`、`enrich`、备份管理及 DSH 生命周期仍使用本机目录，应在写入端运行。
- 从召回结果取出 `id` 和 `revision`。CLI 使用 `node cli.js edit ID "修订后的正文" --if-revision REV` 或 `node cli.js forget ID --if-revision REV`。MCP 在 `kook_edit` 和 `kook_forget` 中传入 `expectedRevision`。冲突后重新召回并人工合并。若有其他设备绕过服务修改了频道，先完整对账。
- `plugin/lib/bridge-client.js`、`retain-lock.js` 和 `index.js` 共同保护普通记忆的编辑和删除。单写入端串行核对同一消息的修订，旧值返回冲突。相同系统用户下的不同目录另有共享消息锁。独立主机直连 KOOK、其他程序直接编辑频道、资料卡和模型更新都没有远端条件写入保证。

## 只读授权

下面的令牌名是占位符。请分别替换为独立随机值，保存到服务端私有 `config.json`，重启服务。

```json
{
  "requireWriteRevision": true,
  "httpReaders": [
    { "token": "REPLACE_RESEARCH_TOKEN", "banks": ["research"] },
    { "token": "REPLACE_TEAM_TOKEN", "banks": ["research", "team"] }
  ]
}
```

既有 `httpReadToken` 可增加 `httpReadBanks` 数组，或使用 `KOOK_HTTP_READ_TOKEN` 和 `KOOK_HTTP_READ_BANKS=research,team`。为兼容旧配置，省略该范围的旧只读令牌仍能浏览全部库。请撤销不再使用的旧令牌。`httpReaders` 每项都必须指定非空授权列表，令牌不得重复或与管理员相同。

`plugin/lib/http-server.js` 在服务端确定授权范围，`workspace.js` 在计数、搜索和生成图谱前裁剪数据，并过滤越界引用。只读者可以读取授权库内的明文、私有标签和模型，因此需要在分享前审查本库正文中已经复制的敏感信息。只读者不能调用检索工具、启动同步、访问来源推荐或进行写入。

## 同步、回退与保留期

默认保持全量。以下预检只读取频道，确认时保持相同模式并传回本次 `previewId`。

```bash
node cli.js rebuild --dry-run
node cli.js rebuild --expected-preview PREVIEW_ID
node cli.js rebuild --incremental --dry-run
node cli.js rebuild --incremental --expected-preview PREVIEW_ID
```

MCP 的 `kook_rebuild` 和 HTTP 的 `POST /v1/rebuild` 接受 `incremental`、`dryRun` 和 `expectedPreview`。控制台在「数据同步」显示上次完整对账时间，提供「预检频道」与「预检近期消息」。HTTP 保持强制预检。CLI 和 MCP 仍兼容直接提交。已有索引时所有入口在替换前都加密备份，校验索引与状态后再写入。备份失败、错误密钥或网络中断会阻止提交。

`plugin/lib/sync.js` 在所有频道扫描完毕后复查各自首页的消息 ID、时间及内容指纹。变化时丢弃候选，最多再试一次。持续变化会报错，原预检与重扫结果不符时需重新预检。这仍然存在最后一次检查与提交之间的时间窗口。

- `syncMode=incremental` 只合并从最新消息读到上次锚点所在页的记录。`imported` 是合并后的行数。旧消息修改和删除有可能等到完整对账才反映。此时差异表只描述本次合并结果。
- `syncMode=full` 会检查全部历史。首次同步、索引文件变化、频道变化、锚点缺失或上次完整对账已满 24 小时时，下次请求自动全扫。没有定时后台任务。最大页数默认 200，每页默认 50。超过安全上限会中止。
- 产物在数据目录下的 `recovery/`。恢复需要原加密密钥。执行 `recovery-restore` 只在不存在的新目录中写出明文 `index.jsonl` 和 `state.json`，不会写频道、复制凭据或覆盖活动库。核对前不要让其他程序使用恢复目录。备份可能保留已经删除的内容，默认不会过期删除。

```bash
node cli.js recovery-list
node cli.js recovery-verify BACKUP_ID
node cli.js recovery-restore INDEX_BACKUP_ID /path/to/new-drill
node cli.js recovery-export MEMORY_BACKUP_ID /path/to/new-file.json
node cli.js recovery-prune --days 30
```

清理命令只预览备份编号、类型、时间和大小。确认范围后增加 `--apply`，会删除到期的索引与单条备份。创建时间或文件修改时间仍在保留期内的文件都会留下。单条导出不会重建原始消息 ID。

## 核实历史观察

在「数据同步」点击「核对观察」。按项目和文档分组查看待核实条目，详情可对照同库的有效原始事实、来源 ID、时间和高亮差异。`plugin/lib/evidence.js` 最多推荐三条候选。推荐依据包括文档、项目、实体、词面重叠和时间距离，无法自动证明结论。只有确认原文支持观察时才选择「关联为来源」。也可驳回候选、恢复候选、撤销关联或继续保持待核实。

MCP 可一次提交 1–4 个不同的原始事实。发起前先查看观察和每条来源的修订。UI 每次关联一条。`kook_edit` 示例使用占位符。

```json
{
  "bank": "default",
  "id": "OBSERVATION_ID",
  "expectedRevision": "OBSERVATION_REVISION",
  "evidence": {
    "action": "link",
    "sources": [{ "id": "FACT_ID", "revision": "FACT_REVISION" }]
  }
}
```

`dismiss` 带所驳回的来源修订，`reset` 清空驳回列表，`undo` 撤销人工关联。每次操作都需携带观察最新修订。自动整合的来源不允许通过此接口覆盖。关联后保存来源 ID 和修订。来源在本地索引中变化、删除、过期或产生状态冲突时，当前检索会排除旧结论。编辑观察正文会撤销人工关联。旧版 `reviewObservation` 仍保留为无来源人工核实标记，不能提供证据链。

## 无向量评测

### 哪些匹配会被过滤

- 明确询问三段版本号时，正文必须含匹配版本。允许省略前缀 `v`，区分 `2.1.0`、`2.1.00`、`2.1.0-rc.1` 和 `2.1.0+blue`。对比多个版本时，单条证据可以只覆盖其中一个。该规则不验证发布状态，也不能保证每个版本都有答案。
- 问电池品牌时，只有门锁或电池主题的记录可能被拒绝。数量问题优先检查数字和名词是否相邻。时长问题检查单位或有效期描述。这些是词法线索，仍可能漏掉间接说法。
- 对通过阈值和单条预算的候选，若一条关键词结果匹配的线索完全包含另一条的线索，并且还有额外匹配，优先保留更具体的记录。并列线索、独立语义结果、只查标签、跨版本对比、外部重排与同源观察有单独处理。
- 使用 `kook_recall` 的 `relevantOnly: true` 和 `explain: true` 复核。`version` 表示版本不匹配，`less-specific` 表示被更具体的证据覆盖，`partial` 表示已有完整原句。后两项与 `budget` 分开计数。查看未经过注入筛选的历史候选可显式设 `view: "history"`、`relevantOnly: false`。

### 如何读回放结果

`node test/replay.mjs` 在临时目录创建 60 道合成题。真实问句请脱敏并保存在仓库外，每行一个 JSON 对象。把示例 ID 换成本库所有可接受的事实或观察 ID。无答案使用空数组。可选的 `category` 取 `short`、`paraphrase`、`project`、`temporal`、`negative` 或 `other`。

```jsonl
{"category":"short","query":"数仓负责人？","relevantIds":["FACT_ID","OBSERVATION_ID"]}
{"category":"negative","query":"另一个项目的预算？","relevantIds":[]}
{"query":"当前 KOOK 记忆库加载的是哪个版本？","runtime":true}
```

```bash
node cli.js evaluate /path/to/questions.jsonl default --compare-local
node cli.js enrich default --local --limit 20
```

`--compare-local` 固定索引、已有提示、时间和上限 3，关闭向量、画像、远程规划与重排。在临时目录为最多 20 条缺提示的原始事实试算离线关键词和别名，退出时清理。只输出汇总和用例行号。`baseline` 和 `enriched` 都运行当前代码，分别代表补全前、补全后。比较不同代码版本需对同一份快照分别执行命令。

| 字段 | 读法 |
| --- | --- |
| `firstHits`、`turnHitAt1` | 有答案的题中，第一条就命中的题数和比例 |
| `hits`、`turnHitAt3` | 有答案的题中，返回的前三条里有任一标注结果的题数和比例 |
| `precisionAt3` | 返回的已标注条目总数除以实际返回条目总数 |
| `missedLines`、`unexpectedLines` | 漏答或含未标注结果的行号。一题可能同时出现于两列 |
| `changes.gainedLines`、`changes.lostLines` | 补全后从未命中变成命中，或从命中变成未命中的行号 |
| `changes.newUnexpectedLines`、`changes.resolvedUnexpectedLines` | 补全后开始出现或不再出现未标注结果的行号。两次都含未标注结果时，需要另外比较内容 |

先检查丢失命中和新增未标注结果的题，确认标签是否完整。第二条命令只预览。给第二条命令加 `--apply` 才会更新本机 `local-keywords.json`。去掉 `--local` 同时使用 `--apply` 需要外部模型服务和凭据，会向该服务发送选中正文。

日常无向量配置可设 `embeddingProvider: "none"`、`injectionLimit: 3`。如果还要关闭远程查询规划和重排，同时设 `queryPlanner: "off"`、`llmRerank: false`、`rerankerProvider: "none"`。其他明确调用模型的操作仍按配置工作。

## 回归和归档

```bash
npm test
npm run test:relevance
KOOK_TEST_ROUNDS=100 node plugin/test/coordinator.mjs
npm install --no-save --package-lock=false --ignore-scripts playwright@1.66.1
npx --no-install playwright install chromium
npm run test:studio
npm run bench:studio -- --browser --rounds 30
python3 scripts/archive.py --output dist --extract .verify --tag v0.7.0-dev.2
(cd dist && sha256sum -c *.sha256)
(cd .verify/kook-memory-bridge && npm test && npm run test:studio)
```

浏览器回归需要相应 Playwright、Chromium 与系统依赖。归档使用 Python 3 和 Git，从当前 `HEAD` 读取已提交文件，检查双包版本、输入的标签名、ZIP 注释里的提交、路径和校验值。`--tag` 只核对名称，不创建标签。输出路径需未占用。`.github/workflows/test.yml` 在推送和拉取请求运行独立浏览器任务，版本标签额外验证解压副本并上传 Actions 构件。发布到 Releases 仍需独立操作。
