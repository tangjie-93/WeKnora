---
task_id: WEKNORA-KNOWLEDGE-BASE-MANAGEMENT-20261124
stage: TASK-03
author: 开发工程师
date: 2026-11-24
run_mode: auto
---

# `Python` 后端：账户、个人空间与辅助诊断

## 知识库只读详情（`2026-11-29`，冻结设计说明／待合并核对）

本节元信息如下；文件顶部元信息及下方审核／失败记录保留为历史，不代表本需求状态。

```yaml
task_id: WEKNORA-KNOWLEDGE-BASE-DETAIL-20261129
stage: TASK-03
author: 开发工程师
date: 2026-11-29
run_mode: auto
```

### 1. 接口与授权合同

本节依据正式[技术方案](../../artifacts/weknora-knowledge-base-detail/02-design/tech-design.md)第 `3` 节及[执行计划](../../artifacts/weknora-knowledge-base-detail/02-design/execution-plan.md)的 `PT-05` 独立编写，不假称已核对其他并行任务的完整实现。协调者须在合并后逐条核对处理器、投影和文档；本文未运行测试、构建、服务或浏览器，本需求运行验证为 `not-run`，旧任务通过数不能代替。

- 仅新增 `GET /api/v1/knowledge-bases/{id}`，成功仅 `200 {success:true,data:KnowledgeBaseDetailView}` 单对象，响应 `Cache-Control: no-store`；不是列表筛选或缓存截取。旧列表与 `POST /api/v1/knowledge-bases/create` 合同不变。
- 标识只接受完整带连字符的 `UUID` 文本，不裁剪、不转换大小写，按原文本匹配，比原版一般字符串更窄。拒绝全部解析出的查询项，包括 `creator/agent_id/agent_source_tenant_id`、重复和空值参数；无请求正文合同，不读取或缓冲详情正文。前端地址中的 `creator` 仅用于导航，不发送给详情接口。
- 复用访问令牌真实校验、撤销记录、用户、空间和有效成员；`owner/admin/contributor/viewer` 含非创建者均可读本空间可见资源。`X-Tenant-ID` 仅核对可信空间，不是空间选择器；授权与读取共用单连接只读事务。
- 以可信 `tenant_id`、原标识、`deleted_at IS NULL`、`is_temporary=0` 参数化查询；跨空间、删除、临时及缺失统一 `404/1003 knowledge base not found`，不先全局探测存在。原版有组织／共享智能体授权，存在但未授权可为 `403/1002`，并非一律隐藏；本地合并 `404` 是安全子集的有意差异，不是共享或接口密钥完整兼容。

### 2. 真实富化与安全投影

详情公开字段集合有意等同当前列表视图，但必须独立读取。仅针对已授权单资源复用 `load_list_metadata(connection,tenant_id,user_id,[row])`，至多既有 `5` 批聚合，返回真实文档／分块／处理中／分享计数、当前用户置顶及可获得的创建者名；聚合失败安全失败，不以零值掩盖。相较原版详情，这是明确的列表式局部富化扩展，不证明共享能力开放。详情不作列表 `100` 条容量探测，旧列表限制保持。

`project_knowledge_base_detail(row,metadata)` 只允许统计／个人状态／创建者名元数据进入既有安全投影。支持 `document`、空 `embedding_model_id/summary_model_id`、合法默认配置及规定可空扩展；历史描述／创建者 `NULL` 投影为 `""`，不回写。时间来自真实记录，为 `UTC RFC3339`；`profile_config=null` 仅为响应常量，不查询前缀中不存在的画像列。非空向量实例或其他合法超子集配置返回 `503/1008`，不清空旧配置假装兼容。

`vlm_config.api_key`、`storage_config.secret_id/secret_key` 必须为 `""`，原值不序列化；损坏结构／类型为 `500/1007`，合法非空秘密或合法扩展为 `503/1008`。不读取模型实体／秘密参数或租户存储凭据，不解密、不外呼。`capabilities.vector/keyword=true` 是配置边界，引擎 `vector_store_source/status=unavailable/unavailable`，不表示模型、上传、检索或问答就绪。

### 3. 错误及修订后的方法屏障

| 场景 | 冻结结果 |
| --- | --- |
| 坏标识／额外查询／请求参数验证 | `400/1000`，分别为 `Invalid knowledge base ID`、`Unsupported knowledge base query parameters`、`Invalid knowledge base request` |
| 合法 `Bearer` 中令牌部分超过 `4096 UTF-8` 字节／非法空间头 | 保留 `400/1010`，不回显凭据 |
| 缺失、无效、过期或撤销访问令牌 | `401/1001` |
| 无有效成员／空间，或空间头不匹配 | 与资源无关的 `403/1002`，不替代资源合并 `404` |
| 当前身份下资源不可见 | 固定 `404/1003 knowledge base not found` |
| 数据损坏、查询／聚合失败、未预期异常 | 安全 `500/1007`；无路径、查询、正文、令牌或底层异常 |
| 忙锁、缺基线／配置或合法超子集 | 安全 `503/1008`；不显示为空知识库 |

精确解码路径 `/api/v1/knowledge-bases/create` 为保留路径，全部非 `POST` 方法（含 `GET/HEAD/OPTIONS` 与扩展方法）必须由现有 `KnowledgeBaseBodyLimitMiddleware.__call__` 在下游路由、鉴权、查询校验和正文读取前直接返回 `405 {detail:"Method Not Allowed"}`、精确 `Allow: POST`、`no-store`；不调用 `receive` 或下游。不能靠静态路由注册顺序保护。`HEAD` 的协议正文规则沿用服务端，不新增读取成功合同。

普通单段详情错误方法（含 `HEAD/OPTIONS/POST`）为框架式 `405/detail`、`Allow: GET`、`no-store`；非保留坏标识的 `GET` 仍为详情校验 `400/1000`（缺凭据可先 `401`），不是 `405`。尾斜杠／嵌套路径保持框架 `404`，不是业务 `404/1003`；不重定向、不粗糙匹配前缀。旧 `/create` 的 `POST` 仍为原 `1 MiB/400` 流式限制，认证 `8 KiB`、模型 `16 KiB` 不变，详情不新增限流桶。

### 4. 交付与体验边界

无数据库写入／审计、迁移／清单／依赖变更或用户旧库升级；不新增模型绑定、上传、编辑、删除、问答、组织／智能体共享或接口密钥。旧模型凭据独立人工门禁、真实连通和其他任务状态均不由本需求批准。

仅在协调者明确提供的自有演示地址按[前端说明](../frontend/README.md)操作；未提供则 `blocked/待提供`，不猜测地址或运行会停止未知进程的启动器。独立验证须由验证阶段使用自有临时库／合成数据、空闲端口、后端 `--no-proxy-headers`、前端私有空 `envDir` 且不调用工程 `loadEnv` 的配置；不读 `.env*`、用户库或真实秘密。函数链与原理见[本任务学习指南](../../artifacts/weknora-knowledge-base-detail/03-code/learning-guide.md)（正文由本工作者返回，待主线程机械落盘）。必要门禁及讲解后暂停，等待用户明确继续；下方“当前／本轮”仅属各历史任务。

## 模型凭据部署增量（`2026-11-27`，实现说明，非测试结论）

本增量扩展五厂商与可选密钥；下方“无凭据”结论保留为对应历史任务的快照。安装使用正式生成的 `uv.lock`，运行依赖固定为 `httpx==0.28.1`、`httpcore==1.0.9`，加密使用 `cryptography>=44,<47`。当前只做静态检查，未运行本轮测试、真实厂商请求或受控 `TLS/最终 dial` 验证，不宣称已有 `SNI` 实证；独立安全验证通过前不能据此上线。

- 运维通过进程环境或秘密管理器注入独立 `SYSTEM_AES_KEY`：原始 `UTF-8` 必须恰好 `32` 字节，不解码、不裁剪、不复用 `JWT_SECRET`，不放入源码、数据库、日志或命令历史。加载器不读取 `dotenv`。缺失或长度错误时非空秘密写入／使用为 `503/1008`，无秘密保存、列表与健康不受密钥缺失影响。
- 原表 `models.parameters.api_key` 保存 `enc:v1:` 加无填充 `Base64URL(nonce || ciphertext || tag)`，使用 `AES-256-GCM`、随机 `12` 字节 `nonce`、`16` 字节 `tag`、无 `AAD`，与原版格式兼容。配置和密文同一短事务提交／回滚，无新迁移。列表仅投影厂商和配置标记，不解密；历史明文／未知版本不自动使用，可由当前空间 `owner/admin` 重录或清除，坏密文同样可修复。配置标记不证明解密或连接成功。
- 浏览器到应用入口及应用到上游都要求 `HTTPS`；不得经明文入口输入真实密钥。公开目标默认仅 `443`。自托管私网或非默认端口须由部署注入 `WEKNORA_MODEL_PRIVATE_TARGETS`：有界 `JSON` 数组，最多 `32` 项，每项只有精确 `host`、`scheme`、`port`、`cidrs`；`cidrs` 为明确小范围网段，`IPv4` 前缀至少 `/24`、`IPv6` 前缀至少 `/64`，不接受通配主机、默认路由或请求侧覆盖。最终连接还须由出站层验证所有解析地址并钉住允许的 `IP`，白名单不等于任意地址授权。
- `WEKNORA_MODEL_ALLOW_HTTP_MOCK` 默认 `false`；只有显式为 `true`，且白名单同时列出精确 `127.0.0.1` 或 `::1`、`http`、隔离模拟服务端口及对应单地址网段，才可本机明文模拟。启动会输出不含秘密的安全警告。仅隔离开发／测试使用合成假密钥；生产禁止开启，不能用于真实密钥，也不允许普通域名解析到环回。默认测试应注入模拟传输，无需此开关。
- 检测限流仅保证单进程；部署只允许单 `worker`，不使用多 `worker`／多副本宣称统一限额。扩容前必须补共享限流或边缘强制限额。保存／凭据更新不外呼，检测不落库，`active` 不是检测通过。
- 当前仅单主密钥，无在线轮换工具；不得仅修改环境变量完成轮换。轮换须离线受控迁移，保留一致数据库／密钥备份，验证所有记录后原子替换或回退。无 `AAD` 不能抵御数据库管理员交换密文，库和主密钥须在可信运维域内；密钥丢失需重录。
- 回滚先关闭检测与凭据写入口，保留数据库及主密钥备份，优先前滚修复。原版可识别 `v1`，旧无凭据子集的 `Python` 会将新记录判为 `503`；不宣称零风险回退，不删密文。恢复发布前备份可能丢失新数据，必须人工批准；本轮不提供自动轮换、恢复或旧记录批量改写。

## 模型切片当前独立结论（`2026-11-26`）

本次只同步已读取的[独立测试报告](../../artifacts/weknora-model-configuration/04-e2e/test-report.md)、[新增用例](../../artifacts/weknora-model-configuration/04-e2e/added-cases.md)和[代码复审第 `10–14` 节](../../artifacts/weknora-model-configuration/03-code/code-review-report.md#10-当前结论及复审边界)，未重跑测试。当前 `CODE-REVIEW PASSED/P0=0/P1=0/P2=0`；独立 `TASK-04` 执行 `passed`，质量门禁已由独立 `leader` 判定 `PASSED`（`12` 硬／`3` 软全过，核实 `49` 项证据摘要）。后端新增 `139`／全量 `545 passed`，前端新增 `81`／全量 `169 passed`；浏览器 `12=10+1+1` 场景组，分别计数而不累加。`Ruff`、类型、私有空 `envDir` 构建及差异检查通过。前端原直接三文件命令经测试阶段正式导入映射支持后 `61 passed`，不再依赖临时 `resolver`；另一旧组合 `83` 不是该命令或当前全量。

首轮开发 `blocked`、设计修订及 `CR-001/CR-002` 两项 `P1`、修复和开发自检保留。下文 `not-run/待落盘/待汇总` 是历史快照，不覆盖本段；`TASK03-DOC-01` 的报告与学习指南旧时态由实际落盘审计澄清，不代表当前缺文件。仍仅无凭据 `remote/generic` 三用途保存与列表、统一“未检测”，全库 `1000` 行含其他空间／内置／删除、当前空间 `100` 条；无模型网络调用、密钥、检测或知识库绑定。生产部署、真实模型调用、跨浏览器与负载仍 `not-run`，不批准 peer 的独立 `OpenAPI` 人工门禁。必要收尾与讲解后暂停。

## 历史：模型切片开发自检同步（`2026-11-26`，非独立验收）

以下仅转述协调者本轮实际开发自检通知，本文作者未重跑或独立核验。`vue-tsc`、私有空 `envDir` 构建、`Ruff` 通过；后端既有选定 `278` 项通过。前端既有直接命令因固定模块转译清单缺少新增导入而失败，未改测试；临时 `resolver` 支持后原 `61` 项通过，原命令失败保留，不称原命令已通过。模型私有 `v7` 库的接口、角色／撤销、历史损坏 `500` 与合法超子集 `503`、全库 `1000`／空间 `100` 边界、重启、`socket/DNS` 拦截下零调用、单连接回滚及 `OpenAPI` 旧 `8` 操作深比较自检通过；另有 `25` 项状态／`DTO` 动态检查和 `6` 组归属模拟通过。真实浏览器创建／重载、未知 `202` 先核对、保存 `201` 后刷新 `503` 分离及桌面／移动截图开发自检通过。以上不相加为独立测试数，不证明模型连通或能力就绪，无模型外呼；本轮 `CODE-REVIEW/TASK-04` 仍为 `not-run`。下方待汇总／未运行描述保留为此前快照，旧失败历史不覆盖；静态、接口、模拟与浏览器证据分列，独立结论不得提前填。

## 模型配置切片（`2026-11-25`，冻结合同／待汇总核对）

**修订续接（`2026-11-26`）：** 首次开发因通用客户端不能确认实际 `HTTP 201` 而阻塞，失败历史保留；第 `2` 版正式方案将 `client.ts` 最小可选 `expectedStatus` 校验交给 `PT-02`。模型创建仅接受真实 `201`，列表仅接受真实 `200`；相同正文的其他 `2xx` 仍是 `contract` 错误，创建须先核对、不重发。此处仅同步修订合同，不证明代码已完成或运行通过；最终代码／开发自检待汇总，独立审查、测试、构建与浏览器结果均未在本文确认。

本节对应 `weknora-model-configuration`，不是下方空知识库任务的独立验证结论。实现由并行开发交付，最终代码与开发自检待协调者汇总；本工作者未启动服务、运行测试或外呼，本轮独立 `CODE-REVIEW/TASK-04` 均为 `not-run`。旧 `406/83/16` 及既有审核通过只证明旧任务，下方历史全文保留。

- 正式产品页面为 `/models`（浏览器 `/#/models`）；接口为 `POST /api/v1/models/save`（`201 {success:true,data:...}`）与 `GET /api/v1/models`（`200 {success:true,data:[...]}`，真实空态为 `[]`），响应均 `Cache-Control: no-store`。列表不接受查询串，无分页对象，不静默截断。
- 仅保存 `source=remote`、`parameters.provider=generic`，用途仅 `KnowledgeQA/Embedding/Rerank`。真实有效当前成员中仅 `owner/admin` 可创建，`owner/admin/contributor/viewer` 可读；`owner` 不是系统管理员，租户来自服务端身份，`X-Tenant-ID` 仅作匹配断言。`contributor/viewer` 的 `parameters.base_url` 恒为 `""`，并非读取地址后在应用层遮盖。
- 创建只接受 `name/display_name/description/type/source/parameters`，参数对象只接受 `base_url/provider`；`name` 是调用标识，`display_name` 是可空显示标签。正文最多 `16 KiB`，未知／重复键、秘密／扩展字段即使空值也拒绝，不回显输入。地址仅作纯格式校验：显式小写 `http://` 或 `https://`，拒绝用户信息段、查询／片段、百分号、反斜杠、非允许路径和隐藏凭据渠道，不自动补协议或清洗。不要把秘密放入名称、描述或地址。
- 单操作单连接，真实令牌／撤销／用户／空间／成员校验与原有 `models` 表读写同事务；创建使用 `BEGIN IMMEDIATE`，同连接安全读回后提交，失败回滚。固定参数化 `SQL` 只投影安全元数据与类型／范围标记，不读取完整 `parameters` 或秘密值；低权限不提取地址。损坏数据为 `500/1007 Model storage failure`，合法历史超子集为整批 `503/1008 Model configuration is outside supported scope`，不删条、不假空、不自动改写旧记录。
- 工程容量为全库 `models` 最多 `1000` 行，**包含其他空间、内置及逻辑删除行**；当前空间未删除、非内置最多 `100` 条。先主键 `LIMIT 1001` 探测，再最多两批、每批 `500` 个标识读取元数据；支持列表只含当前空间非内置未删除记录。列表超全库／空间边界明确 `503/1008`，到达 `1000/100` 时新增拒绝 `400/1000`；全库已超限时创建先返回 `503`。这是小库兼容边界，不是分页或性能测量。
- 配置始终“未检测”；原版 `active` 只表示持久化状态。保存不解析 `DNS`、不请求 `HTTP`、不下载或启动后台任务，不收凭据、不启用模型加密，不使用认证签名秘密替代模型密钥。无连接／能力／维度验证、费用调用、默认模型、编辑／删除或知识库绑定；知识库仍拒绝非空模型绑定。无迁移、清单字节或依赖变更，不自动升级用户旧库。

操作和方法见[本任务学习指南](../../artifacts/weknora-model-configuration/03-code/learning-guide.md)。创建断线、超时或取消不代表回滚，先刷新原空间完整列表核对名称、标识与时间，不能自动重发 `POST`；确认保存但列表重查失败时只重试列表。体验地址尚未提供，不猜测服务在线，不运行会停止未知监听者的启动器或默认读取工程 `.env*` 的前端配置；隔离验证须由验证阶段使用自有临时库、安全端口、`--no-proxy-headers` 与私有空 `envDir` 安排。本轮不读 `.env`、用户库或真实秘密。完成本需求必要审核、测试与讲解后暂停，等待明确继续。

下方“当前／本轮”均属于其所标历史任务，不覆盖本节模型切片状态。

## 当前独立验证结论（`2026-11-25`）

本轮空知识库创建／列表的独立复审为 `PASSED`，当前 `P0/P1/P2=0`；首轮 `FAILED/P1=3` 与修复历史完整保留，`CR-001–003` 分别闭合可空创建者投影、合法扩展／损坏配置分类及嵌套默认存储类型校验，见[复审第九节](../../artifacts/weknora-knowledge-base-management/03-code/code-review-report.md#9-第一次定向复审与当前结论2026-11-25)。

独立 `TASK-04` 测试执行 `passed/completed`：后端新增 `186`、全量 `406=220+186`；前端新增 `42`、全量 `83=41+42`；真实浏览器业务 `11` 加旧导航 `5`，共 `16` 场景组，组数不与测试数相加。`Ruff`、类型检查、使用私有空 `envDir` 的安全等价构建及 `9` 份迁移资产逐字节核验通过，无关键测试阻塞。证据为[正式测试报告](../../artifacts/weknora-knowledge-base-management/04-e2e/test-report.md)与[用例清单](../../artifacts/weknora-knowledge-base-management/04-e2e/added-cases.md)；报告已实际提供，其中历史交接文字不代表当前仍未落盘。本文只同步证据，不重跑命令。**主线程最新通知：`TASK-04 leader` 独立质量门禁已 `PASSED`（`9` 项硬门禁、`3` 项软门禁）；先前待审核为历史，不再代表当前状态。本文不据此宣称知识沉淀或整个工作流已完成。**

下方 `2026-11-24` 的并行交付、待核对和独立 `not-run` 均为当时快照，不覆盖当前结果；旧认证 `220/41` 不是当前全量，开发 `357/537` 仅为开发断言，不作独立测试计数。范围仍仅空库创建／列表：`100` 容量、空模型、引擎不可用，不开放模型、上传／问答、共享、编辑或删除。独立临时服务已停止、临时库／配置已清理，日志截图保留；体验地址须由协调者另行确认，不能复用已清理路径或宣称持续在线。默认 `Vite loadEnv` 的禁读风险仍按下方安全补充处理。

## 历史开发快照：空知识库创建与列表（`2026-11-24`）

本轮只增加当前个人空间的空文档知识库创建与真实列表，是原版 `/api/v1` 的明确兼容子集，不是完整 `CRUD` 或整个 `S5`。下方认证独立通过属于 `2026-11-22` 历史，不能作为本轮证据。本文依据已审核的本任务技术方案与读取时源码同步；知识库实现由并行任务交付，最终组合源码待协调者核对。本文未执行测试、服务、启动器或浏览器；本轮开发运行自检、独立 `CODE-REVIEW`、`TASK-04` 接口／浏览器验证均为 `not-run/待验证`。

### 1. 接口与输入边界

- `POST /api/v1/knowledge-bases/create`：成功 `201 {success:true,data:KnowledgeBaseView}`；真实 `owner/admin/contributor` 成员可创建。`GET /api/v1/knowledge-bases`：成功 `200 {success:true,data:KnowledgeBaseView[]}`，空列表为 `[]`，额外允许 `viewer`；所有新接口响应为 `Cache-Control:no-store`。`owner` 不是系统管理员，`X-Tenant-ID` 只能核对真实空间，不能切换授权。
- 创建仅接受 `name/description/type/embedding_model_id/summary_model_id`：名称按 `Go strings.TrimSpace` 对应空白集合去两端空白后非空、最多 `255` 字符；描述默认 `""`，原样保存、最多 `4000` 字符；类型只接受省略、`""` 或 `document`；两个模型字段只接受省略或 `""`，不接受 `null` 或非空值。表单仅展示名称和描述。
- 严格拒绝额外字段、重复键、错误类型、非法编码、非对象、尾随内容、过深结构、非 `application/json` 和超过 `1 MiB` 正文，返回 `400/1000`，不是认证正文的 `413/1010`。配置、绑定、租户、创建者、计数和画像字段即使为空也不可输入；重复名称允许，不自动重试创建。
- 列表仅接受单个可选 `creator`：去空白并转小写后，`mine/others` 匹配当前用户／其他非空创建者；其他单个值不筛选。未知／重复参数、分页及共享参数均拒绝为 `400/1000`。只读同租户、未删除、非临时记录；个人置顶优先，再按置顶时间、创建时间和标识稳定降序，不提供置顶写入。
- 当前空间最多 `100` 条可见记录：创建在 `BEGIN IMMEDIATE` 写锁内检查，已达上限为 `400/1000 Knowledge base limit reached`；列表以 `LIMIT 101` 探测，超过上限为 `503/1008 Knowledge base list exceeds supported capacity`，绝不静默截断。原版普通列表无分页，本轮保持数组封装，不是假分页。

### 2. 真实持久化、配置与副作用

认证令牌、用户、空间、成员和业务共用单连接／一致事务；服务端生成标识、租户、创建者与时间。空模型真实写库，不创建模型；分块配置明确写零值 `chunk_size=0/chunk_overlap=0/separators=null`，不误用迁移默认值。响应 `capabilities` 的 `vector/keyword=true` 只是配置开关，实际引擎为 `vector_store_source/status=unavailable/unavailable`，不是可上传、检索或问答。计数来自有界批量聚合，画像配置为 `null`，不查询当前前缀不存在的画像列。

存储只读默认提供方与实例非秘密元数据，不读整个凭据配置，不探测远端。具体默认实例优先且必须同租户、未删除、有效、提供方允许；失效默认不能跳过。无具体默认时按提供方解析租户兼容别名，无别名可不绑定实例。`STORAGE_ALLOW_LIST` 是允许集合，回退顺序固定为 `local → minio → cos → tos → s3 → oss → ks3 → obs`，不按环境文本顺序；无可用租户默认提供方时，`STORAGE_ALLOW_LIST=s3,local` 仍选 `local`。不创建桶、目录、向量集合或任务。

创建提交后在同一连接尽力追加真实主体的 `kb.created` 审计；审计失败不逆转已提交成功，提交前失败回滚。原版 `SQLite 000000–000007` 和迁移清单字节保持不变，不运行新 `DDL`、不初始化或升级用户旧库，不新增依赖。既有认证五接口、公共 `/health`、框架 `404/405/Allow` 保持各自合同。

### 3. 错误与恢复

| 场景 | 冻结结果与恢复 |
| --- | --- |
| 无效／过期／撤销令牌；角色或空间越权 | `401/1001`；`403/1002`。先恢复真实身份，不把权限失败显示为空列表 |
| 合法 `Bearer <token>` 形式，令牌部分 `UTF-8` 超过 `4096` 字节 | 两接口均保留 `400/1010 Authentication token is too long`，不回显令牌；非法租户头也保留 `400/1010` |
| 已存配置或租户默认存储配置的非法 `JSON`、结构／字段类型损坏 | `500/1007 Knowledge base storage failure`；不当未配置、不改写旧记录 |
| 可解析且结构／字段类型合法，但配置超出本轮子集 | `503/1008 Knowledge base configuration is outside supported scope`；不与损坏配置混用，不自动清空模型 |
| 无有效基线、忙锁或不可打开 | `503/1008`；只检查自己拥有的临时环境，不接用户旧库修复 |
| 创建超时／断线／取消，或创建成功但重查失败 | 写入可能已提交；先刷新原空间列表核对，重查失败不等于创建失败，不自动再发 `POST` |

错误统一为 `success:false/error:{code,message,details:null}`，不输出正文、路径、`SQL` 或秘密。审计成功也不替代独立验收。

### 4. 当前启动器与安全体验

已只读核对 `python/scripts/dev.mjs`：当前默认后端 `18080`、前端 `15400`；支持 `BACKEND_PORT/FRONTEND_PORT/BACKEND_PROXY_TARGET` 覆盖，后端已带 `--no-proxy-headers`，缺失的默认自有认证库／秘密会由启动器初始化。它仍向目标端口监听者发送 `SIGTERM`，且强制选择默认 `.local/auth/auth.sqlite3`，不是隔离临时库验证入口。本轮不运行／不修改它。下方旧“固定 `8080/5400`、缺安全参数、不支持认证”的描述仅为旧版本历史，不是当前源码事实。

验证推荐分开启动：显式初始化此前不存在的自有临时库并持久保管侧车秘密，显式设置 `WEKNORA_AUTH_DB_PATH`，保留 `--no-proxy-headers`；前端同步设置空闲 `FRONTEND_PORT` 和 `BACKEND_PROXY_TARGET`。下方分端命令可作参考，但验证应换用自己的临时目录，库／秘密存在时绝不覆盖。只停止自己创建的进程，不读 `.env`、用户库或秘密内容，不调用真实／付费模型。

技术依据为[技术方案](../../artifacts/weknora-knowledge-base-management/02-design/tech-design.md)与[执行计划](../../artifacts/weknora-knowledge-base-management/02-design/execution-plan.md)。学习指南正文由本轮协调者接收后机械落盘，本工作者未写入 `artifacts/weknora-knowledge-base-management/03-code/learning-guide.md`；接口说明由独立文档任务交付。唯一进度仍在[进度与验收记录](../../docs/从0到1重构WeKnora/13-进度与验收记录.md)。完成本业务必要审核、验证与讲解后暂停，不自动开启模型、上传、解析、检索、问答、共享、编辑或删除。

**前端启动安全补充：** 当前 `vite.config.ts` 调用 `loadEnv(mode, process.cwd(), '')`，默认 `pnpm dev` 即使显式传端口也可能读取工程 `.env*`；设置进程变量不等于禁读文件。下方默认前端命令仅保留历史，不用于本轮禁读 `.env` 的验证。当前体验只使用协调者另行明确提供的自有演示地址；没有已提供地址时记录 `blocked/待提供`，不要猜测服务在线或运行默认前端配置。独立重现须先准备使用私有空目录 `envDir`、且不调用项目 `loadEnv` 的临时配置，由验证阶段提供具体入口，本文不创建或修改配置。

## 历史：认证正式验证结论（`2026-11-22`）

独立复审 **`PASSED`**，未解决 `P0/P1/P2` 均为 `0`；独立 `TASK-04 PASSED/completed`，后端新增 `92` 项、全套 `220 passed`，前端新增 `14` 项、全套 `41 passed`，真实浏览器 `29` 场景组通过，必需 `failed/blocked=0`。`CR-001–005`、注册事务、真实身份、轮换／退出竞态和重启恢复均有独立证据；`Ruff`、类型检查与构建通过，未发现生产缺陷。本文只同步正式报告，没有重跑测试。

证据：[独立复审（含首轮失败全文）](../../artifacts/weknora-product-auth/03-code/code-review-report.md)、[正式测试](../../artifacts/weknora-product-auth/04-e2e/test-report.md)、[新增用例](../../artifacts/weknora-product-auth/04-e2e/added-cases.md)。初轮 `FAILED`、原开发 `PASS` 和下方“复审未执行／not-run”均保留为当时历史，**不代表当前状态**。两处浏览器脚本自身问题及仅测试修正留在正式报告，未掩盖生产缺陷；既有上游弃用警告保留。生产、多实例、`PostgreSQL`、真实模型、未交付知识业务、跨浏览器矩阵与压力基准仍为范围外 `not-run`。

主产品仍是账户／个人空间，工作台辅助；仅五个认证接口和原版 `SQLite 0–7/v7` 结构子集通过，不是知识库 `CRUD`、全量迁移或整个 `S2/S3` 验收。受支持后端启动必须保留 `--no-proxy-headers`，禁止旧统一启动器用于认证。下方初始化／分端命令仍可用于自有新库体验；临时演示地址／进程仅为记录时点，以本次 `owned-services.json` 为准，不承诺持续在线。主线程完成本需求收尾后暂停，下一需求必须由用户明确继续。

## 历史审核与修复过程（以下状态仅属对应时点）

> **当前审核纠正（`2026-11-22`）：** 首轮独立 `CODE-REVIEW` 为 `FAILED`（`P0=0/P1=3/P2=2`），不是下文历史开发自检 `PASS` 可覆盖的结论。`CR-001` 为默认代理头改写对端导致限流绕过，`CR-002` 为非法编码／过深 `JSON` 未统一错误封装，`CR-003` 为首次 `me` 失败缺少现有会话恢复／真实退出入口。修复后已核对实际源码并读取真实换转发头限流、代理剥头、原始字节 `14` 项／受控解析递归 `3` 项证据，协调者浏览器恢复 `7` 项通过，最终回归通过；这些只是修复开发自检，独立复审尚未执行，`TASK-04` 仍为 `not-run`。详见[首轮审查](../../artifacts/weknora-product-auth/03-code/code-review-report.md)。
>
> 受支持认证启动命令必须带 `--no-proxy-headers`：限流按真实连接对端而非客户端可伪造的转发身份；经 `Vite` 时对端是本地代理，共享其桶，不是终端用户地址。开发代理同时剥除不可信转发头。现有统一 `npm run dev` 启动器既会停止端口监听者，也未带此安全参数，**不是受支持的认证运行入口，不要运行**；下方所有旧统一启动描述仅为历史。文档中可复制的后端命令已纠正，旧自检证据不因此自动升级为修复后通过。

## 本增量实现与修复前开发自检快照（`2026-11-22`）

`WeKnora` 主产品是注册、登录和真实账户／个人空间；工作台只是辅助模块。已只读核对实际文件、函数行号，并同步开发者／协调者真实自检：后端既有 `pytest 128`、`Ruff` 与认证自检 `108` 项通过；协调者真实网络 `13` 项、浏览器注册登录／`me`／重载／退出、并发刷新与退出故障恢复、后端重启恢复通过。具体证据与受控故障边界见学习指南第 `6` 节；本文作者未重跑。本轮独立 `CODE-REVIEW/TASK-04` 仍为 `not-run`，不把开发自检当独立验收。下方健康、导航和连接检查结论均为历史记录。

### 账户接口与兼容范围

| 接口 | 用途与关键合同 |
| --- | --- |
| `POST /api/v1/auth/register` | `{username,email,password}`，成功 `201` 返回 `user`，不发令牌、不自动登录；在同一事务创建用户、个人空间、`owner` 成员 |
| `POST /api/v1/auth/login` | `{email,password}`，成功返回 `user/active_tenant/memberships/token/refresh_token` |
| `POST /api/v1/auth/refresh` | 请求字段为 `refreshToken`，响应字段为 `access_token/refresh_token`；旧刷新令牌原子撤销，新令牌对落库才响应 |
| `GET /api/v1/auth/me` | `Authorization: Bearer <access>`，成功为 `success/data`；核对用户、个人空间与有效成员，不信任客户端自报角色 |
| `POST /api/v1/auth/logout` | `Bearer` 携带已知访问或刷新令牌；撤销该用户全部会话，不能仅删除浏览器存储 |

数据库采用原版 `SQLite 000000–000007` 的八份完整 `up.sql`，以 `auth-sqlite-prefix-v7` 和独立 `_python_auth_schema` 记录此认证结构基线；**不是全量迁移、生产升级或整个 `S2/S3` 验收**。不删改原迁移，不把原版已有库接入初始化。知识库、上传、问答、模型配置、空间切换／邀请、系统管理、`PostgreSQL` 与生产部署均不在本轮范围。`GET /health` 仍免鉴权，仅证明应用可响应；旧 `check_database` 仍是独立只读诊断，不代替认证初始化。

详细合同见[认证接口文档](../../artifacts/weknora-product-auth/03-code/api-docs.md)，调用链与验证边界见[学习指南](../../artifacts/weknora-product-auth/03-code/learning-guide.md)，阶段事实以[唯一进度入口](../../docs/从0到1重构WeKnora/13-进度与验收记录.md)为准。

### 自有新库与持久签名秘密

以下是供用户执行的步骤，不是本工作者已执行记录。需要 `Python 3.12+` 与 `uv`，从 `refactor/` 开始；只使用自己拥有且非符号链接的目录，不读取或修改现有 `.env`、原版库或用户数据库。

```sh
cd python/backend
uv sync --frozen --extra dev
mkdir -p .local/auth
uv run --frozen python -m app.cli.init_auth_database --path "$PWD/.local/auth/auth.sqlite3"
```

目标 `auth.sqlite3` 和 `auth.sqlite3.jwt-secret` 必须都不存在；已有时换自有新文件名，不删除旧文件重跑。命令独占创建库和秘密文件，权限为 `0600`，父目录须自行准备；启动不自动建库、升级或修复旧库。秘密文件持久保存，不打印、不截图、不提交，不用 `cat` 查看；后端重启复用同一秘密，有意轮换后旧令牌失效。

`WEKNORA_AUTH_DB_PATH` 显式指定已初始化库；相对路径锚定后端工程根。默认库就是上面的隔离路径。默认读取 `<库路径>.jwt-secret`，也可通过既有安全配置注入至少 `32` 字节的 `JWT_SECRET`，不要在命令历史或文档写入真实值。无有效库／秘密时认证返回脱敏 `503`，公共 `/health` 不受影响。数据库含身份信息和原结构的明文 `JWT` 记录；库与秘密都不可共享备份或提交。

### 分开启动，只使用已确认空闲端口

先只读检查示例端口是否有监听，出现任何占用就另选端口，不停止未知进程；此检查不保证随后没有竞争，占用时让启动失败并另选端口。

```sh
lsof -nP -iTCP:18080 -sTCP:LISTEN
lsof -nP -iTCP:15400 -sTCP:LISTEN
```

后端终端从 `refactor/` 开始，保持运行：

```sh
cd python/backend
WEKNORA_AUTH_DB_PATH="$PWD/.local/auth/auth.sqlite3" uv run --frozen uvicorn app.main:app --no-proxy-headers --host 127.0.0.1 --port 18080
```

前端另开终端，从 `refactor/` 开始，需 `Node.js >=22.12`、`pnpm 10.11.0`：

```sh
cd python/frontend
pnpm install --frozen-lockfile
FRONTEND_PORT=15400 BACKEND_PROXY_TARGET=http://127.0.0.1:18080 pnpm dev --host 127.0.0.1
```

打开 `http://127.0.0.1:15400/#/register`，注册后到登录，再进入 `/#/account` 中性加载视图；仅真实 `me` 成功才显示身份与空间。已有令牌首次 `me` 网络／`500/503` 失败时在账户错误区复用原会话“重试读取账户”，不要重新提交密码；持续 `403` 隐藏身份但可点真实退出撤销全部会话。已有凭据访问登录页也回到账户恢复视图；`401` 保留原刷新／清理逻辑。刷新页面恢复，退出调用服务器撤销。完整体验步骤见前端说明。更换端口需同时更换代理目标和浏览器入口；只在自己启动服务的终端用 `Ctrl+C` 停止。

**警告：现有 `python/` 下的 `npm run dev` 不支持认证运行，不要执行。** 现有 `python/scripts/dev.mjs` 会向占用默认 `8080`、`5400` 的监听进程发送 `SIGTERM`，并不是无害的端口检测；后端端口仍固定为 `8080`。本轮不修改启动器，自检只用自有空闲端口分开启动。下方统一启动命令保留为历史，不构成安全默认建议。

### 检查与状态口径

可在后端目录运行 `uv run --frozen python -m ruff check .` 和 `uv run --frozen python -m pytest -q`；命令存在不表示已执行。初始化、真实 `HTTP`、故障回滚、并发轮换、浏览器和重启恢复证据已按来源分列在本轮学习指南第 `6` 节；本文作者未重跑。`Ruff`／构建不是 `API/E2E` 通过，不借用旧任务计数。实际函数与行号已只读核对并集中在指南第 `2` 节，旧健康源码行号仅是当时快照。

## 历史记录范围

下文“当前／本轮”均指其各自历史增量，不覆盖本节 `2026-11-22` 身份业务；旧路由 `/#/health`、`/#/progress` 在本轮改为公开工作台子页的兼容跳转。

当前增量仅实现 `S2.2` 显式本地 `SQLite` 连接检查子项；首轮 `FAILED/P1-01` 经文件头预检窄修后独立复审 `PASSED`，`TASK-04` 新增 `117` 项、全套 `128` 项独立测试通过（含健康 `11` 项）。业务数据、`schema`/迁移、`ORM` 未实现，整个 `S2` 未验收。运行合同和练习见第 `6` 节，前文健康检查记录保留历史证据，不作为本轮验证结论。

## 历史增量：第一个健康检查

本轮只提供 `GET /health`，用于确认 Python HTTP 应用可响应。不接数据库、模型、队列，不实现登录、上传、解析、检索、问答、SSE 或持久化 trace。原版 Go 与 `integration-web/` 保留。

**开发阶段快照（2026-11-20）：** 2026-11-20 主 developer 已真实完成 uv frozen dev 同步、锁一致性、Ruff、pnpm 10.11.0 frozen 安装与 vue-tsc/Vite 构建，均 exit 0；直连/代理 GET 返回精确 JSON 与 Python header；浏览器初始零请求、键盘触发成功、停本次后端后代理 HTTP 500 失败且隐藏旧成功、重启后恢复均通过。受控延迟转发确认请求中禁用且重复点击仅一次请求；network/http/protocol/timeout 为显式故障注入自检，不是后端真实业务错误。独立 CODE-REVIEW/TASK-04 尚未执行，测试 not-run，不算独立验收通过。

**当前验证更新（2026-11-21）：** 独立 CODE-REVIEW 已 PASSED（P0/P1/P2 均 0）；TASK-04 已 completed，38 项自动测试（pytest 11 + Node 27）与 11 个浏览器检查组全部 passed，必需行为 failed/blocked 均 0。测试执行日期按正式报告为 2026-11-20（UTC），本次文档同步日期为 2026-11-21；不是重新执行测试。 [独立审查](../../artifacts/weknora-python-vue3-rebuild/03-code/code-review-report.md) · [正式测试报告](../../artifacts/weknora-python-vue3-rebuild/04-e2e/test-report.md) · [新增用例](../../artifacts/weknora-python-vue3-rebuild/04-e2e/added-cases.md)。上述待执行/not-run 仅属开发阶段历史，当前以正式报告为准；仅健康子项，不表示全 S1 或上传问答完成。main 收尾后暂停等待用户明确继续，本轮未提交推送。

## 1. 准备与安装

需要 Python 3.12+ 和可调用的 `uv`。每个终端确认工作目录，以下从 `refactor/` 开始：

```sh
cd python/backend
uv --version
uv sync --frozen --extra dev
```

`pyproject.toml` 声明允许的依赖和 Python 版本，`uv.lock` 固定实际解析版本，`uv sync` 创建或同步本项目 `.venv`。工具不存在或下载受限时记录 blocked，不改用未锁定的系统环境来冒充可复现安装。本轮无需后端 `.env`，不读取父工程 `.env`，也不需要任何凭据。

## 2. 启动与检查

### 从 `python/` 根目录同时启动前后端

历史统一入口曾在 `python/` 使用下列命令；当前认证不支持，**不要执行**，改用上方带 `--no-proxy-headers` 的分端命令：

```sh
npm run dev
```

该命令会在 `python/backend` 中运行本 README 后续所示的 Uvicorn 命令，并在 `python/frontend` 中启动 Vite。后端单独调试时仍可按本节命令执行。

保持后端终端运行：

```sh
uv run --frozen uvicorn app.main:app --no-proxy-headers --host 127.0.0.1 --port 8080 --reload
```

在另一个验证终端执行：

```sh
curl -i http://127.0.0.1:8080/health
```

预期是 HTTP 200、`Content-Type: application/json`（可带 charset）、`X-WeKnora-Implementation: python-fastapi`，JSON 严格为：

```json
{"status":"ok"}
```

该 header 只用于识别本地误连原 Go 的情况，不是身份认证。HTTP 健康不代表数据库、模型或业务已可用。健康入口免鉴权、无请求体或参数，路径不是 `/api/v1/health`；仅声明此健康子集与原版 JSON 合同兼容，不声明全量 `/api/v1` 或数据库兼容已完成。

框架边界按本轮合同单列：`GET /health/` 与未知路径返回 404，不重定向；`POST /health` 返回 405。未捕获内部异常属于框架 500，不给健康添加虚构的业务错误码或依赖检查。

## 3. 检查与独立测试

开发自检命令：

```sh
uv run --frozen python -m ruff check app
```

独立测试工程师在 TASK-04 新增健康合同测试后，才能执行以下测试命令；当前不把测试文件或测试结果当作已经存在：

```sh
uv run --frozen python -m pytest -q tests/unit/test_health.py
uv run --frozen python -m ruff check .
```

分别记录 passed、failed、blocked、not-run。Ruff 不是 API 测试，curl 不是浏览器点击测试；不存在可直接运行的 `scripts/stage_check.py` 阶段验收工具。

## 4. 打开页面，亲自观察成功、失败与恢复

前端安装、构建及启动见[前端 README](../frontend/README.md)。默认页面为 `http://127.0.0.1:5400`，开发服务器只代理相对路径 `/health` 到 `http://127.0.0.1:8080`。

1. 启动两端，打开页面及开发者工具 Network。初始应显示“待检测”，不自动请求健康接口。
2. 点击“检测后端连接”。应先显示请求中并禁用重复点击，再显示本次成功结果；核对 `/health`、200、JSON 和 Python header。
3. 只在自己本次启动后端的终端按 `Ctrl+C`，保留前端运行。再次点击应失败，不应显示上次成功 JSON。代理不可达可能表现为 HTTP 错误，不一定是浏览器 network 错误。
4. 用相同命令重启本次 Python 服务，再点击，应恢复成功，无需刷新整个应用。记录实际端口、响应和页面现象；本次实际验证为成功→代理 HTTP 500 失败→恢复成功。

如果 8080 被占用，不杀不明进程，也不要把旧 Go `/health` 当成本轮成功。选择已确认空闲的端口，例如：

```sh
uv run --frozen uvicorn app.main:app --no-proxy-headers --host 127.0.0.1 --port 8081 --reload
```

同时在前端目录以 `BACKEND_PROXY_TARGET=http://127.0.0.1:8081 pnpm dev --host 127.0.0.1` 启动或重启开发服务器。前端端口冲突时使用 `FRONTEND_PORT=5401`，页面入口同步改为 `http://127.0.0.1:5401`；Vite 的 `strictPort` 不会悄悄换端口。

## 5. 从入口理解处理方法

冻结的方法映射是 `app/main.py` 的 `create_app()` 创建应用并注册路由、模块级 `app` 供 uvicorn 导入、`health()` 返回 JSON 并设置身份 header。`app.main:app` 左边是 Python 模块，右边是模块中的应用对象。常量健康响应无需额外 service/repository 分层。

实际源码已核对：`app/main.py:8–12` 为 create_app，10 行关闭重定向、11 行注册路由；15–18 行为 health（17 行 header）；21 行导出 app。逐步讲解见[本轮学习指南](../../artifacts/weknora-python-vue3-rebuild/03-code/learning-guide.md)，接口细节见[API 文档](../../artifacts/weknora-python-vue3-rebuild/03-code/api-docs.md)。

完成本轮独立审核、测试与知识记录后，由 main 持久化 `awaiting_user_continue=true` 并暂停。下一小需求仅在用户明确“继续”后确认，并使用独立增量任务目录，不覆盖本轮历史。

## 6. 当前增量：显式本地 `SQLite` 连接检查

### 6.1 运行目录、参数与边界

先按第 `1` 节准备锁定环境；以下命令的当前工作目录必须是 `python/backend/`，不是 `python/` 或仓库根目录。独立命令无需启动后端或前端，不改变 `GET /health`。

```sh
uv run --frozen python -m app.cli.check_database --path PATH [--create] [--json]
```

方括号表示可选项，不是实际输入。`--path PATH` 必填；相对路径相对本次调用的当前工作目录，允许绝对路径但不会回显。不读取环境变量或 `.env`，不搜索或回退任何库，不展开 `~` 或环境变量，不裁剪非空文件名的空格。仅支持 `--path`、`--create`、`--json`、`-h/--help`，不支持位置参数、选项缩写、任意查询或连接字符串。

默认只检查现存普通独立文件，通过编码后的 `Path.as_uri()` 加固定 `?mode=ro` 只读打开。`--create` 仅以 `O_CREAT|O_EXCL`、权限 `0o600` 独占创建不存在的新文件，**不会创建父目录**、覆盖、截断或删除目标。用户必须先自行创建自有练习目录；缺失父目录失败。最终符号链接（含悬空链接）、目录、设备、管道、空白/空字节路径、`:memory:`、`file:` 和含 `://` 的地址拒绝；创建模式已有目标（包括链接、零字节文件）优先报 `target_exists`。父目录可规范解析，不承诺防御同机恶意竞态。

仅支持关闭后的独立 `rollback` 数据库或零字节空文件；存在同目标的 `-wal`、`-shm`、`-journal` 副文件即拒绝。无副文件也不代表支持持久化 `WAL`：连接前以 `rb` 最多读 `100` 字节并显式关闭，非空文件必须有完整正确的 `SQLite format 3` 零结尾 magic，且偏移 `18`（写版本）/`19`（读版本）均为 `1`。持久化 `WAL`、混合或未知版本返回 `invalid_target/3`，表示不支持，不表示合法 `WAL` 文件损坏。短非空头或错误 magic 返回 `database_check_failed/4`，头打开/读取失败返回 `access_failed/4`，关闭失败优先返回 `close_failed/5`；拒绝或读取/关闭失败均不连接 `SQLite`。不建议改写现有库，不修改 `journal_mode`、不删除日志、不使用 `immutable=1`。文件名中的 `?`、`#`、空格、非英文字符会编码保留，不允许注入任意 `URI` 参数。

### 6.2 自有目录练习（全部为预期，不是执行证据）

从 `python/backend/` 开始，**用户显式运行 `mkdir` 新建自己拥有、此前不存在的目录**。示例目录已存在时换新名称，不删除旧目录来重跑。以下逐条执行；预期失败不会自动中止后续练习。

```sh
mkdir sqlite-check-exercise
uv run --frozen python -m app.cli.check_database --path sqlite-check-exercise/lesson.sqlite3 --create --json
uv run --frozen python -m app.cli.check_database --path sqlite-check-exercise/lesson.sqlite3 --json
uv run --frozen python -m app.cli.check_database --path sqlite-check-exercise/lesson.sqlite3 --create --json
uv run --frozen python -m app.cli.check_database --path sqlite-check-exercise/missing.sqlite3 --json
uv run --frozen python -m app.cli.check_database --path sqlite-check-exercise/absent-parent/new.sqlite3 --create --json
uv run --frozen python -m app.cli.check_database --path ':memory:' --json
uv run --frozen python -m app.cli.check_database --path sqlite-check-exercise/lesson.sqlite3
uv run --frozen python -m app.cli.check_database --help
```

预期依次是：显式建目录；创建成功（`0/ok`、`mode=create`、`created=true`）；现存文件只读成功（`0/ok`、`created=false`）；拒覆盖（`3/target_exists`）；缺文件（`3/target_not_found`）；缺父目录（`3/target_not_found`，目录仍不应出现）；非法目标（`3/invalid_target`）；安全单行文本成功；静态帮助。正常检查不建表、不写业务数据；示例不接原版或已有用户数据库。失败后仅自行检查自己拥有的练习资源，不自动删除。

新建结果可以仍是零字节：`SQLite` 接受零字节普通文件为空数据库，固定只读查询不强制生成文件头；现存零字节文件也可默认检查。短非空头或错误 magic 在连接前拒绝；其余非空无效文件仍须由只读 `schema` 查询识别，头预检通过不代表完整格式有效。创建后查询或关闭失败保留新文件，`created=true`；创建前失败为 `false`。创建文件不等于持久化业务记录、初始化结构或兼容原版。

### 6.3 输出字段、流与固定错误表

成功仅向 `stdout` 输出一行，失败仅向 `stderr` 输出一行，另一流为空。省略 `--json` 时是相同安全字段的单行文本摘要；不输出原始参数、文件名、路径、底层异常、堆栈、结构名称或业务数据。`--help` 返回 `0`，仅向 `stdout` 输出静态帮助，即使同时有 `--json` 也不是结果对象。参数解析失败也遵循安全输出，独立 `--json` 标记可启用错误对象。

预期只读成功对象（散列仅为占位，不是本轮日志）：

```json
{"engine":"sqlite","status":"ok","mode":"read_only","target":"local-file:0123456789ab","created":false,"checks":["select_1","schema_read"],"code":"ok","message":"Connection check passed; business schema not verified."}
```

| 字段 | 固定含义 |
| --- | --- |
| `engine` | 恒为 `sqlite` |
| `status` | `ok` 或 `error` |
| `mode` | `read_only` 或 `create`；解析未完成时可为 `null` |
| `target` | `local-file:` 加规范内部绝对路径按 `UTF-8` 编码的 `SHA-256` 前 `12` 位小写十六进制；合法目标尚不能确定时为 `null` |
| `created` | 布尔值，只表示本次是否成功独占创建新文件 |
| `checks` | 成功固定 `["select_1","schema_read"]`；失败固定 `[]` |
| `code` | 下表固定代码 |
| `message` | 下表固定安全消息 |

定位散列随目标变化，只供练习比较目标，不是凭据、安全身份或全局唯一标识；不会回显原始文件名。失败保留相同字段集合，`status=error`，不新增 `detail`。

| 退出码 | `code` | 固定 `message` |
| --- | --- | --- |
| `0` | `ok` | `Connection check passed; business schema not verified.` |
| `2` | `invalid_arguments` | `Use --path PATH with optional --create and --json; see --help.` |
| `3` | `invalid_target` | `Use an explicit standalone local regular file with an existing parent directory.` |
| `3` | `target_not_found` | `The explicit target or its parent does not exist; create the parent yourself and use --create only for a new file.` |
| `3` | `target_exists` | `Creation refused because the target already exists; choose a new file.` |
| `4` | `access_failed` | `Cannot access the explicit target; check permissions and availability.` |
| `4` | `database_check_failed` | `Read-only SQLite checks failed; use a valid standalone SQLite file.` |
| `5` | `close_failed` | `Resource release failed; the connection check is not successful.` |
| `6` | `internal_error` | `Unexpected local check failure; no successful check is reported.` |
| `130` | `interrupted` | `Connection check interrupted; no successful check is reported.` |

缺参、未知选项及非法形式归 `invalid_arguments`；路径类型或副文件问题归 `invalid_target`；文件访问/独占创建的其他系统错误归 `access_failed`；驱动打开、查询或探测结果异常归 `database_check_failed`。任一资源释放失败归 `close_failed`，优先于查询错误或中断；普通未预期异常归 `internal_error`，中断清理后归 `interrupted`，绝不先报成功。

### 6.4 方法与验证边界

以下是批准方案冻结的方法定位，不是逐行源码核查：`app/database_check.py` 的 `resolve_database_target(raw_path, *, create, base_dir)` 校验输入及文件目标，不连库、不建目录；`check_database(raw_path, *, create=False, base_dir=None)` 默认取调用时 `Path.cwd()`，负责可选独占创建、单连接单游标检查与释放。`DatabaseCheckResult` 和 `DatabaseCheckError` 承载安全结果/错误。`app/cli/check_database.py` 的 `build_parser()` 解析无缩写选项；`main(argv=None)` 调用检查、分流输出并返回整数，模块入口只退出。不为这一小项建立空 `config.py`、服务或仓储层。

文件是载体，连接是本次打开资源，表是数据库结构。`SELECT 1` 只证明连接能执行固定常量查询；`SELECT name FROM sqlite_schema LIMIT 1` 至多取一行并丢弃，只触发最窄格式/结构解析，不证明完整 `integrity_check`、业务表、迁移、事务或原版兼容。两句均无动态输入，不读取业务记录。

新建文件描述符、连接前只读文件头资源、游标、连接都必须显式关闭；头资源关闭成功后才允许连接。`with sqlite3.connect(...)` 只是事务语义，不保证关闭。游标关闭失败仍尝试关闭连接；全部释放成功后才产生成功结果。该独立命令不接应用启动流程、不新增 `HTTP API`、不改变健康接口。

本轮首轮 `FAILED/P1-01` 历史保留，头预检修复后独立复审 `PASSED`（`P0/P1/P2=0`）；`TASK-04` 独立新增资源/函数 `88` 项和真实子进程 `CLI 29` 项，共 `117` 项，全套含健康 `11` 项为 `128 passed`，失败/跳过/阻塞均为 `0`。真实正常关闭、无副文件、头版本 `2/2` 的持久化 `WAL` 已独立回归，确认拒绝且目标/目录不变；Ruff、格式、前端构建及最窄进度导航通过，只有既有弃用警告与 favicon `404`。这是同步正式证据，不是本文重跑测试，也不新增前端行为；业务 `schema`、`ORM`、迁移与原版兼容未验证。见[独立审查](../../artifacts/weknora-sqlite-connection/03-code/code-review-report.md)、[正式测试](../../artifacts/weknora-sqlite-connection/04-e2e/test-report.md)、[新增用例](../../artifacts/weknora-sqlite-connection/04-e2e/added-cases.md)与[学习指南](../../artifacts/weknora-sqlite-connection/03-code/learning-guide.md)。完成本需求审查、测试、知识与讲解后由主线程暂停，等待用户明确继续，不自动推进 `ORM` 或迁移。

## 文档授权弹窗登录（`2026-11-26`）

本节仅对应 `weknora-swagger-login`，保留上文历史记录，不判断其他任务门禁。

1. 在协调者确认的自有后端地址打开 `/docs`，点击 `Authorize`，填写邮箱和密码，点击“登录并授权”；复用 `POST /api/v1/auth/login`，无需复制令牌。
2. 展开 `GET /api/v1/auth/me`，点击 `Try it out`、`Execute`，由内存 `BearerAuth` 自动添加单个 `Authorization: Bearer <token>`。手动原始令牌入口默认折叠，不填 `Bearer` 前缀。
3. “撤销文档授权”只清本文档内存，**不会注销服务器会话**；不调用原服务器全会话退出接口。关闭弹窗取消未完成登录、清密码，但保留已成功授权；页面重载清授权。

密码提交／关闭清空，`refresh_token` 丢弃，访问令牌仅内存，无 `localStorage/sessionStorage` 或自动刷新。登录使用含 `root_path` 的固定同源路径，禁止重定向；`epoch/AbortController` 隔离迟到响应。页面／复制片段脱敏不改变真实网络授权；开发者工具仍可看到实际凭据，勿导出或截图。`HTTP Bearer`、认证业务和数据库不变，本需求未改 `Vue`。

本文档准备时，组合实现尚待协调者核对，开发静态检查、接口自检、浏览器自检分别为 `not-run/待验证`；最新开发证据以本需求 `03-code/change-report.md` 为准。独立代码审查与独立测试仍 `not-run`，历史通过数不能代替本轮验收。隔离验证仅使用自有临时账户／库和空闲端口，不读 `.env`、用户库或真实秘密；必要验证与讲解后暂停，下一需求等待明确继续。

操作注意：`me` 的可选 `X-Tenant-ID` 示例可能为 `0001`；新临时账户空间不匹配时先清空该可选输入，再执行，不更改认证或空间权限合同。

## 本需求独立验收完成（`2026-11-27`）

`weknora-swagger-login` 的独立代码审查为 `PASSED/P0=P1=P2=0`；独立测试及质量门禁已通过（`11` 硬／`5` 软）。后端全量 `568 passed`（其中最窄 `23` 项），原生 `JavaScript` `40 passed`，真实账户浏览器 `7` 组与受控边界 `15` 组通过，必需 `failed/blocked=0`；计数分层不累加。`Ruff`、语法与差异检查通过。

正式证据见[测试报告](../../artifacts/weknora-swagger-login/04-e2e/test-report.md)及[代码审查](../../artifacts/weknora-swagger-login/03-code/code-review-report.md)。原限额中断、开发／测试支持失败及初始测试全文未归档的局限均保留，不以历史快照覆盖当前结果。新表单通过既有登录接口自动安装内存 `BearerAuth`；密码提交／关闭清理，刷新页面清授权，“撤销文档授权”不等于服务器退出。`me` 若有旧 `X-Tenant-ID=0001` 示例，清空可选输入再执行。

本需求不改认证或数据库合同，不新增 `Vue`、自动刷新或模型调用。仍依赖固定 `CDN`，生产部署、多浏览器矩阵与所有片段语言仍 `not-run`。完成本轮汇总讲解后暂停，下一业务须用户明确继续；无提交或推送。

## 知识库基础信息编辑（`2026-12-01`，冻结合同／待合并核对）

```yaml
task_id: WEKNORA-KNOWLEDGE-BASE-BASIC-EDIT-20261201
stage: TASK-03
author: 开发工程师
date: 2026-12-01
run_mode: auto
```

### 1. 本节证据与范围

依据正式[技术方案](../../artifacts/weknora-knowledge-base-basic-edit/02-design/tech-design.md)及[执行计划](../../artifacts/weknora-knowledge-base-basic-edit/02-design/execution-plan.md)的 `PT-04` 追加；以下是冻结合同，不是对尚未完成的并行实现的核验。协调者合并后须核对实际路由、服务、仓储与投影。本节不覆盖上文历史元信息、审核、失败或通过数；历史“只读／不含编辑／Allow: GET”描述属于原任务，本增量仅扩展名称与描述编辑。

本工作者只读取设计及文档、修改文档，未启动、测试、构建、浏览器操作或外呼；本需求运行结果为 `not-run`，独立 `CODE-REVIEW/TASK-04` 尚未由本节确认通过。冻结设计保留的可信基线模型失败为后端 `4` 项／前端 `3` 项，共 `7` 项，仅为历史，不重跑、不消除、不借用旧通过数或据此批准旧模型凭据人工门禁。

### 2. 两字段补丁与权限

新增 `PATCH /api/v1/knowledge-bases/{id}`，仅实际 `HTTP 200`、`success===true` 与合法安全单对象 `data:KnowledgeBaseDetailView` 确认成功，响应 `Cache-Control: no-store`。标识沿用完整带连字符的 `UUID`，不裁剪或改大小写、按原文本查询；拒绝全部解析出的查询项，地址 `creator` 只用于前端返回导航。只接受 `application/json`（沿创建的媒体类型规则）。

| 输入 | 冻结语义 |
| --- | --- |
| `name` | 可省略的严格字符串；按既有 `GO_WHITESPACE` 去边缘空白后为 `1–255` 个 Unicode 码点；重复名称允许 |
| `description` | 可省略的严格字符串，原样保留空白与换行，`0–4000` 个码点；显式 `""` 清空 |
| 字段省略 | 不更新该列；历史描述为数据库 `NULL` 时，省略仍保留原始 `NULL`，投影显示空字符串不等于回写 |
| 显式 `null`、未知字段 | 一律拒绝；未知字段即使为空也拒绝，不接受模型、租户、创建者、配置、计数或时间输入 |
| `{}` 或同值补丁 | 合法，仍授权、检查配置、更新 `updated_at`、读回并审计；前端无修改时不发送 |

正文限 `1048576` 字节（`1 MiB`），逐流块累计而不信任 `Content-Length`，超限为 `400/1000`。严格解析拒绝重复键、顶层非对象、非有限值、孤立代理点和尾随数据。相比原版，显式 `null` 被拒绝、未知字段与编码更严格、长度有本地上限；不声称基础更新完整兼容原版配置更新。

访问令牌、撤销、用户启用、可信当前空间及有效成员在同一写事务校验；`X-Tenant-ID` 仅核对空间，不能选择新空间。先按可信租户读取可见资源，再独立判断写权限：

| 当前有效成员 | 本空间可见资源的写权限 |
| --- | --- |
| `owner/admin` | 可改本人、他人及空创建者记录 |
| `contributor` | 仅非空 `creator_id` 等于当前用户；他人或历史 `NULL/""` 创建者拒绝 |
| `viewer` | 一律拒绝，包含已降权的创建者 |

可读不等于可写；系统管理员标记不能绕过成员关系，资源级 `admin/editor` 也不能与租户成员角色混为一谈。无有效身份为 `401/1001`，当前成员／空间不可用为资源无关 `403/1002`；跨空间、缺失、删除、临时资源统一 `404/1003 knowledge base not found`，不作全局存在性探测。本空间可见但不可写为 `403/1002 Knowledge base update is not permitted`。不新增组织／智能体共享或接口密钥授权。

### 3. 事务、真实读回与审计

冻结函数链为 `app/api/routes/knowledge_bases.py::patch_knowledge_base` → `app/services/knowledge_bases.py::KnowledgeBaseService.patch` → `app/repositories/knowledge_bases.py::update_knowledge_base_basics` → 原单资源元数据与 `project_knowledge_base_detail`。这些是设计定位，不是已核代码或实时运行轨迹。

1. 复用 `operation(write=True)` 的单连接 `BEGIN IMMEDIATE`；身份、可见资源、写权限和更新共享连接。授权后先以原安全投影分类旧配置：损坏为 `500/1007`，合法但超支持子集为 `503/1008`，不借编辑修复或默认化旧配置。
2. 固定参数化 `UPDATE`，用字段存在标志及固定 `CASE WHEN ? THEN ? ELSE column END`，只更新出现的名称／描述及 `updated_at`；条件继续限定可信租户、原标识、未删除及非临时，要求 `rowcount=1`。不整实体保存，不改归属、配置、模型／存储引用、计数、类型、置顶或删除标志，不运行迁移或新增索引。
3. 同连接真实读回、至多既有 `5` 批单资源元数据查询和安全详情投影，全部成功后显式提交；更新、聚合、投影或提交前失败均回滚。不进入列表容量探测、模型调用或存储解析；响应保留秘密零值与真实时间，不返回请求对象代替持久化结果。
4. 提交后独立 `record_update_activity_best_effort/insert_update_activity` 记录 `kb.updated`：可信空间、用户、成员角色、资源及 `PATCH` 路径，`scope_type=knowledge_base/outcome=success`，详情仅有界名称与按 `name,description` 排列的实际 `changed_fields`。不记录描述、正文、秘密或原异常。空／同值补丁变化数组为空；历史描述 `NULL` 在比较中等同空字符串，显式 `""` 仍实际写入空字符串。审计失败只作安全类别日志，不反转已提交成功、不重试写，不改创建审计。

业务事务与最佳努力审计不保证原子；事务内读回不等于提交后新会话读取。客户端仍须独立 `GET` 核对。没有版本号、`ETag/If-Match`、幂等键或新增 `409` 协议；出现字段以最后提交者为准，省略字段保留事务当前值。重复补丁会更新时间／审计，禁止自动重发。

### 4. 方法与错误局部合同

| 路径／方法 | 冻结结果 |
| --- | --- |
| 精确小写解码 `/api/v1/knowledge-bases/create` 的全部非 `POST` | 仍在正文、鉴权和下游之前直接框架式 `405 {detail:"Method Not Allowed"}`、精确 `Allow: POST`、`no-store`，不调用 `receive`；包括新增 `PATCH` 及 `HEAD/OPTIONS/TRACE` |
| 普通非保留单段资源 `GET/PATCH` | 两方法开放；坏标识仍走参数错误，不一律拦为 `405`；`/CREATE` 按普通标识处理 |
| 普通单段资源其他方法，含 `HEAD/OPTIONS/POST/PUT/DELETE/TRACE` | 框架式 `405/detail`、精确 `Allow: GET, PATCH`、`no-store`；不自动开放 `HEAD/OPTIONS`，保留协议层 `HEAD` 无正文规则 |
| 尾斜杠／嵌套路径 | 保持不重定向的框架 `404 {detail:"Not Found"}`，不是业务 `404/1003` |

流式正文限额只覆盖既有精确创建 `POST` 及非保留、非空单段 `PATCH`（含坏标识），集合、`GET`、错方法和尾斜杠／嵌套不缓冲；认证／模型限额及中间件顺序不变。限额在完整身份校验之前，较原版授权后读正文有明确优先级差异，不承诺畸形输入统一认证优先。

业务错误沿 `success:false/error:{code,message,details:null}` 与 `no-store`：参数／严格正文为 `400/1000`，既有认证头边界为 `400/1010`，身份 `401/1001`，权限 `403/1002`，不可见 `404/1003`，损坏／内部失败 `500/1007`，不可用／合法超子集 `503/1008`；框架 `404/405` 仍为 `detail`。不新增 `413/422/429/409`。`OpenAPI` 仅新增本补丁及旧详情必要的 `Allow`／范围描述，不改旧创建、列表、认证、健康、模型包装或文档登录插件。

### 5. 未知写、体验与交接

只有可信且已校验的本合同业务拒绝才能提示未保存；网络、超时、取消、未知异常、响应合同错误或任何 `5xx` 都按结果未确认，不从通用错误推断回滚。未知写先以独立 `GET` 读取核对，再由用户明确“核对并继续编辑”确认新意图，不能自动重发 `PATCH`。已校验成功但读取失败提示“已保存，详情读取失败”，仅重试读取；关闭／卸载不是回滚。一次读取只证明读取时的值，不能证明超时写未执行或迟到事务不再完成。

前端以 `epoch/userID/tenantID/resourceID` 精确内存键、上下文／草稿代际及唯一尝试令牌隔离旧回调；关闭重开、`A→B→A`、身份变化和卸载仍须保护，旧 `catch/finally` 不能清新锁。标记只在本标签进程内，不保证跨重载／跨标签幂等。操作见[前端本增量说明](../frontend/README.md)末尾；学习指南目标为 `artifacts/weknora-knowledge-base-basic-edit/03-code/learning-guide.md`，正文仅返回协调者待机械落盘，本工作者未写该文件；接口文档由 `PT-05` 并行交付，待合并核对，不宣称其已存在。

只使用明确提供的自有演示地址；未提供时体验为 `blocked/待提供`。独立验证须获准使用自有临时库、合成数据、空闲匹配端口、后端 `--no-proxy-headers` 和前端私有空 `envDir` 且不调用工程 `loadEnv` 的配置。本节不提供启动命令，不读 `.env*`、用户库或秘密，不停未知进程、不提交。无模型绑定、上传／问答、删除／置顶写入、布局改版或依赖变更；保留旧导航、筛选与页面。完成本单需求必要审核、独立验证和操作／原理讲解后暂停，等待用户明确继续。

## `R3`：列表编辑、详情只读（`2026-12-02`）

本节优先于历史详情编辑交互说明，保留全部旧审核、`PASS` 和未验收事实。当前在知识库列表每卡右上 `…` 的唯一“编辑名称与描述”入口编辑；标题仍进入纯只读详情。菜单仅当前有效 `owner/admin` 或本人非空创建者的 `contributor` 可见，`viewer` 隐藏；预显不是服务端授权。单个按需宿主先真实读取最新授权详情，不能用列表快照作草稿；保存后独立详情读回，再真实刷新当前 `creator=all/mine/others` 列表，不跳详情或拼卡。

`R3` 无 `HTTP`、数据库、权限、两字段、省略／清空、事务、审计或方法屏障变化；保留 `R2` 的单次 `PATCH` 来源证据、私有拒绝凭证、未知写和已提交未读保护。详情／列表短暂加载不卸载宿主，关闭不等于回滚。请求、会话和注册表冻结，未新增依赖。

本轮开发只做源码／哈希／文档静态核对，测试、类型检查、构建、服务、浏览器均 `not-run`，交独立 `TASK-04` 重验。最新历史全量为后端 `743 passed / 4 failed`、前端 `397 passed / 4 failed`，合计 `8` 项既存失败＝`7` 项历史模型失败＋`1` 项 `model-controls-placement` 布局断言；不是 `7` 项总失败，也不是 `R3` 结果，不批准旧模型门禁。操作及原理见本任务 `03-code/learning-guide.md`，完整接口合同见 `03-code/api-docs.md`；报告新正文若待物化，以 `workflow-state.json.report_data.artifacts` 为准。仅用明确提供的自有演示地址，未提供则 `blocked`；不运行历史启动命令。完成本需求必要门禁和讲解后暂停，等明确继续。

## `R4` 卡片与 `CR-003` 读取确认（`2026-12-02`）

本次仅列表卡片局部修订：非交互主体以单个原生 `RouterLink` 查看只读详情，菜单独立同级、默认透明无边框、`44px` 命中；保留当前 `creator`、键盘与修饰键／新标签导航，本卡指针选字产生的点击由捕获守卫阻止误跳。名称配轻图标／次类型、两行描述、弱化但真实的模型／引擎状态、四项独立真实计数、底部创建者／更新时间和装饰箭头；仅列表去标识／创建时间／实现括号说明，详情完整只读。

`CR-003` 开发修复不再要求刷新前后数组引用变化：预取消后，以精确 `Query`、本地代际及一次 `fetch → nonmanual success`、`dataUpdateCount` 增量确认；观察器与缓存引用一致等原守卫保留。同值／空数组或同毫秒允许确认，手工写、错误、取消恢复、替换或旧缓存不能冒充，订阅在 `finally` 清理。未知写注册不因列表成功解除。此为源码实现及静态核对，不是独立复审闭合。

无后端、`HTTP`、数据库、权限、事务、审计、依赖或冻结安全链变化。保留 `R2/R3/CR-003` 审核／失败／未验收历史；测试、类型检查、构建、服务和浏览器均 `not-run`，交独立 `TASK-04`。最新历史后端 `743 passed / 4 failed`、前端 `397 passed / 4 failed`，共 `8` 既存失败（`7` 模型＋`1` 布局），不是 `R4` 结果。无新演示地址则体验 `blocked`，不运行历史启动器；不读秘密、用户库或环境文件、不外呼、不停未知进程、不提交／推送，必要门禁及单需求讲解后暂停。


## `R5` 创建／编辑表单简化（`2026-12-02`）

界面名称最多 `50`、描述最多 `500` 个 `Unicode` 码点，创建／编辑共用 `types/knowledge-bases.ts` 常量，提示／计数／按钮及提交实际校验一致；不设 `UTF-16 maxlength` 或裁切。后端名称 `255`／描述 `4000` 的历史 `HTTP` 合同、数据库和安全投影保持，不把界面限制当接口变更。

编辑只验证原 `changedFields()` 实际出现字段：历史超长未改名称／描述原样读取、不进补丁、不阻断另一合法字段；主动修改的字段须满足新上限，空描述合法清空，恢复基线即省略。原归属／注册／单次请求／真实读取及明确新意图确认不变。正常编辑不渲染服务器值，只有未知／已保存未读恢复阶段有默认折叠 `details`，展开不请求／不确认／不清锁。实际 `verify` 会切 `verifying`，组件仅保留本草稿的恢复展示语义，读取进度仍可见，普通保存读回不会误显示异常对照；不改冻结状态机。日常提示简短，详细限制放异常折叠区。

`R4` 卡片／水平三点居中／悬停修正、详情只读及 `CR-003` 闭合保持；旧失败／批准／通过／未验收全文保留，本修订仍需独立复审。测试、类型检查、构建、服务、浏览器均 `not-run`，新测试人工门禁未批准。最新历史全量后端 `743 passed / 4 failed`、前端 `397 passed / 4 failed`，共 `8` 既存失败（`7` 模型＋`1` 布局），非 `R5` 结果。不读环境文件／秘密／用户库，不外呼、不停未知进程、不提交推送；必要门禁和单需求讲解后暂停。
