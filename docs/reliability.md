# 0.7.0-dev.6 交接与试用

本开发构建基于 `v0.5.4` 的 `555df15`。把集中写入、同步保护、离线评测、观察核实和控制台优化放在同一分支，便于整体验证。未创建中间版本的发布标签。

从 `0.7.0-dev.1` 到 `dev.5` 的任一版本升级可沿用原配置、密钥和索引。先升级集中服务，再升级每台设备上的 MCP 和 CLI。`dev.2` 及更早进程没有设备过滤。`dev.3` 及更早版本不认识自动摘录的使用范围，可能直接注入或用 LLM 覆盖它。建议升级所有读取端和调度器后再启用主题维护。升级不要求重建频道、回填关键词或开启向量。回退时恢复旧代码并重启对应客户端进程。

## 先验证运行版本

在仓库根目录运行 `node cli.js version`。MCP 标准输入输出进程在握手时返回 `serverInfo.version`，会话内调用 `kook_status({"localOnly":true})` 应返回同一版本。切换目录或解压 ZIP 后，已经运行的进程会继续报告启动时的版本。先检查客户端的启动路径，再重启那个进程。

`plugin/lib/identity.js` 将涉及运行版本的提问分流到本进程。历史、客户端、其他项目和仅询问发布版的提问继续走普通检索。混合提问的 `releaseVerified: false` 表示尚未核对 GitHub。版本识别是启发式规则，客户端最终如何组织回答由客户端决定。

可先运行 `npm run demo`，在临时频道体验下列操作。使用真实频道前应保留原配置、原密钥及本地数据目录的独立副本。

## DSH 手机端自动保存

适用于 DSH 通过 stdio MCP 接入记忆桥的场景。升级时先更新集中写入服务，再切换手机上的 MCP 入口。用 `kook_status({"localOnly":true})` 检查版本 `0.7.0-dev.6`、能力 `dshAutoSave` 和实际状态。设备标识保存在各自的状态目录，换机时不要复制。

### 选择范围与启动

1. 监视器会读取指定目录下所有工作区的 `<会话>/session.v4.jsonl.zstd` 和 `<工作区>/<会话>/session.v4.jsonl.zstd`。默认目录是 `KOOK_MEMORY_HOME` 的同级 `sessions`。可通过 MCP 进程的 `KOOK_DSH_SESSIONS_HOME` 指定专用目录。只选择允许读取的会话，其他格式暂不支持。
2. 在原有私有 `config.json` 中添加 `"dshAutoSave": true`，保留所有原有连接配置。原插件的 `autoCapture` 单独开启不会启动监视器。显式设为 `false` 也会禁止扫描。仅用 MCP 可省略 `autoCapture`，避免同时启用原插件的 LLM 会话抽取。进程环境 `KOOK_DSH_AUTOSAVE=0` 会关闭 DSH 保存。
3. 优先使用内置 Zstd 的 Node.js。Node 20 可用 `/usr/bin/zstd`，或通过 `KOOK_DSH_ZSTD_PATH` 指定可信的可执行文件绝对路径。缺少解码器时扫描会返回 `zstd-unavailable`；找不到会话目录时返回 `sessions-unavailable`。这两种情况都不会推进扫描进度。
4. 重启 DSH 的 MCP 连接。仅客户端名为 `dsh-mcp-client`、`dsh-go`、`dsh` 时自动启动。客户端名称只用于选择入口。未识别的客户端可用 CLI 手动扫描。默认每轮结束后等 60 秒，`KOOK_DSH_WATCH_INTERVAL_MS` 可设置 1000 到 2147483647 毫秒。
5. 首次启用、切换会话根目录、更换同路径会话或从旧开发分支迁移时会记录已有进度。先确认成功扫描过一次，再开始新任务。随后两次扫描之间创建并完成的短会话也会处理。只处理已完成回合的成果摘要，过滤指令注入、疑似敏感信息和明确拒存的对话。筛选有误判风险。日期与 `#dsh`、`#auto-capture`、`#exp` 公开，正文和设备信息在 KOOK 加密，本地索引含明文。

### 检查、暂停与恢复

在项目根目录运行，CLI 与 MCP 需要相同的数据目录、会话目录及设备环境。

| 命令 | 用途 |
| --- | --- |
| `node cli.js dsh status` | 查看是否启用、最近扫描、最后写入与 DSH 待发数量。已配置并不保证后台连接正在运行。 |
| `node cli.js dsh scan` | 主动扫描一次，可能产生真实写入。文件未变化时跳过解压。 |
| `node cli.js dsh pause` | 开始私密工作前执行并等待返回。停止读取与新投递，保留暂停前的加密队列。 |
| `node cli.js dsh resume` | 私密工作结束后执行。先记录当前进度再恢复，跳过暂停期间的输入及跨越恢复点的旧任务。 |
| `node cli.js dsh sync` | 直连时先核对新记录，再重试 DSH 待发项。无须安装 Codex。 |
| `node cli.js dsh preview` | 从标准输入接收模拟的 `{"inputMessages":["继续"],"answer":"已完成示例项目的回归验证。"}`，只在本地预览。 |

单轮可说“这轮不要保存”。需要排除整个时段请用 `pause` 和 `resume`。监视器只能观察轮询时的配置，离线时或两轮之间手工关掉又打开配置，无法可靠识别暂停区间。已交给网络的请求无法撤回。

- 定时扫描也会重试 DSH 队列。每个来源有自己的队列和开关，匹配本机、目标和密钥的旧 DSH 队列项会自动迁移。切勿上传 `dsh-outbox/`、`dsh-watch-state.json`、`dsh-events.json` 和本地密钥。升级前如有积压，请先停掉旧监视进程。
- `configuration-error`、`queue-full`、`review` 或 `session-unreadable` 需要核对配置、待发数量、索引或原会话。保留原文件，恢复后再次扫描。单文件压缩前后均以 64 MiB 为上限。损坏或正在写入的帧会留待重试。
- 两个来源都使用本地规则、精确去重和设备范围。自动保存不会额外调用 Embedding、LLM 或触发自动整合。多台直连设备之间没有全局唯一保证。

## Codex 自动保存

### 开启与停用

该功能默认关闭。DSH 的 `autoCapture` 与 Codex 独立。每台电脑都要使用自己的 Codex 用户配置和设备标识。已在 Codex CLI 0.180.0 验证 [官方完成通知](https://developers.openai.com/codex/config-advanced/#notifications)。没有验证其他客户端是否发送相同的通知。

**先评估隐私范围**。用户级 `notify` 对该配置下的所有项目生效。Codex 会将本轮输入、最终回答、工作目录等作为一个 JSON 命令行参数传给本机程序。在程序启动的短时间内，能查看进程参数的用户或审计工具可能读到原文。超长消息还可能超过操作系统的参数长度上限。共享系统、敏感项目可使用独立且未安装通知的 `CODEX_HOME`。单轮说“这轮不要保存”只阻止入库，通知仍会在本机传递。规则可能误判或漏判。

1. 选定固定的安装路径，保留原来的数据目录、密钥、频道和索引。安装需要已配置的直连 KOOK，或同时设置集中服务地址及令牌。集中服务需先升级到支持 `codexAutoSave` 的版本。通知进程独立启动，无法使用只填在 MCP 子进程环境里的凭据。建议用现有私有 `config.json`。
2. 在仓库根目录执行下列命令。将第一行替换为本机 MCP 已使用的数据目录。不要从另一台电脑照抄路径或复制设备标识。

```sh
export KOOK_MEMORY_HOME="/已有数据目录"
node cli.js codex install
node cli.js codex status
```

3. 完全退出并重新启动 Codex CLI。安装器在 `$CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）顶部注册 Node、通知脚本和数据目录的绝对路径。检测到已有其他 `notify`、修改过的管理块或符号链接会停止，保留原文件。移动目录或更换 Node 路径前用原安装执行 `node cli.js codex uninstall`，再从新路径安装。
4. 完成一个实际开发任务，检查 `node cli.js codex status`、`kook_status({"localOnly":true})` 或管理端的“记忆库设置”。`installed` 说明配置已写入。`lastTurn` 说明通知已经到达，`lastSavedAt` 记录最近一次成功新增。Studio 反映运行服务的那台电脑。搜索 `#codex` 核对记录及设备来源。
5. 在数据目录的 `config.json` 设置 `"codexAutoSave": false` 暂停处理和启动同步。只关闭启动同步可用 `"codexAutoSync": false`。要彻底停止传参，请运行 `node cli.js codex uninstall` 后重启 Codex。卸载会保留历史记录和待发送队列，重新启用后可继续重试。

### 保存边界与排障

- 只处理 `agent-turn-complete` 的最后一条助手回答。输入用于拒存、敏感内容筛选和去掉重复原句。不会读取会话文件，也不会回填旧对话。只抽取已完成的改动、决策和相邻的验证结果，最多三句、380 个 UTF-16 代码单元。简单确认、重启、计划、代码块、疑似凭据或注入文本通常会跳过。记录代表助手给出的交接说明，重要事实仍需核实。
- 写入当前 bank 的经验频道，未配置经验频道时走主频道。公开标签是 `#codex`、`#auto-capture`、`#exp`。摘要与来源设备在 KOOK 加密，在本地索引明文可读。本机安装、工作区、未推送状态等优先标记为设备相关。共享结论也保留来源。保存链路不调用 LLM、Embedding 或自动整合，不修改手动写入及其他后台任务的配置。
- 启用后，同一安装和数据目录的 stdio MCP 每次初始化后后台预检一次。其他使用相同入口和用户配置的 MCP 客户端也会触发。复用现有增量策略，必要时全量核对。只合并新增记录，校验变更指纹并备份。发现删除、更正、解密异常或重复本地 ID 时保留原索引，先用 `node cli.js rebuild --dry-run` 完整核对。首次查询可能早于同步完成。集中客户端使用服务端索引。
- `no-outcome`、`opt-out`、`sensitive` 分别表示没有匹配成果、用户拒存、隐私过滤。`duplicate` 代表同一范围的规范化摘要已存在，仅做精确去重。`queued` 或 `retry` 时检查连接和配置，再运行 `node cli.js codex sync`。直连重试前先拉取增量，避免回执丢失导致重复发送。多台直连设备的并发写入没有全局唯一保证。
- 只把筛选后的摘要放进加密的 `codex-outbox/`，每轮最多处理 10 条，满 100 条停止接收新摘要。后续符合条件的回答、MCP 初始化和手动同步均可重试。集中客户端另有本地 `codex-queue.key`。不要删除、分享或跨机搬运队列及密钥。目标、设备或 bank 变化时不能代发。状态文件 `codex-events.json` 仅存时间、结果和数量。
- `node cli.js codex preview` 从标准输入接收一份通知 JSON 并在终端打印筛选结果，不写库。只用模拟内容演练。运行 `node plugin/test/codex-auto.mjs` 验证模拟 KOOK 下的故障恢复。可选 `node test/codex-exec.mjs` 使用已安装的 Codex CLI、隔离配置和本机模拟模型及频道，验证真实完成事件。

## 跨设备工作

**先验证目标电脑上的工作区。** 在当前目录运行 `git rev-parse --show-toplevel`、`git status -sb` 和 `git log -1 --oneline`。如果该目录没有检出项目，先核对另一台电脑上的仓库、分支、提交、未推送的改动和本机启动路径。单台设备找不到目录不足以证明用户删除了文件。

新记忆的设备标识和可选别名保存在 KOOK 结构化密文内。显示时才加来源，原始正文和公开标签不变。本地索引和共享服务能读取这些字段。可在每台机器的本地 `config.json` 设置 `"deviceName": "工作站"`，或在启动 MCP 前设置 `KOOK_DEVICE_NAME`。只用短别名，允许 1 至 24 个字母、数字、点、短横线和下划线，不要放真实姓名或密钥。

首次写入时为当前系统用户随机生成标识。默认文件为 `~/.local/state/kook-memory-bridge/device.id`，指定绝对路径 `XDG_STATE_HOME` 时使用该目录下的 `kook-memory-bridge/device.id`。不同电脑请独立生成，勿随索引复制。容器、漫游主目录、共用系统账号和临时环境需要按实际设备隔离并持久化这个目录。别名相同也不会合并不同标识。丢失标识后可手动回查旧资料。

| 操作 | MCP | CLI |
| --- | --- | --- |
| 只供当前设备的上下文使用 | `kook_retain` 带 `deviceScope:"device"` | `node cli.js retain "本机工作区的位置" --device-scope device` |
| 团队通用的决策和偏好 | `kook_retain` 带 `deviceScope:"shared"` | `node cli.js retain "变更需要代码审查" --device-scope shared` |
| 核对另一台电脑的线索 | `kook_recall` 带 `deviceView:"all"`、`view:"history"` | `node cli.js recall "工作目录" --all-devices --view history` |
| 查看当前进程和设备 | `kook_status` 带 `localOnly:true` | `node cli.js status --local` |

`deviceScope` 默认 `auto`，依据本机措辞、工作区、绝对路径等线索分类。重要记录可显式指定范围。模型抽取出的多条事实会分别判断。旧记录不回填设备名，查项目背景时会标出来源未知的本地线索，查工作目录、继续开发等本机状态时会过滤这类旧记录。规则可能错分，手动核对可用控制台「跨设备查原文」。跨设备回看不能与 `relevantOnly` 或注入模拟一起使用。

集中客户端随请求转发本机标识。直接在网页写入时使用服务所在设备。设备范围用于检索，不能代替库授权或加密。获授权者仍能在原文、备份或明文索引中看到本库设备记录。共享观察整合和心智模型刷新排除设备相关资料，避免把一台电脑的安装与文件状态总结为通用事实。

## 核对频道和历史来源

管理员在「数据同步」选择「预检频道」，或运行 `node cli.js rebuild --dry-run`。完整扫描的 `diagnostics.channels` 按实际读取的频道给出总数、类型、解密失败和普通消息。多个用途共用一个频道时只计算一次。近期合并只看增量，只有退回全量扫描时才提供完整统计。

- `offRoute` 表示实际位置和当前新消息的路由不同。旧记录仍可能可读。预检不移动消息。
- `models.split` 统计主记录和正文跨频道的模型。按库、模型和文档合并后再检查分块号、重复主记录和声明的块数。异常模型暂停自动注入和刷新，原文仍可核对。只有正文分块、没有主记录时计入 `orphanChunks`。离线索引没有来源频道，因此离线 `split` 为空。
- `legacy` 按库和 Hindsight 来源页统计历史观察。缺失页标识时退回文档分组并标记异常。缺号仅表示序列不连续。没有总块数时无法推断尾部缺失。页面和分块都不直接计作心智模型。
- `evidence` 汇总待核实和来源已变动的观察数。无法解析的记录不参与类型、模型和证据统计。若出现解密失败，先排查密钥和频道选择。

### 按页复核 Hindsight 迁移

在持有本地索引的写入机运行。默认报告只显示页摘要、块数、缺号样本（上限 32）、待核实数量和模型引用数。完整模板包含原页标识、消息 ID 和修订号，请放在私人目录，避免进入仓库。模板只含待核实且可唯一定位的观察，不复制正文或自动推断来源。

```bash
node cli.js mental audit default
node cli.js mental audit default --template "$HOME/hindsight-review.private.json"
```

对照原导出、迁移清单和同库原始记忆。只给已人工核实的分块填写 `"reviewed": true` 和 `"sources": [{"id": "FACT_ID", "revision": "FACT_REVISION"}]`。可从召回结果取得原始事实的 ID 与修订。每条观察关联 1 至 4 条有效共享事实。其余行保留默认值。来源页、标题、相似词或同名项目都不能替代事实 ID。没有可核验证据时保持待核实。

```bash
node cli.js mental audit default --manifest "$HOME/hindsight-review.private.json"
node cli.js mental audit default --manifest "$HOME/hindsight-review.private.json" --expected-plan PLAN_ID
```

首次运行只校验本地清单。确认时把 `PLAN_ID` 换成上一步返回的 `planId`。服务会完整核对频道，再逐条沿用 `kook_edit` 的版本检查和远端来源检查。中断后可能已有部分关联成功，先全量核对再导出新模板。可以在控制台中撤销单条人工关联。不要批量把未核实的观察改成已核实。

## 共享主题维护

管理员打开「心智模型 → 维护主题」查看预览，或执行以下命令。预览在本地完成，集中模式在写入服务上计算。第二条命令中的 `PLAN_ID` 取自该次预览。

```bash
node cli.js mental maintain default
node cli.js mental maintain default --expected-plan PLAN_ID
```

MCP 或 HTTP 工具 `kook_mental_model` 支持 `{"action":"maintain","bank":"default","dryRun":true}`。只有 `dryRun:false` 和匹配的 `expectedPlan` 才提交。正式写入需要具有对应频道读写权限的 KOOK 配置及原密钥。若本地与云端有差异，先核对差异并同步。其他设备直连修改仍可能与远端写入并发，推荐只启用一个写入服务。

每个公开主题至少需要三份文档和三段不同的有效共享事实。自动摘录最多选五份不同文档，每段附记录日期及顺序编号，长句可能截短。可从详情查看对应原文。系统排除设备状态、未核实观察、私有标签和命中风险规则的内容。自动摘录只使用原始事实，不调用 LLM 或 Embedding。手动模型保持独立，仍可用 LLM 生成综合摘要。

每轮最多创建或更新三个主题，优先维护已有摘录。选中证据、修订或正文变化时原位更新该主题，不改动其他模型。证据不足时保留旧记录并停用自动注入。提交前校验单条传输预算。每个主题独立写入，失败后先核对已完成的部分。删除自动模型后若仍满足条件，后续维护可能重建它。

明确请求带主题名的概况（如「请概括 #atlas 项目概况」）时可在本地直接命中当前有效的摘录。普通细节查询不会自动注入这些多条事实拼成的摘要。显式反思和模型详情仍可使用模型。摘录顺序依据记录或编辑时间，记录日期不证明事件发生时间或当前安装版本。

### 定时运行

只在指定的 HTTP 写入端将下列字段合并进私有 `config.json` 并重启服务。默认没有自动维护的库。

```json
{
  "autoTopicBanks": ["default"],
  "topicIntervalMs": 1800000
}
```

首次检查在一个间隔后执行。默认每 30 分钟检查一次，支持 1 分钟至 24 小时。没有新增或变动时不访问 KOOK。发现变化时先核对云端，有差异即中止。查看 `diag.jsonl` 中的 `topic_auto` 或 `topic_auto_failed`。设为 `"autoTopicBanks": []` 后重启服务即可关闭。CLI、stdio MCP 和原有 LLM 定时器不会自行启动第二个主题维护循环。

## 心智模型覆盖检查

在控制台「心智模型」选择「检查覆盖范围」，或运行 `node cli.js mental plan default`。MCP 对应 `kook_mental_model({"action":"plan","bank":"default"})`。预览读取指定库本地索引。集中模式读取服务端索引，缺失时返回错误。它不会向 KOOK 写入、调用外部模型或自动补建索引。

1. 先检查可用模型数和引用问题。`unverified` 代表观察缺少可核验的来源，`stale` 表示来源变动，`missing` 表示索引中找不到，`restricted` 表示不能用于共享摘要。一个记录的当前状态不能证明文件被删除。`scopeFacts` 统计范围内可选的原始事实，`references` 只统计保存的引用，不能用二者相除估计知识覆盖率。
2. 每个候选至少由三个不同文档标识和三种不同正文支持，优先考虑文档数。跳过通用标签、已覆盖的标签及与已选范围有 80% 或以上文档重叠的候选，最多列五个。只按已有公开标签生成。无文档标识时以内容摘要或记录 ID 近似去重。同名来源、重复文档和标签质量都可能影响结果。
3. 选中候选后可编辑问题和标签范围，保存时才创建模型。范围为同库公开标签精确匹配，多个标签满足其一即可。先保留少量能反复回答稳定问题的主题。短期路径与运行状态由当前设备检查。
4. 生成摘要需要单独刷新，并配置可用的 LLM 服务、模型和凭据。刷新可能向服务发送所选证据。每次检索最多选 20 条，模型保留最多 5 个证据 ID。新建空模型、失效来源或相关新事实会提示更新。先在「数据同步」核对旧观察，再刷新受影响的模型。

Codex 的 stdio MCP 入口没有启动定时任务。DSH 启用 `autoStartRuntime` 或运行独立调度器时，没有单独 cron 的过期模型也可能进入默认刷新流程。`autoConsolidate` 负责观察整合，不负责自动创建主题。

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
python3 scripts/archive.py --output dist --extract .verify --tag v0.7.0-dev.6
(cd dist && sha256sum -c *.sha256)
(cd .verify/kook-memory-bridge && npm test && npm run test:studio)
```

浏览器回归需要相应 Playwright、Chromium 与系统依赖。归档使用 Python 3 和 Git，从当前 `HEAD` 读取已提交文件，检查双包版本、输入的标签名、ZIP 注释里的提交、路径和校验值。`--tag` 只核对名称，不创建标签。输出路径需未占用。`.github/workflows/test.yml` 在推送和拉取请求运行独立浏览器任务，版本标签额外验证解压副本并上传 Actions 构件。发布到 Releases 仍需独立操作。
