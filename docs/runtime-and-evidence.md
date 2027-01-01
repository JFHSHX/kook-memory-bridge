# KOOK Memory Bridge 0.5.4 升级与验收

版本判断以当前会话实际连接的进程为准。历史交接、发布公告与 Git 标签各自描述特定时间的代码。

## 1. 升级和核对版本

保留旧代码及原数据目录。停止旧写入端，同步升级 MCP、DSH、HTTP 和调度进程的代码，保持原 `KOOK_MEMORY_HOME` 与密钥。启动后分别检查。

| 入口 | 核对方式 | 含义 |
| --- | --- | --- |
| CLI | `node cli.js version` | 当前目录插件包的版本 |
| MCP | `kook_status({"localOnly":true})` | 已加载的版本、按类型统计的本地行数、向量提供者、注入上限。无需接入频道 |
| HTTP | 携带管理员或只读令牌请求 `GET /healthz` | 该 HTTP 进程的版本、运行时间和工具数。频道和解密状态另做预检 |
| 控制台 | 记忆库设置 → 运行版本 | 连接的 HTTP 进程 |

`kook_recall({"query":"KOOK 版本号"})` 对明确的进程问题返回 `mode=runtime`、`basedOn=[]`。历史发布查询请用 `view=history`。自然语言分类有边界，混合问题先查状态，再单独查询发布记录。更新磁盘后老进程仍可能使用原代码，重新连接或重启对应客户端，再检查 `version`。

## 2. 把当前值和历史事件分开

两个时点的值应分两次保留。示例可在隔离演示库通过 `kook_retain` 写入。

```json
{"bank":"default","mode":"verbatim","text":"银杉数据库使用 SQLite","privateTags":["#project/银杉"],"retrieval":{"stateKey":"silver/database","validFrom":"2026-01-01T00:00:00Z"}}
```

```json
{"bank":"default","mode":"verbatim","text":"银杉数据库使用 PostgreSQL","privateTags":["#project/银杉"],"retrieval":{"stateKey":"silver/database","validFrom":"2026-06-01T00:00:00Z"}}
```

```bash
node cli.js recall "银杉数据库" default --view current
node cli.js recall "银杉数据库" default --as-of 2026-03-01T00:00:00Z
node cli.js recall "银杉数据库" default --view history
```

预期依次命中新值、旧值、两条记录。`asOf` 回看有效时间，`window` 限制检索时间范围。生效区间为左闭右开。同一库同一 `stateKey` 按 `validFrom`、事件开始时间、提及时间、写入时间的优先级确定起点。先选出给定时刻的最新值，再匹配正文和标签。最新值到期后不会复活更早值。同一生效时刻有不同值时，当前视图暂不使用这些值，请从「状态冲突」筛选后核查。

仅将互斥、单条的原始事实放在同一状态标识下。并存的选择请用不同标识。历史文本和 LLM 提示不会自行生成替换关系。编辑时只改时效请使用 `kook_edit` 的 `validity`，它整体替换四个时效字段。`retrieval` 会整体替换检索提示。原地改写或删除后无法凭 `asOf` 还原原文，需保留不同修订的独立记录。

`auto` 下，普通检索允许查看历史，自动注入与问答默认优先使用有效证据。明确的历史或当前措辞可切换视图。手动历史检索仍排除引用缺失或过期来源的派生观察，原始观察可在控制台查阅。

## 3. 核实观察与回放注入

有来源的观察按 `sourceMemoryIds` 校验证据是否仍存在、在同一库且没有被更正。直接写入的观察标为手动。老记录缺少来源 ID 和可信标记时列为「待核实」，默认不作为自动注入和回答证据。请核对原文再点「人工核实此观察」。撤销核实或改写已核实的正文后恢复待核实状态。人工核实不会生成来源 ID。这两种核实操作都会修改频道中的加密记录。

「召回调试」的手动筛选用于检查质量门槛。「模拟 DSH 注入」按服务端配置运行，网页还比较当前页面上一次模拟的注入文本。真实 DSH 会处理会话事件和旧注入重放。MCP 客户端如何使用返回结果由该客户端决定。长度达到 16 个字符的原句有完整匹配时，词法筛选会移除仅局部匹配的候选，保留独立语义证据与直接因果补充。

## 4. 对账和本地恢复

```bash
node cli.js rebuild --dry-run
node cli.js rebuild --expected-preview "$PREVIEW_ID"
node cli.js recovery-export "$BACKUP_ID" /安全目录/旧索引.jsonl
```

先看预检返回的可导入数、仅云端、仅本地、同 ID 更新与未变行数。`PREVIEW_ID` 取预检的 `previewId`，`BACKUP_ID` 取确认结果的 `backup`。实际替换前会再次全量扫描并匹配频道内容与本地索引版本。发生变化请重新预检。HTTP 工作区要求预检，CLI 和 MCP 兼容旧的直接重建方式，只有提供确认编号才会自动归档原索引。

本机已有索引时，确认流程会先把原索引和状态加密保存至数据目录的 `recovery/`，回读校验通过才替换。`recovery-export` 只把原索引明文导出到未占用的文件名。手动恢复前停止写入并保留当前文件，核对解密后的内容，再决定是否替换本机索引。控制台删除时默认勾选单条加密备份，取消勾选可避免新增该副本。单条备份可离线导出 JSON，重新写入会获得新 ID。导出不会自动还原频道或证据引用。备份使用原密钥，并会留在本机直至自行清理。

`index.lock` 保护同一数据目录内的短提交。网络请求返回后重新合并最新索引。共享数据目录的编辑、删除和已有观察的整合还按消息 ID 串行执行。网页编辑、核实和删除会对照打开详情时的修订标识。未传 `expectedRevision` 时按最新正文合并指定字段，连续写同一字段以后写入的值为准。

不同机器或不同数据目录同时修改同一条频道消息仍存在竞争窗口。全量扫描也无法锁住频道，扫描过某一页后其他客户端写入的内容可能要到下一次预检才能看到。建议错开写入，重建后再预检确认。当前没有切换到增量同步或 SQLite。

## 5. 离线评测与回退

```bash
node cli.js enrich default --local --limit 20
node cli.js evaluate /安全目录/问题.jsonl default
node cli.js enrich default --local --limit 20 --apply
node cli.js evaluate /安全目录/问题.jsonl default
```

把问题放在仓库外，按当前库的实际 ID 标注。每行一个 JSON 对象。无答案写空数组，版本问题单独计数。

```jsonl
{"query":"银杉现在用什么数据库？","relevantIds":["替换为当前事实ID"]}
{"query":"火星温室的浇灌周期？","relevantIds":[]}
{"query":"KOOK 版本号","runtime":true}
```

`evaluate` 只读取本机快照，固定上限 3，禁用向量、外部规划与重排、固定画像。每题独立回放。`turnHitAt3` 为有答案问题中至少命中一条标注记录的比例，`precisionAt3` 为所有返回记录中的标注命中比例。`noAnswerFalseAccept` 衡量无答案问题的误注入。`unexpectedRuntime` 统计普通问题误判为运行版本的次数。正例应列入所有认可的来源 ID，包含可接受的观察。分母为空时指标为 0。先看各类样本数量，避免以小样本推断总体质量。

本机补全只写 `local-keywords.json`。试验前如已有该文件先在安全目录保留副本。移走新增缓存或换回旧副本即可撤销。省略 `--local` 再执行 `--apply` 会把选定正文发给所配置的兼容 LLM，需要配置服务地址、模型和凭据。

## 6. 验收与发布

```bash
npm test
npm run test:relevance
npm run test:studio
npm run bench:studio -- --browser
```

后两项需要可用的 Playwright 和 Chromium。仅运行 `npm run bench:studio` 可测服务端快照和压缩体积，环境支持 `node:sqlite` 时额外测试临时内存表。详见[验证记录](verification.md)和[权限说明](studio.md)。发布前应确认根包和插件版本一致，在干净目录重测压缩包，检查打包清单不含数据、令牌和恢复文件，再决定是否打标签。
