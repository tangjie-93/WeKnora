---
task_id: WEKNORA-KNOWLEDGE-BASE-MANAGEMENT-20261124
stage: TASK-03
author: 开发工程师
date: 2026-11-24
run_mode: auto
---

# `Vue` 前端变更记录

## 知识库详情与页面布局提交同步（`2026-12-01`）

- 增加受保护知识库详情路由、独立详情请求与会话归属保护，支持卡片标题进入详情及保留有效筛选返回列表，展示真实元数据和错误重试状态。
- 新增账户下拉菜单，调整知识库筛选与标题、模型刷新、账户及健康页间距，修正模型加载状态；补充对应单元测试和浏览器验证脚本。
- 当前为实现提交与本地检查阶段，实际结果见提交说明；浏览器脚本新增不代表已执行，不借用历史独立验收结论。

## 模型页面冗余提示清理（`2026-11-27`）

- 模型管理页保留副标题、创建／刷新、列表状态与未知写保护，删除顶部全局技术提示、容量说明及工具栏当前空间名称／`ID`。
- 刷新按钮改为工具栏右对齐；仅移除对应页面节点和无用样式，不改后端、接口、弹窗或会话保护。
- 新增页面静态回归断言，验证三组冗余信息不再渲染且创建／刷新操作仍存在。

## 模型页面当前独立验证（`2026-11-26`）

已读[正式测试报告](../../artifacts/weknora-model-configuration/04-e2e/test-report.md)、[新增用例](../../artifacts/weknora-model-configuration/04-e2e/added-cases.md)及复审第 `10–14` 节：代码审查 `PASSED/P0=P1=P2=0`；独立测试执行 `passed`，质量门禁 `PASSED`（独立 `leader`：`12` 硬／`3` 软全过，`49` 项证据摘要核实）。前端新增 `81`／全量 `169`、后端新增 `139`／全量 `545`，浏览器 `12=10+1+1` 场景组。新增属于全量，计数不混加；静态／类型／私有空 `envDir` 构建／差异通过。原直接三文件命令经正式映射支持 `61 passed`，非临时resolver；另一旧组合 `83` 不冒充当前全量或该命令。

首次 `blocked`、设计修订、`CR-001/CR-002` 与修复/失败历史保留，下方 `not-run/待落盘` 是当时快照，`TASK03-DOC-01` 以已落盘实体与审计为准。仍仅无凭据 `remote/generic` 三用途保存列表，未检测；全库 `1000` 含他空间／内置／删除、空间 `100`。无模型网络／密钥／检测／知识库绑定，保护 peer 门禁；生产、真实模型、跨浏览器矩阵及负载不在本轮通过声明内。本文只同步、不重跑。

## 历史：模型切片开发自检同步（`2026-11-26`，非独立验收）

以下仅转述协调者本轮实际开发自检通知，本文作者未重跑或独立核验。`vue-tsc`、私有空 `envDir` 构建、`Ruff` 通过；后端既有选定 `278` 项通过。前端既有直接命令因固定模块转译清单缺少新增导入而失败，未改测试；临时 `resolver` 支持后原 `61` 项通过，原命令失败保留，不称原命令已通过。模型私有 `v7` 库的接口、角色／撤销、历史损坏 `500` 与合法超子集 `503`、全库 `1000`／空间 `100` 边界、重启、`socket/DNS` 拦截下零调用、单连接回滚及 `OpenAPI` 旧 `8` 操作深比较自检通过；另有 `25` 项状态／`DTO` 动态检查和 `6` 组归属模拟通过。真实浏览器创建／重载、未知 `202` 先核对、保存 `201` 后刷新 `503` 分离及桌面／移动截图开发自检通过。以上不相加为独立测试数，不证明模型连通或能力就绪，无模型外呼；本轮 `CODE-REVIEW/TASK-04` 仍为 `not-run`。下方待汇总／未运行描述保留为此前快照，旧失败历史不覆盖；静态、接口、模拟与浏览器证据分列，独立结论不得提前填。

## 模型页面模块（`2026-11-25`，冻结合同／待汇总核对）

- `2026-11-26` 修订续接：首次开发因 `requestJson` 无法确认实际 `201` 且不在白名单而阻塞，历史保留。第 `2` 版由 `PT-02` 对 `client.ts` 增加可选 `expectedStatus`，透传首次／原有 `GET` 刷新重试，旧调用保持；模型创建仅真实 `201`、列表仅真实 `200`，其他 `2xx` 即使正文相同仍为 `contract`，不解除未知写保护或重发创建。最终代码／自检待汇总，不宣称独立／构建／浏览器通过。

- 正式 `/models`（`/#/models`）与桌面／移动入口按方案最小追加，保留 `Element Plus/AppContent`、账户／知识库／工作台及知识库操作图。等待真实身份后区分加载、失败、真实空／非空；三用途 `KnowledgeQA/Embedding/Rerank` 只保存 `remote/generic` 元数据。真实当前 `owner/admin` 创建，`owner/admin/contributor/viewer` 读取，低权限 `base_url=""` 且不提取地址，显示仅管理员可见。
- `GET /api/v1/models` 列表、`POST /api/v1/models/save` 保存模型，返回 `200/success/data[]`／`201/success/data`，均 `no-store`；正文 `16 KiB`，服务端白名单拒绝秘密／扩展及地址用户信息／查询／片段等渠道。
- 原 `models` 表单连接事务、固定参数化 `SQL` 安全投影不读完整 `parameters`／秘密；损坏 `500/1007`、合法历史超子集整批 `503/1008`，不假空或藏条。全库最多 `1000` 行含其他空间／内置／逻辑删除，当前空间未删除非内置最多 `100`；主键有界探测、最多两批 `500` 标识，无分页／查询串／截断。列表超界 `503/1008`，到达容量新增 `400/1000`，全库已超限创建先 `503`。
- 全部“未检测”，`active` 非连通／能力／维度证明，无凭据、无 `DNS/HTTP`／下载／后台任务／模型费用、无知识库绑定／默认模型／编辑删除。不改迁移 `000000–000007`／清单字节，不增依赖或自动升级旧库，不读 `.env`／用户库／真实秘密。
- 本文按冻结合同起草，代码由并行开发交付，最终代码／开发自检待协调者汇总；本文未执行构建／服务／测试／浏览器，本轮独立 `CODE-REVIEW/TASK-04` 为 `not-run`，桌面／移动／键盘／截图待验证。旧 `406/83/16` 与历史失败／审核原样保留，不能证明本轮通过。见[前端说明](../../python/frontend/README.md)与[学习指南](../../artifacts/weknora-model-configuration/03-code/learning-guide.md)，必要验证及讲解后暂停；下方“当前／本轮”仅属各历史任务。

## 当前独立验证结论（`2026-11-25`）

- 独立复审 `PASSED/P0=0/P1=0/P2=0`，首轮 `FAILED/P1=3` 和 `CR-001–003` 修复历史保留，见[复审第九节](../../artifacts/weknora-knowledge-base-management/03-code/code-review-report.md#9-第一次定向复审与当前结论2026-11-25)。
- 独立 `TASK-04` 测试执行 `passed/completed`：前端新增 `42`／全量 `83=41+42`，后端新增 `186`／全量 `406=220+186`；真实浏览器业务 `11` 加旧导航 `5` 共 `16` 场景组，不与测试数相加。创建／持久化／重启、恢复、双用户、迟到隔离、桌面／移动／键盘及焦点已验证；`Ruff`、类型、私有空 `envDir` 安全等价构建和 `9` 份迁移资产逐字节核验通过，无关键测试阻塞。[测试报告](../../artifacts/weknora-knowledge-base-management/04-e2e/test-report.md)与[用例清单](../../artifacts/weknora-knowledge-base-management/04-e2e/added-cases.md)已提供，旧未落盘交接语仅历史，本文未重跑。
- **主线程最新通知：`TASK-04 leader` 独立质量门禁 `PASSED`（`9` 项硬门禁、`3` 项软门禁），旧待审核仅历史；不据此宣称知识沉淀或整个工作流完成。** 下方待核对、待独立验证、独立 `not-run` 是开发快照；旧认证 `220/41` 非当前全量，开发 `357/537` 只属开发断言。范围仍仅空库创建／列表、`100` 容量、空模型、不可用引擎，无模型、上传／问答、共享、编辑或删除。独立服务已停止、私有库／配置已清理，演示地址须另行确认，不运行默认读 `.env*` 的前端配置。

## 历史开发快照：`2026-11-24` 真实空知识库产品页面

- 页面模块 `/#/knowledge-bases` 为受保护业务入口，沿用 `Element Plus/ProductLayout`，仅名称／描述创建弹窗与真实列表，清晰区分加载／空／失败／成功；保留账户、公共辅助健康／进度、兼容深链及根／登录后到账户的行为。窄屏菜单、键盘、焦点与长内容换行待独立验证，不以构建声明体验通过。
- 数据合同 `GET /api/v1/knowledge-bases` 列表、`POST /api/v1/knowledge-bases/create` 创建，分别为 `200/success/data[]`／`201/success/data`、空数组 `[]`、响应 `no-store`。查询键包含 `epoch/userID/tenantID/creator`，只有真实 `me` 有效才启用。
- 表单名称按规定去首尾空白后非空、最多 `255` 字符；描述原样最多 `4000`。服务端白名单仅 `name/description/type/embedding_model_id/summary_model_id`，只接受文档／空模型；未知／重复字段、非法正文及超 `1 MiB` 正文 `400/1000`。列表只允许单个 `creator`，分页／共享／未知／重复参数拒绝。空间容量 `100`，创建到上限 `400/1000`、列表 `LIMIT 101` 超界 `503/1008`，不截断或伪装空态。`viewer` 只可列表，创建需 `owner/admin/contributor`。
- 创建不自动重试；网络断开、超时、取消提示先核对列表，关闭弹窗不承诺回滚。成功后取消旧列表并重查，重查失败不谎报创建失败；身份恢复失败可重试账户或真实退出，不将认证故障显示为空库。
- 空模型真实落库，引擎 `unavailable/unavailable`，能力开关不表示上传／问答就绪；存储仅校验非秘密默认／实例／别名，具体默认失效不跳过，固定 `local/minio/cos/tos/s3/oss/ks3/obs` 回退，无可用租户默认提供方时 `STORAGE_ALLOW_LIST=s3,local` 仍选 `local`。提交后同连接尽力写 `kb.created`，审计失败不逆转业务；无模型／桶／目录／集合／任务创建，无迁移／清单字节变更，不查询缺失画像列。
- 损坏已存配置或租户默认存储配置的 `JSON`／结构／字段类型为 `500/1007`，合法但超子集为 `503/1008`。两接口合法 `Bearer` 形式中令牌部分 `UTF-8` 超 `4096` 字节保持 `400/1010 Authentication token is too long`、不回显；错误不套用用户名重复、密码或认证初始化文案。
- 当前启动器默认 `18080/15400`，支持 `BACKEND_PORT/FRONTEND_PORT/BACKEND_PROXY_TARGET`，已带 `--no-proxy-headers` 且能初始化缺失默认库，但仍 `SIGTERM` 端口监听者。下方旧固定端口／缺安全参数结论仅历史；本轮不运行启动器，验证分端用自有临时库与空闲端口，不读 `.env`／用户库／秘密、不调用真实或付费模型，只停自有进程。
- 本文按冻结设计和读取时源码同步，新增业务由并行任务交付、组合实现待协调者核对；开发运行自检、独立审查、`TASK-04` 接口／浏览器均 `not-run/待验证`，旧通过计数不借用。仅空库创建／列表，不是完整 `CRUD/S5`；模型平台、详情／编辑／删除／共享／置顶写入、上传／解析／检索／问答均未交付。学习指南完整正文交协调者待写，本工作者未落盘；见[前端说明](../../python/frontend/README.md)与[唯一进度](../从0到1重构WeKnora/13-进度与验收记录.md)，必要审核、验证与讲解后暂停等用户明确继续。

**前端启动安全补充：** 项目 `vite.config.ts` 的 `loadEnv()` 会读取工程 `.env*`，传端口变量不能禁读；本轮不得用默认 `pnpm dev` 作为禁读环境的验证入口。体验只采用协调者明确提供的自有演示地址，未提供则 `blocked/待提供`，不猜测在线；独立重现需由验证阶段提供私有空目录 `envDir`、不调用项目 `loadEnv` 的临时配置。下方默认命令仅历史，本文不创建或修改配置。

## 历史：认证正式结论（`2026-11-22`）

独立复审 `PASSED/P0=0/P1=0/P2=0`；独立 `TASK-04 PASSED/completed`：前端新增 `14`／全套 `41 passed`，真实浏览器 `29` 场景组；后端新增 `92`／全套 `220 passed`，必需失败／阻塞 `0`，静态／类型／构建通过，无生产缺陷。真实账户／空间主产品、辅助工作台、恢复／退出、`CR-001–005`、响应式／键盘及竞态／重启均独立回归。

见[复审](../../artifacts/weknora-product-auth/03-code/code-review-report.md)、[正式测试](../../artifacts/weknora-product-auth/04-e2e/test-report.md)、[新增用例](../../artifacts/weknora-product-auth/04-e2e/added-cases.md)。首轮失败、两处测试自身问题修正及上游警告保留；本文同步不重跑。五接口／`SQLite v7` 认证子集不等于知识库 `CRUD` 或全量迁移；生产／`PostgreSQL`／跨浏览器矩阵等仍范围外 `not-run`。安全后端分端命令保留 `--no-proxy-headers`，禁止统一启动器用于认证；收尾后暂停，下一需求需明确继续。

## 历史：首轮审核纠正与修复（下方未执行状态仅属当时）

首轮独立 `CODE-REVIEW FAILED`（`P0=0/P1=3/P2=2`）；下方修复前开发自检 `PASS` 历史保留，独立复审未执行，`TASK-04 not-run`。`CR-001` 修复代理剥除不可信转发头，后端安全分端命令须带 `--no-proxy-headers`；真实代理对端共享桶，不信 `X-Forwarded-For`，旧统一 `npm run dev` 不支持认证运行、不要执行。`CR-003` 修复令牌已安装后的首次 `me` 失败恢复，复用原会话重试或真实退出；`401` 清理、`403` 隐藏身份且可退出，不反复提交密码积累会话。`CR-002` 的非法原始请求封装由后端同步，实际源码／最终行号已核对，协调者恢复浏览器 `7` 项、真实换头限流／代理剥头、原始字节 `14` 项／受控递归 `3` 项与最终回归开发自检通过，来源与自然深度未复现限制见[学习指南](../../artifacts/weknora-product-auth/03-code/learning-guide.md)。

本文件记录 `refactor/python/frontend/` 的实际开发进度。后端状态请查看[后端变更记录](./backend-changelog.md)，双端总览请查看[开发变更总览](./changelog.md)。

## 1. 修复前实现与自检快照（当前审核状态以上方纠正为准）

- 当前版本 `Unreleased`，`2026-11-22` 身份产品增量已核对实际源码并同步开发自检；真实注册、登录、账户／个人空间为主，工作台仅一个辅助模块。
- 页面为 `/#/register`、`/#/login`、受保护 `/#/account` 与公开 `/#/workbench/health`、`/#/workbench/progress`；根入口按身份跳转，旧 `/#/health`、`/#/progress` 兼容跳转，未知地址可恢复。
- 五个真实接口为 `POST /api/v1/auth/register`、`POST /api/v1/auth/login`、`POST /api/v1/auth/refresh`、`GET /api/v1/auth/me`、`POST /api/v1/auth/logout`。注册后回登录；刷新 `refreshToken` 与 `access_token/refresh_token` 精确适配，账户只读 `me.data`；`Pinia` 存会话、`vue-query` 存身份，退出服务端撤销失败保留待重试而不报成功。
- 后端使用原版 `SQLite 000000–000007` 完整前缀的 `v7` 认证结构子集；不是全量迁移或整个 `S2/S3` 验收，不交付知识库／上传／问答／模型配置，不提供虚假数据或空壳操作。`Vite` 增加同源 `/api/v1` 代理，健康仍手动检测与切离取消。
- 初始化、持久秘密、自有空闲端口分端启动、浏览器步骤与统一启动器停止 `8080/5400` 监听者的警告见[前端说明](../../python/frontend/README.md)。实际函数／行号已只读核对，开发者本轮 `pnpm build` 与既有 `Node 27` 项通过，协调者真实浏览器账户旅程／移动／键盘、并发刷新与退出故障恢复通过；受控客户端 `6` 项／存储 `7` 项另列，本文未重跑，独立 `CODE-REVIEW/TASK-04` 仍为 `not-run`；历史导航／健康证据不代替本轮。见[学习指南](../../artifacts/weknora-product-auth/03-code/learning-guide.md)。

### 历史 `2026-11-21`：导航与静态进度切片

- 根入口跳转 `/#/health`，未知 hash 显示未找到、保留错误 URL 并可返回服务检测；浏览器 hash 导航与 HTTP `GET /health` 不同。
- 保留健康组件、hook 和 API 当前目录；手动检测、在途离开取消、重入待检测及迟到响应隔离由本轮独立测试验证，不以历史健康测试代替。
- `/#/progress` 仅展示版本化静态事实与报告定位，不读本机状态文件、不请求 API，不是实时服务／工作流状态、完成率或运行 `trace`。
- 本轮无后端行为变化；数据库、上传、解析、检索、问答未开始，整个 `S1` 未全量验收。每轮一个需求，完成必要审核、测试、知识与讲解后暂停等待用户明确继续。
- 本轮实际验证：独立 CODE-REVIEW `PASSED`、`P0/P1=0`，唯一 `P2` 报告定位文字已修；TASK-04 本增量重跑 Node `27` 项与浏览器 `25` 组（导航 `13`＋健康 `11`＋真实服务 `1`），全部通过，必要项 failed/blocked 为 `0`；frozen 安装、类型检查／构建通过，未发现生产缺陷。证据：[审查](../../artifacts/weknora-learning-workbench/03-code/code-review-report.md)、[测试](../../artifacts/weknora-learning-workbench/04-e2e/test-report.md)、[用例](../../artifacts/weknora-learning-workbench/04-e2e/added-cases.md)、[学习指南](../../artifacts/weknora-learning-workbench/03-code/learning-guide.md)。本次文档同步未重跑测试；失败恢复为真实浏览器离线／在线，未停后端；取消／迟到响应的受控注入边界见报告。

## 2. `2026-11-21`：统一开发启动命令

### Added

- 在 `python/` 根目录提供 `npm run dev` 统一启动入口。
- 启动器从 `python/frontend` 执行现有 `pnpm dev --host 127.0.0.1` 命令。
- 启动前自动停止占用 `5400` 的旧监听进程，并在退出时联动清理后端进程。

### 验证

- `node --check python/scripts/dev.mjs` 通过。
- `GET http://127.0.0.1:5400/health` 通过 Vite 代理返回 `200` 和 `{"status":"ok"}`。

## 3. `2026-11-20`：首个健康检查增量

### Added

- 建立 `Vue 3`、`Vite`、`TypeScript`、`pnpm`、`Tailwind CSS`、`vue-query` 和 `Pinia` 的单页面健康工作台。
- 用户点击后通过同源 `/health` 请求检测 `Python` 后端，不自动请求、不自动重试。
- 校验 `HTTP 200`、`JSON` 响应和 `Python` 身份 `header`，并将网络、超时、HTTP 和协议问题归类为固定安全文案。
- 补充本地代理目标、端口配置、失败恢复和浏览器检查说明。

### Changed — `2026-11-21` 目录整理

- 页面入口移至 `src/views/health/index.vue`。
- 页面私有组件移至 `src/views/health/components/HealthPanel.vue`。
- 页面私有 hook 移至 `src/views/health/hooks/useHealthCheck.ts`。
- 保留 `src/api/health.ts` 作为接口客户端，并同步测试、README 和浏览器动态导入路径。

### 兼容范围

请求仅为相对 `GET /health`。默认前端端口为 `5400`，开发代理目标为本机 `8080`，可用 `FRONTEND_PORT` 和 `BACKEND_PROXY_TARGET` 配置。

本轮不改变原工程，不提供登录、上传、解析、检索、问答、`SSE`、持久化或全量 `/api/v1` 兼容。

### 验证与证据

- 独立代码审查：通过，`P0/P1/P2` 均为 `0`。
- 前端 `Node` 测试：`27` 项通过。
- 浏览器检查：`11` 组通过，覆盖初始零请求、键盘操作、成功、失败、恢复、超时、重复点击和移动端无横向溢出。
- 构建：`pnpm build` 通过，包含 `vue-tsc --noEmit` 和 `Vite` 构建。
- 证据：[代码审查报告](../../artifacts/weknora-python-vue3-rebuild/03-code/code-review-report.md)、[正式测试报告](../../artifacts/weknora-python-vue3-rebuild/04-e2e/test-report.md)、[新增用例](../../artifacts/weknora-python-vue3-rebuild/04-e2e/added-cases.md)。
- 测试执行日期为 `2026-11-20`（`UTC`）；本文件于 `2026-11-21` 同步，未因本次整理重新执行前端测试。

### 已知告警与边界

- `pnpm` 安装阶段的 `ignored scripts`（`esbuild`、`vue-demi`）和 `url.parse` 弃用提示未导致构建失败。
- `favicon 404`、故障注入和停后端后的代理 `500` 属已记录的诊断事件，不代表应用业务错误。
- 本轮未提交、未推送、未发布。
