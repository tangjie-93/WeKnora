---
task_id: WEKNORA-KNOWLEDGE-BASE-MANAGEMENT-20261124
stage: TASK-03
author: 开发工程师
date: 2026-11-24
run_mode: auto
---

# `Python` 后端变更记录

## `Unreleased` — 知识库只读详情（`2026-11-29`，冻结合同／待合并核对）

```yaml
task_id: WEKNORA-KNOWLEDGE-BASE-DETAIL-20261129
stage: TASK-03
author: 开发工程师
date: 2026-11-29
run_mode: auto
```

- 按正式[技术方案](../../artifacts/weknora-knowledge-base-detail/02-design/tech-design.md)与[执行计划](../../artifacts/weknora-knowledge-base-detail/02-design/execution-plan.md)记录新增 `GET /api/v1/knowledge-bases/{id}`：仅 `200/success/data` 单对象及 `no-store`，完整 `UUID`、拒绝全部查询、无正文读取；旧创建／列表不变。单连接只读事务完成身份／撤销／成员校验和可信租户限定读取，四角色含非创建者可读。
- 跨空间、缺失、删除、临时统一 `404/1003 knowledge base not found`，无全局存在性探测。原版存在但不授权可为 `403` 且有组织／智能体共享，本轮隐藏存在性是安全子集差异，不声称共享／接口密钥完整兼容。
- 已授权单资源复用真实列表式元数据富化，含统计／分享数／当前用户置顶／创建者名，是相对原版详情的明确局部扩展；聚合失败不冒充零，详情不执行列表 `100` 条容量探测。安全投影保留秘密零值、空模型、真实时间与可空字段；损坏 `500/1007`、合法超子集 `503/1008` 分开，不读画像列／模型秘密、不改写旧记录。
- 修订合同要求现有知识库中间件在路由／鉴权／查询／正文前，对精确 `/create` 全部非 `POST` 方法直接 `405/detail`、精确 `Allow: POST`、`no-store`，不调用下游／`receive`，不靠静态注册顺序。普通详情错方法为 `Allow: GET`，坏标识的 `GET` 仍参数错误，尾斜杠／嵌套仍框架 `404`；旧创建 `1 MiB`、认证 `8 KiB`、模型 `16 KiB` 不变。
- 无迁移／清单／依赖变更、数据库写入／审计、模型绑定、上传、编辑删除、问答或外呼，不改变旧模型凭据门禁。本文独立按冻结合同编写，未核对其他并行任务的完整实现；协调者合并后对照实际代码。测试／构建／服务／浏览器均 `not-run`，无本轮通过数；旧审核／失败／计数全文保留，不能代替本轮验证。
- 操作与安全条件见[说明](./README.md)；仅使用明确提供的自有演示地址，未提供则 `blocked/待提供`，无猜测地址或危险启动命令，不读 `.env*`、用户库或秘密。学习指南正文返回协调者待主线程机械落盘，本工作者未写其他报告；必要门禁和讲解后暂停。下方“当前／本轮”仅属各历史任务。

## `Unreleased` — 模型切片独立验证同步（`2026-11-26`）

- 已读本任务[正式测试报告](../../artifacts/weknora-model-configuration/04-e2e/test-report.md)、[新增用例](../../artifacts/weknora-model-configuration/04-e2e/added-cases.md)及代码复审第 `10–14` 节：`CODE-REVIEW PASSED/P0=P1=P2=0`；独立测试执行 `passed`，质量门禁 `PASSED`（独立 `leader`：`12` 硬／`3` 软全过，`49` 项证据摘要核实）。后端新增 `139`／全量 `545`，前端新增 `81`／全量 `169`，浏览器 `12=10+1+1` 场景组，新增包含在全量，不相加；`Ruff/type/私有envDir build/diff` 通过。原前端直接命令经正式导入映射支持 `61 passed`，另一旧组合 `83` 不混称。
- 保留首次 `blocked`、设计修订、`CR-001/CR-002` 失败和修复；下文开发／待落盘措辞仅历史，`TASK03-DOC-01` 不再代表缺实体。只保存无凭据 `remote/generic` 三用途、未检测；全库 `1000`（含他空间／内置／删除）及空间 `100`，无模型网络／密钥／检测／知识库绑定，peer 门禁不变。本文只同步，不重跑或宣称生产／跨浏览器／负载通过。

## 历史：模型切片开发自检同步（`2026-11-26`，非独立验收）

以下仅转述协调者本轮实际开发自检通知，本文作者未重跑或独立核验。`vue-tsc`、私有空 `envDir` 构建、`Ruff` 通过；后端既有选定 `278` 项通过。前端既有直接命令因固定模块转译清单缺少新增导入而失败，未改测试；临时 `resolver` 支持后原 `61` 项通过，原命令失败保留，不称原命令已通过。模型私有 `v7` 库的接口、角色／撤销、历史损坏 `500` 与合法超子集 `503`、全库 `1000`／空间 `100` 边界、重启、`socket/DNS` 拦截下零调用、单连接回滚及 `OpenAPI` 旧 `8` 操作深比较自检通过；另有 `25` 项状态／`DTO` 动态检查和 `6` 组归属模拟通过。真实浏览器创建／重载、未知 `202` 先核对、保存 `201` 后刷新 `503` 分离及桌面／移动截图开发自检通过。以上不相加为独立测试数，不证明模型连通或能力就绪，无模型外呼；本轮 `CODE-REVIEW/TASK-04` 仍为 `not-run`。下方待汇总／未运行描述保留为此前快照，旧失败历史不覆盖；静态、接口、模拟与浏览器证据分列，独立结论不得提前填。

## `Unreleased` — `2026-11-25`：模型无凭据保存／列表（待汇总核对）

- `2026-11-26` 修订续接：首次开发因 `requestJson` 无实际状态校验能力且不在白名单而阻塞，失败历史保留。第 `2` 版由 `PT-02` 对 `client.ts` 最小增加可选 `expectedStatus`，模型创建只确认真实 `201`、列表只确认真实 `200`，其他 `2xx` 为 `contract`，未知写先核对、不重发。此为修订合同，不是实现／自检／独立验证通过；最终组合代码仍待协调者核对。

- 路由模块冻结为 `GET /api/v1/models` 列表与 `POST /api/v1/models/save` 保存，成功分别 `200/success/data[]`、`201/success/data`，均 `no-store`；对应正式 `/models`（`/#/models`）。
- 单操作单连接校验真实身份／撤销／成员／租户，原 `models` 表事务写入并同连接安全读回，失败回滚；固定参数化 `SQL` 不读完整 `parameters`／秘密值，不用 `SELECT *`。损坏 `500/1007`，合法历史超子集整批 `503/1008`，不删条／假空／改写。主键有界探测后至多两批 `500` 个标识；全库最多 `1000` 行（含其他空间、内置、逻辑删除），当前空间未删除非内置最多 `100` 条；无分页／查询串／截断，列表超界 `503/1008`，到达容量新增 `400/1000`，全库已超限创建先 `503`。
- 正文 `16 KiB` 严格白名单，拒绝秘密／未知键和地址用户信息／查询／片段等渠道，不回显。保存无凭据、无 `DNS/HTTP`／下载／后台任务，始终“未检测”，`active` 非连接证明；无知识库绑定／默认模型／编辑删除／调用费用。原迁移 `000000–000007` 及清单不改，无新增依赖／旧库升级，不读 `.env`、用户库或真实秘密。
- 这是冻结合同文档，代码由并行开发交付，最终代码／开发自检待协调者汇总；本文未执行服务或测试，本轮独立审查／接口／浏览器为 `not-run`，旧 `406/83/16` 和下方审核仅为历史，不证明模型通过。未知写先核对列表，已保存但重查失败不重复创建。见[当前说明](./README.md)与[学习指南](../../artifacts/weknora-model-configuration/03-code/learning-guide.md)；必要验证与讲解后暂停。下方“本轮／当前”仅属各旧任务，失败与审核历史原样保留。

## `Unreleased` — `2026-11-25`：同步本轮独立验证

- 独立复审 `PASSED/P0=0/P1=0/P2=0`；首轮 `FAILED/P1=3` 及 `CR-001–003` 修复历史保留，见[复审第九节](../../artifacts/weknora-knowledge-base-management/03-code/code-review-report.md#9-第一次定向复审与当前结论2026-11-25)。
- 独立 `TASK-04` 测试执行 `passed/completed`：后端新增 `186`／全量 `406=220+186`，前端新增 `42`／全量 `83=41+42`；浏览器业务 `11` 加旧导航 `5` 共 `16` 组，不与测试数相加。`Ruff`、类型、私有空 `envDir` 安全等价构建及 `9` 份迁移资产逐字节核验通过，无关键测试阻塞；[测试报告](../../artifacts/weknora-knowledge-base-management/04-e2e/test-report.md)、[用例清单](../../artifacts/weknora-knowledge-base-management/04-e2e/added-cases.md)已提供，旧未落盘交接语是历史。本文未重跑。
- **主线程最新通知：`TASK-04 leader` 独立质量门禁 `PASSED`（`9` 项硬门禁、`3` 项软门禁），旧待审核仅历史；不据此宣称知识沉淀或整个工作流完成。** 下方开发快照中的待核对／独立 `not-run` 不代表当前状态；旧认证 `220/41` 不是当前全量，开发 `357/537` 仅开发断言。仍仅空库创建／列表、`100` 容量、空模型、不可用引擎，无模型、上传／问答、共享、编辑或删除范围扩张。独立服务已停止、临时库／配置已清理，体验地址须另行确认；不运行默认读 `.env*` 的前端配置。

## 历史开发快照 — `2026-11-24`：空知识库创建／列表兼容子集

- 新增合同：`GET /api/v1/knowledge-bases` 列表、`POST /api/v1/knowledge-bases/create` 创建，分别为 `200/success/data[]`、`201/success/data`、空数组 `[]`；响应 `no-store`。创建需真实 `owner/admin/contributor`，列表允许 `viewer`。
- 创建严格白名单 `name/description/type/embedding_model_id/summary_model_id`；名称去规定首尾空白后非空、最多 `255` 字符，描述最多 `4000`；类型只取文档，模型仅省略／空串。非法／重复／未知字段与参数、非法正文及超过 `1 MiB` 正文明确 `400/1000`；列表只允许单个 `creator`，无分页／共享参数。重复名称允许，不重试创建。
- 空间最多 `100` 条未删除非临时记录，写锁内达到上限 `400/1000`；列表 `LIMIT 101` 超界 `503/1008`，不静默截断。个人置顶与创建者、计数有界批量读取；服务端生成标识、归属与时间，真实空模型／零值配置入库，引擎 `unavailable/unavailable`，能力开关不代表可用。
- 存储只读非秘密元数据，具体默认失效不可跳过，兼容别名需有效且同租户／允许；回退按固定 `local/minio/cos/tos/s3/oss/ks3/obs`，无可用租户默认提供方时 `STORAGE_ALLOW_LIST=s3,local` 仍选 `local`。不创建桶／目录／集合／模型／任务。提交后同连接尽力写真实主体 `kb.created`，审计失败不逆转已提交创建，提交前失败回滚。
- 已存配置或租户默认存储配置的非法 `JSON`／结构／字段类型损坏为 `500/1007 Knowledge base storage failure`；仅合法但超子集配置为 `503/1008 Knowledge base configuration is outside supported scope`。合法 `Bearer` 形式的令牌部分 `UTF-8` 超 `4096` 字节保留 `400/1010 Authentication token is too long`，不回显令牌；不混为普通未认证。
- 不改 `000000–000007` 迁移／清单字节，不读不存在的画像列，不新建迁移／依赖或改用户旧库。保留认证五接口、健康与 `404/405/Allow`。无模型平台、详情／编辑／删除／共享、上传／解析／检索／问答、接口密钥或全量旧库兼容完成声明，不是整个 `S5`。
- 当前启动器默认 `18080/15400`，支持 `BACKEND_PORT/FRONTEND_PORT/BACKEND_PROXY_TARGET`，已带安全代理参数且可初始化默认库，但仍会 `SIGTERM` 目标端口占用者。旧固定 `8080/5400` 或缺安全参数说法仅历史；本轮不执行启动器。用自有临时库、空闲端口分端启动，后端带 `--no-proxy-headers`，不读 `.env`／用户库／秘密，不调用模型。
- 本文只做文档／静态核对，开发运行自检、独立 `CODE-REVIEW`、`TASK-04` 接口／浏览器均 `not-run/待验证`，不借用下方认证计数。创建结果不确定先刷新核对，成功但重查失败不谎报创建失败。详见[当前说明](./README.md)与[唯一进度](../../docs/从0到1重构WeKnora/13-进度与验收记录.md)；学习指南正文返回协调者待写，本工作者未落盘；必要交付与讲解后暂停，不自动进入下一业务。

**前端启动安全补充：** 项目 `vite.config.ts` 的 `loadEnv()` 会读取工程 `.env*`，传端口变量不能禁读；本轮不得用默认 `pnpm dev` 作为禁读环境的验证入口。体验只采用协调者明确提供的自有演示地址，未提供则 `blocked/待提供`，不猜测在线；独立重现需由验证阶段提供私有空目录 `envDir`、不调用项目 `loadEnv` 的临时配置。下方默认命令仅历史，本文不创建或修改配置。

## 历史最终正式验证：`2026-11-22`

- 独立复审 `PASSED/P0=0/P1=0/P2=0`；独立 `TASK-04 PASSED/completed`，新增后端 `92`／全套 `220 passed`，新增前端 `14`／全套 `41 passed`，浏览器 `29` 场景组，必需失败／阻塞均 `0`。`CR-001–005`、真实安全启动链、注册事务、身份／轮换／全会话退出和重启恢复独立通过；静态／类型／构建通过，无生产缺陷。
- [正式测试](../../artifacts/weknora-product-auth/04-e2e/test-report.md)与[新增用例](../../artifacts/weknora-product-auth/04-e2e/added-cases.md)记录两处测试自身问题的修正及既有上游警告；[复审报告](../../artifacts/weknora-product-auth/03-code/code-review-report.md)保留首轮 `FAILED`。本文同步而非重跑；下方“复审未执行／not-run”只属历史。
- 主产品账户／空间、辅助工作台、五接口及原版 `SQLite 0–7/v7` 认证子集边界不变；带 `--no-proxy-headers` 的分端启动为支持入口，旧统一启动器禁止用于认证。全量迁移、知识库 `CRUD`、生产／`PostgreSQL`／跨浏览器矩阵等仍未验收；主线程收尾暂停，下一需求等待明确继续。

## 历史审查、修复与开发快照

## 审核纠正：`2026-11-22`，修复开发自检已同步、独立复审未执行

- 首轮独立 `CODE-REVIEW FAILED`（`P0=0/P1=3/P2=2`）已否定下方修复前开发自检对遗漏边界的覆盖；保留原 `PASS` 历史，独立复审未执行，`TASK-04 not-run`，不预写通过。
- `CR-001`：所有受支持后端命令补 `--no-proxy-headers`，按真实连接对端而非 `X-Forwarded-For` 限流；`Vite` 剥除不可信转发头。旧统一 `npm run dev` 未带安全参数且停止端口监听者，不支持认证运行、不要执行。
- `CR-002`：认证请求非法编码／过深 `JSON` 须统一 `400/1010`，保留健康及非认证框架 `404/405`；需真实字节级证据，不能引用旧合法输入自检代替。
- `CR-003`：登录已有令牌而首个 `me` 失败，应复用原会话恢复或真实退出，不能要求再次提交密码并遗留会话；实际修复入口已在释放后核对；真实换头限流／代理剥头、原始字节 `14` 项、受控递归 `3` 项、协调者浏览器恢复 `7` 项与最终回归均为修复开发自检通过，非自然深度复现或独立通过。证据集中在[学习指南](../../artifacts/weknora-product-auth/03-code/learning-guide.md)。

## 当前增量：`2026-11-22` 真实账户与个人空间（开发自检快照）

- 主产品交付真实账户／个人空间，工作台仅辅助；冻结五路由为 `POST /api/v1/auth/register`、`POST /api/v1/auth/login`、`POST /api/v1/auth/refresh`、`GET /api/v1/auth/me`、`POST /api/v1/auth/logout`。
- 注册成功为 `201/user`，不自动登录；用户、个人空间、`owner` 成员同一事务。登录返回 `token/refresh_token`；刷新请求 `refreshToken`，响应 `access_token/refresh_token`；`me` 为 `success/data`，退出撤销用户全部会话。
- 认证结构采用原版 `SQLite 000000–000007` 八份完整迁移和 `auth-sqlite-prefix-v7` 独立元数据；只覆盖 `v7` 认证基线，不是全量迁移／生产升级或整个 `S2/S3` 验收。知识库、上传、问答、模型配置、空间协作和 `PostgreSQL` 范围外。
- 显式初始化自有新库和持久 `0600` 侧车秘密；拒绝覆盖或接入旧原版库，不读现有 `.env`。原 `/health` 和独立只读连接检查保持各自边界；分端安全启动及统一启动器会停止 `8080/5400` 端口监听者的警告见[后端说明](./README.md)。
- 实际源码／行号已只读核对；开发者报告本轮既有 `pytest 128`、`Ruff` 与认证自检 `108` 项通过，协调者真实网络 `13` 项及浏览器／重启自检通过。本文未重跑，开发自检与受控故障证据分列，独立 `CODE-REVIEW/TASK-04` 仍为 `not-run`，不借用历史通过计数。见[学习指南](../../artifacts/weknora-product-auth/03-code/learning-guide.md)与[认证接口文档](../../artifacts/weknora-product-auth/03-code/api-docs.md)。未提交、推送或发布。

以下保留旧增量历史；其中“当前／本轮”仅指相应日期，不代表本轮认证状态。

## 历史增量：`2026-11-21` 显式本地连接检查

- 仅实现 `S2.2` 显式本地 `SQLite` 连接检查子项，修复后独立复审及必要独立测试通过；独立命令 `uv run --frozen python -m app.cli.check_database --path PATH [--create] [--json]` 从 `python/backend/` 运行，合同与练习见 [README 第 `6` 节](./README.md#6-当前增量显式本地-sqlite-连接检查)。
- 显式目标，无环境回退；默认只读现存独立普通文件，显式创建不建父目录、不覆盖。固定查询后关闭资源，不读取业务数据。
- 不修改 `GET /health` 或新增 `HTTP API`。业务数据、`schema`/迁移、`ORM` 未实现，整个 `S2` 未验收。
- 首轮独立审查 `FAILED/P1-01`：无副文件的持久化 `WAL` 仍可能产生副文件；按复核方案窄修为连接前最多只读 `100` 字节并关闭，只支持 `rollback`/零字节，持久化 `WAL` 或未知版本以 `invalid_target/3` 拒绝，不等于文件损坏。不改日志模式、不删副文件；修复后原审核者复审 `PASSED/P0/P1/P2=0`，首轮失败历史保留。
- 本轮 `TASK-04` 独立新增 `117` 项（资源/函数 `88`、真实 `CLI 29`），全套 `128 passed`（含健康 `11`）；真实正常关闭无副文件的 `WAL 2/2` 拒绝且快照不变，Ruff/格式/前端构建/最窄进度导航通过。见[正式测试](../../artifacts/weknora-sqlite-connection/04-e2e/test-report.md)；仅同步证据、不重跑或新增前端行为，业务 `schema`/迁移/`ORM` 未验证。完成本需求验证与讲解后暂停等待明确继续，未提交或推送。

## 历史增量：[Unreleased] - 2026-11-20

### Added — `GET /health` 模块

- 已实现最小 FastAPI 工程与 `GET /health`：免鉴权、无参数，200 JSON 严格为 `{"status":"ok"}`，附本地诊断 header `X-WeKnora-Implementation: python-fastapi`。
- 配套 uv 锁定安装、启动和 Ruff 操作说明，见 [README](./README.md)。

### 兼容性与范围

仅对齐原版健康接口的路径、方法和成功 JSON 子集；新增身份 header 不是鉴权。关闭尾斜杠重定向的 404、错误方法的 405 按 FastAPI 本轮合同说明，不声称全量 Go 框架行为兼容。不连接数据库或模型，不创建业务表；登录、上传、解析、检索、问答、SSE 和 trace 均未实现。

### 当前独立验证状态（2026-11-21 同步）

独立 CODE-REVIEW 已 PASSED（P0/P1/P2 均 0）；TASK-04 已 completed，38 项自动测试（pytest 11 + Node 27）与 11 个浏览器检查组全部 passed，必需行为 failed/blocked 均 0。测试执行日期按正式报告为 2026-11-20（UTC），本次文档同步日期为 2026-11-21；不是重新执行测试。

[独立审查](../../artifacts/weknora-python-vue3-rebuild/03-code/code-review-report.md) · [正式测试报告](../../artifacts/weknora-python-vue3-rebuild/04-e2e/test-report.md) · [新增用例](../../artifacts/weknora-python-vue3-rebuild/04-e2e/added-cases.md)。下方 not-run 只记录开发阶段时点，不是当前独立测试状态。

保留告警/失败审计：pytest 有 1 条上游 StarletteDeprecationWarning（httpx/TestClient），未为消警增加依赖；pnpm ignored scripts（esbuild/vue-demi）及 url.parse 弃用提示未导致构建失败。TASK-04 首次从错误 cwd 调用 corepack pnpm --dir build，Corepack 先选到 pnpm 12.21.0 而失败；进入 python/frontend 后按固定 pnpm 10.11.0 重跑构建通过，未修改生产配置/锁。favicon 404、故障注入和停后端代理 500 属已说明的资源/诊断事件；最终浏览器应用异常与 warnings 均为空。

仅 S1 健康子项通过上述独立审查与行为测试，整个 S1、上传/解析/检索/问答及数据库/模型均未完成；内部 Python 500 注入、全浏览器/无障碍认证等报告列明 not-run 的项仍未执行。当前由 main 协调质量门禁与知识记录，收尾后暂停供用户查看；只有用户明确继续才新建独立增量目录，不自动实施下一需求。本轮未提交、未推送或发布；本文不改变 workflow-state、当前路由或暂停字段。

### 开发阶段快照（2026-11-20）

后端已编码；uv frozen dev 同步、uv lock --check、Ruff 均 exit 0；真实直连/代理 GET 200、精确 JSON 与 Python header 已核对，尾斜杠/未知路径 404、POST 405。浏览器成功、停服务失败与恢复已由 developer 自检；独立 TASK-04 not-run。数据库和真实模型为范围外 not-run。未提交、未推送或发布。

完成本轮审核、测试、知识记录后由 main 暂停，等待用户明确继续；下一增量使用独立任务目录。

## 文档授权弹窗登录（`2026-11-26`）

本节仅对应 `weknora-swagger-login`，保留上文历史记录，不判断其他任务门禁。

1. 在协调者确认的自有后端地址打开 `/docs`，点击 `Authorize`，填写邮箱和密码，点击“登录并授权”；复用 `POST /api/v1/auth/login`，无需复制令牌。
2. 展开 `GET /api/v1/auth/me`，点击 `Try it out`、`Execute`，由内存 `BearerAuth` 自动添加单个 `Authorization: Bearer <token>`。手动原始令牌入口默认折叠，不填 `Bearer` 前缀。
3. “撤销文档授权”只清本文档内存，**不会注销服务器会话**；不调用原服务器全会话退出接口。关闭弹窗取消未完成登录、清密码，但保留已成功授权；页面重载清授权。

密码提交／关闭清空，`refresh_token` 丢弃，访问令牌仅内存，无 `localStorage/sessionStorage` 或自动刷新。登录使用含 `root_path` 的固定同源路径，禁止重定向；`epoch/AbortController` 隔离迟到响应。页面／复制片段脱敏不改变真实网络授权；开发者工具仍可看到实际凭据，勿导出或截图。`HTTP Bearer`、认证业务和数据库不变，本需求未改 `Vue`。

本文档准备时，组合实现尚待协调者核对，开发静态检查、接口自检、浏览器自检分别为 `not-run/待验证`；最新开发证据以本需求 `03-code/change-report.md` 为准。独立代码审查与独立测试仍 `not-run`，历史通过数不能代替本轮验收。隔离验证仅使用自有临时账户／库和空闲端口，不读 `.env`、用户库或真实秘密；必要验证与讲解后暂停，下一需求等待明确继续。

## 本需求独立验收完成（`2026-11-27`）

`weknora-swagger-login` 的独立代码审查为 `PASSED/P0=P1=P2=0`；独立测试及质量门禁已通过（`11` 硬／`5` 软）。后端全量 `568 passed`（其中最窄 `23` 项），原生 `JavaScript` `40 passed`，真实账户浏览器 `7` 组与受控边界 `15` 组通过，必需 `failed/blocked=0`；计数分层不累加。`Ruff`、语法与差异检查通过。

正式证据见[测试报告](../../artifacts/weknora-swagger-login/04-e2e/test-report.md)及[代码审查](../../artifacts/weknora-swagger-login/03-code/code-review-report.md)。原限额中断、开发／测试支持失败及初始测试全文未归档的局限均保留，不以历史快照覆盖当前结果。新表单通过既有登录接口自动安装内存 `BearerAuth`；密码提交／关闭清理，刷新页面清授权，“撤销文档授权”不等于服务器退出。`me` 若有旧 `X-Tenant-ID=0001` 示例，清空可选输入再执行。

本需求不改认证或数据库合同，不新增 `Vue`、自动刷新或模型调用。仍依赖固定 `CDN`，生产部署、多浏览器矩阵与所有片段语言仍 `not-run`。完成本轮汇总讲解后暂停，下一业务须用户明确继续；无提交或推送。
