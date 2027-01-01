# 交接说明 / Handoff

## 2027-01-01 关键词与标签版

基于 `be40329` 继续开发，详见[升级交接、补丁选择与回退](keyword-memory.md)。已添加按需查询规划、私有层级标签、词组与别名匹配、时间筛选和本地旧记录补全。自动注入仍为最多 3 条，普通召回默认 8 条。部署前核对 `queryPlanner`、`llmRerank` 和外部模型的数据范围。本轮只跑隔离测试，未更新线上服务。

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
