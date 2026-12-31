# 知识库与 AI Tutor 本机 local 网页验收 · 2026-12-24

## 范围和口径

[49 项逐项实测清单](Knowledge_Assessment_Real_Acceptance_Matrix.zh-CN.md)列出了完整、部分、待实测和规定模拟四种状态，以及每项尚缺的证据。

基于 Backoffice-dev 与 LearningGuidePortal-dev 当前工作树，沿用[实施手册](Knowledge_Assessment_Implementation_Manual.zh-CN.md)的 49 项。开发交付、本地分层回归、真实环境全链路分别统计。之前用路由夹具和合成模型做的测试见[分层回归记录](Knowledge_Assessment_Phase1_6_Verification.zh-CN.md)。本次登录和业务接口均在本机，未推送、未部署。验收使用本机课程和合成作答。仅经授权的实模检查使用 OpenRouter。

## 后续复测 · SCI001 权限与真实评分

本节更新下文早先的预览权限和 403 结论。学生账号已能进入正式课程。原 Gemini 的报错仍保留，替代模型仅在测试进程内生效。

1. 使用管理员账号进入本机 5250，按邮箱唯一匹配学生，核对详情接口 200。该学生已具有 active、current 的全站订阅，另有一条已过期的分类订阅。单人权限选项只有 Improve Tutor 和 AI 客服，见 Portal 的 `modules/student-management/featureAccess.ts:9`。未重复开通或创建订单，未改动订阅、权限和支付。重新登录学生端后可从 SCI001 的 Continue 链接进入正式学习地址，实际点击 Check your understanding 打开两个课时的测评列表。截图为 SCI001-access-now.png、SCI001-enabled.png、SCI001-before.png。
2. 通过 OpenRouter 的 [Models API](https://openrouter.ai/docs/api_reference/models) 查询当前密钥对应的模型。候选中有 DeepSeek V4.1 Flash 和 Qwen 3.8 Flash。用 `deepseek/deepseek-v4.1-flash` 对 L01 的独立合成作答执行服务测试，HTTP 200，4 维报告生成，绑定及参考答案与准备阶段相同。L01 已有完成的学生报告，本轮未改动。Qwen 仅核对目录。
3. 3014 在登录后曾停止监听。使用相同本机存储及发布快照，在 3011 加载重新构建的 Portal，目录和课程仍来自本机后台。临时 Nest 实例仅在本机回环地址监听，独立测试进程使用 DeepSeek 替换运行时模型名并计数，未更改持久化配置、评分实现或课程。请求进入实际 Portal 路由、Worker、评分服务及 OpenRouter。只有选定的 L02 合成作答可通过本轮评分服务的输入检查，未模拟评分或 Tutor 回复。
4. 点击 L02 的 Application Test。核对 Not started 且输入为空。合成作答正确说明两个稳定分支的出现，同时误称中性分支仍稳定。草稿 PUT 200，提交 POST 202，评分准备取得 4 个维度，第一次评分请求即生成报告，轮询取得结果。Conditions and assumptions、Conclusion and checks 为 Needs practice，Model and reasoning、Solution process 为 Partly understood。报告正确指出中性分支稳定性判断错误。View my original answer 文本与输入一致，Reference answer 展开显示中性分支相关说明。Tutor 自动追问如何判断新分支出现后中性分支是否依然稳定。截图为 SCI001-L02-confirm.png、SCI001-L02-report.png、SCI001-L02-source.png。
5. 发送 pause 后服务已返回，Playwright 未收到流结束信号。读回本机合成答卷记录，确认阶段为 done、评分维度为 4，对话已有两轮，最后一轮 paused 为 true。原来的 3014 恢复监听时，先前构建的 .next/BUILD_ID 已不存在。未确定两者和流结束信号之间的因果关系。后续复测改用项目的 .next-ui-check 独立网页构建，避免共用构建产物。

### 复测计数和状态回查

- 计数脚本 work/knowledge-accept-4-6-1224/budget-local.cjs 在请求前同步记录编号。1–6 为原先失败的 5 次对话和 1 次向量请求，7 为本轮密钥可见目录，8 为 L01 独立测评，9 为 L02 学生测评，10 为 L02 评后首问。记录文件为 local-results/requests-count.txt。为更早的一次未计数的 502 保留 6 条余量，脚本计数上限 14，未将 20 条重新起算。
- 回查本机保存结果，L02 使用 default 和 en-GB，题目来源的课时与答卷课时一致，绑定非空，参考答案状态 available。报告维度依次为 d1、d2、d3、d4。Tutor 存储键使用课时与 evaluationId，均与该次评估匹配。参见 Portal 的 `services/applicationTutorService.ts:72`。该账号会保留本次测试作答及评后教学记录。
- 测试入口包括 grant-inspect.cjs、catalogue.cjs、altassessment.cjs、full-local.cjs。仅在工作区验收目录内准备，未更改课程、支付、授权或 AI Tutor 业务代码。两次执行现有 `node portal-build-local.cjs`，第二次使用项目的 .next-ui-check 目录。两次类型检查均通过，191/191 页面生成，ESLint 0 错误、13 警告。

### L02 最后三项验收 · 2026-12-24 17:18 至 17:20

**剩余 3 项通过 3 项，未通过 0 项。** 连同此前的课程权限、真实提交、实模评分、原答和报告回读、上下文追问、暂停持久化，本次选定的学生主链路 9/9 通过。下文的 49 项分层回归覆盖面另计。

| 检查项 | 操作与核对 | 结果 |
|---|---|---|
| 重新登录恢复原追问 | 新浏览器会话登录，打开 SCI001 → Understanding → L02 → View result。看到已保存的 pause 和暂停提示，发送 continue | 通过。首轮与恢复后两条问题的存储文本逐字一致，均询问两个新分支出现后如何检验中性分支是否稳定。恢复未调用模型 |
| 学生纠正后完成原题 | 用小扰动说明系统越过阈值后会离开零点、趋向一个稳定分支，中性平衡仍存在但已失稳 | 通过。Tutor 给出 Correct，引用学生推理和课程依据，确认已解决原题，显示 Walkthrough complete。存储中 session.learning 为 demonstrated。见 Portal 的 `services/applicationTutorService.ts:28` |
| 刷新后报告与教学记录 | 刷新自动重开 L02 报告，展开原答，核对显示内容和存储结果 | 通过。原答、4 维评分表、报告全文及对话文本一致。与暂停时比较，evaluation.result 的 SHA-256 一致。教学记录从 2 轮增加到 4 轮，课时和 evaluationId 一致。没有触发 evaluate，没有重复评分 |

- 使用项目独立构建 .next-ui-check。复查内存约 10.2 GiB，实际启动时可用 8,639 MiB，护栏选择 4 GiB，峰值 1,121.50 MiB，退出码 0。原 3038 服务在准备时未监听，临时 Portal 和 Nest 进程分别监听 3011 和 6409，共用原本机数据库及学生存储。结束后均已释放，未停止其他服务。未修改持久化模型配置。
- 运行 `guard.py run node.exe --max-old-space-size=360 --max-semi-space-size=4 --v8-pool-size=1 ../../work/knowledge-accept-4-6-1224/full-resume.cjs`，工作目录为 Backoffice-dev/server。Playwright 依次执行 learnerreopen、learnerresume、learnercorrect 和 learnerverify。刷新首次检查因报告已自动打开，脚本再次点击其背后的 View result 超时。改为直接等待已打开的报告并严格比较文本后通过。为节约内存禁用图片、视频，截图中部分图标未加载。当时观察到单数目标显示为 `1 learning goals`。后续已修正新生成的总结，原截图和存量对话保留。

### 英文总结文案回归

`server/src/ai/tutor/application-coaching.ts:160` 按每个结果分组的数量显示 `1 learning goal` 或 `2 learning goals`。`server/src/ai/tutor/socratic-core.spec.ts:389` 的混合分组用例先复现再通过。另检查中文、空列表与按题号汇总。ESLint、构建类型检查及 5 套 Tutor 测试共 149 项通过。本次未重新生成学生对话，未调用 OpenRouter。
- 本轮只有纠正作答新增第 11、12 次 OpenRouter 请求，均为 DeepSeek V4.1 Flash 且 HTTP 200。累计有日志 12 条，含失败、查询和重试。早期一个未计数的 502 缺少上游调用明细，已预留 6 条余量。未继续消费额度。
- 证据位于工作区 work/knowledge-accept-4-6-1224/local-results，分别为 L02-evidence-reopened.png、L02-evidence-continued.png、L02-evidence-corrected.png 和 L02-after-refresh.png。

## R06 修正

仅修改 Portal 的 `app/styles.css:324`。AI Tutor 表格单元格最小宽度为 4em，断词改用 normal，仍用原表格的局部横向滚动。应用范围为共享 Tutor 回答组件。普通文本、课程内容、课程管理、评分和接口不变。

在 Chromium 中加载 Portal 的实际 ApplicationTutor 组件、样式与 Tutor 表格 Markdown。这个布局专项用例使用本地接口夹具。对单词和数字逐个检查 DOM Range 行框数，同时验证文档宽度、公式、行列查询和横向滚动。修改前 320 px 下 Period、Hawks、01、02 均跨行。修改后如下。

| 视口宽度 | 19 列可视宽度 / 内容宽度 | 4 列可视宽度 / 内容宽度 | 被拆开的英文单词或数字 | 整页溢出 |
|---|---|---|---|---|
| 320 | 204 / 1255 | 204 / 218 | 0 | 无 |
| 390 | 269 / 1255 | 218 / 218 | 0 | 无 |
| 768 | 570 / 1255 | 218 / 218 | 0 | 无 |
| 1120 | 570 / 1255 | 218 / 218 | 0 | 无 |

## 真实 Backoffice 网页

1. 在本机启用当前源码的 Nest 模块、全局校验、Prisma、本地 PostgreSQL 和本轮 Vite 构建。Chromium 打开 3038 的中文员工登录页。账号验证、密码登录、菜单权限及知识库加载成功。未复用浏览器凭据，未将密码写入文件。选中 SCI001。
2. Phase 1 新建临时误解卡，不关联时 POST 201。关联列表实际返回 L01 和 L02 两个不同课时，各一题。选中 L01 保存并刷新，PATCH 200，数据库关联数 1，修订号 2。取消后重新保存、刷新，PATCH 200，关联数 0，修订号 3。
3. Phase 2 进入已上线的 Modeling life_202612141824，选择苏格拉底，提交 7 只鹰和 3 只鸽子的合成场景。第一次在原授权下请求 chat-stream，返回 HTTP 502，界面明确提示回答未完成。未确认 502 的根因。联网复测的自动审批被拒绝，用户随后限定只在本机测试，该限制生效期间未再次发起远程模型请求。后续授权及有计数的复测见下文。不能证明第一次请求是否到达上游。
4. Phase 3 实际下载模板和示例，完成工作簿上传、分片、读取、复检和写入。DOM 记录到正在生成文件、正在上传、正在读取工作簿并生成预览、正在复检所选条目和正在写入。阅读文档 ZIP 为 3,282,441 字节，6 个文件项。版本包为 8,716,829 字节，42 个文件项。两份均解包成功，显示两轮生成和下载进度。原课版本包回传预览 HTTP 201，观察到上传及校验。未将版本包写回现有编辑区。
5. Phase 4 真正下载的模板和示例中 Professor Q&A 可见列只有 Student question、Professor answer、Similar Questions (optional)。筛选并导出本轮的 3 条数据得到 16,288 字节工作簿，使用 xlsx 回读 D/E 隐藏状态均为 true。将文件重新上传，问答、公式、表格三条均显示“无变化”，0 冲突、0 待修正。关闭预览后 cancel 返回 201。
6. Phase 5 在导入预览展开 D2，修复、恢复、再修复、重新检查，确认原文 `$$x^2$$` 转为 `x^2`。复检 PATCH 200，三条同时导入 POST 201。回读数据库和下载件均为修正值。问答正文同时保留公式和表格对应的两个 refobj ID。
7. Phase 6 导入后刷新，表格显示引用来源。通过浏览器粘贴矩形，新增及删除行列，更新第 02 期 Hawks 从 3 到 8。保存 PATCH 200，刷新后再次读取界面和数据库，修订号 2。01、02、0、70%、空值、中文竖线和行内数学均有保留。下载再解析得到 8。
8. 在批量管理预览核对四个唯一测试名称，再通过正常 UI 软删除本次条目。查询有效记录，测试标记剩余 0，原课程 currentReleaseId 与 editingReleaseId 均保持原值。会保留系统正常产生的审计、软删除和登录记录。

证据目录为工作区根目录下的 `work/knowledge-accept-4-6-1224/`。布局前后见 R05-table.png 与 fixed-R05-390.png。真实后台截图和下载的合成样本位于 local-results，包含 A03-linked.png、A03-unlinked.png、F01-review.png、R02-reload.png、X01-roundtrip.png、template.xlsx、example.xlsx、data.xlsx。两份课程 ZIP 仅在临时浏览器内校验。

## 限速传输补测

用已下载示例构造 5,308,021 字节的工作簿，额外字节不参与表格解析。使用 Chromium 的网络限速功能将上传限为每秒 1 MiB。看到 10% 时点击取消，cancel 返回 201，进度条消失。再以每秒 2 MiB 重传，分片 0 和 1 均返回 200，finish 返回 201，预览出现且无进度条残留。关闭预览后 cancel 返回 201。未导入这些示例。见 P02-progress.png 和 P06-retry.png。此操作验证人为取消和重新上传。故障分片自动重试、没有 Content-Length、权限失效等仍以分层用例为据。

## 学生入口与权限

浏览器使用独立上下文访问本机 Portal 的 127.0.0.1:3011。localhost 按本机配置指向后台，两个入口分别验证。Google 按钮走项目本机 DEV 社交登录分支，GET /api/auth/google 307，GET /api/auth/me 200。登录的是本机 Google Learner，未使用真实 Google 账户。参见 Portal 的 `app/api/auth/google/route.ts:18` 和 `services/adminHost.ts:47`。

目录中有两门相近名称的课。先查看 modeling-life，随后由商品课程表核对 SCI001 对应 modeling-life-2，再进入正确的课程。两次预览均按页面选择 Text Mode，学习模式保存 PUT 200，可能保留学习偏好和访问记录。SCI001 详情返回 200，Lesson 1 进入 public-lesson，Ask AI Tutor、Check your understanding 和 Explore further 三个按钮的 disabled 都为 true。见 Portal-SCI001.png。没有更改付费权限、课程配置或已有学生答卷。

## 复用 VS Code 启动的 local 服务

用户提供学生邮箱登录方式后，再次使用 Playwright 在独立浏览器会话中实测。直接复用用户的 3014 Portal、5250 Backoffice Vite 和 3038 NestJS。前一轮验证用本机临时构建，Portal 端口为 3011。两个阶段都在本机，DEV 是界面显示的运行标识，未连接云端 DEV 站点。第二轮未再访问外部模型。

- 在 3014 打开英文登录页，输入邮箱，检查邮箱后进入密码页，提交密码。POST /api/auth/login 和 GET /api/auth/me 均为 200。首页点带星号的 *Modeling life，/api/portal/courses/modeling-life-2 返回 200。课程详情仅有 Preview。
- 点击账号菜单的 My Learning，GET /api/my-learning/overview 返回 200。两张同名课程卡均为 Previewing。核对 SCI001 对应的带星号课程，点击 Continue preview，进入 /en-GB/portal/courses/modeling-life-2/public-lesson。Ask AI Tutor、Check your understanding、Explore further 均可见且 disabled 为 true。未发起 Assessment 请求，未提交新答卷，未修改权限或订阅。见 Local-SCI001-access.png 和 Local-SCI001-preview.png。
- 在 5250 的中文后台使用原 admin 登录，POST /api/auth/sign-in 返回 200。打开知识库、教学条目和导入弹窗，SCI001 教学条目读取 200，核对定义、误解、教授问答、图片引用、公式引用、推荐书目及表格引用七种入口。见 Admin-5250.png。此轮只核对入口，未再次写入条目。
- 脚本为 learner-browser.cjs、local-vscode-admin.cjs，使用自适应护栏，凭据由交互输入提供。验收浏览器已关闭。临时 3011 和本轮自启的 3038 进程已停止，用户自行启动的三个服务保持运行。

以上为首次权限核查，后续正式学习结果见文首复测记录。

## 已发布单测试及实模边界

本机 `Backoffice-dev/server` 执行 `node ../../work/knowledge-accept-4-6-1224/local-binding.cjs`。脚本仅允许回环地址，使用 Prisma 从 SCI001 的 liveVersionId 读取真实发布快照，调用 ApplicationAssessmentService.step 的准备阶段，未调用模型。共核对 2 个课时，各含一个英文测试。来源见 `server/src/ai/application-reference.ts:145` 和 `server/src/ks/contract/application-plan.ts:266`。

| 课时 | 参考答案 | 评分依据 | 核对结果 |
|---|---|---|---|
| SCI001-L01 | 2,906 字符 | 专用标准 684 字符，c1–c4 | 省略身份与 default 的参考答案和维度相同 |
| SCI001-L02 | 1,311 字符 | 无专用标准，按既有规则使用 d1–d4 | 省略身份与 default 的参考答案和维度相同 |

逐题比对参考答案全文和当前发布快照，核对知识库发布指针。将两道题的课时交叉替换以及指定不存在的测试 ID 时，均收到 ASSESSMENT_SOURCE_CHANGED。两个课时的绑定不同。L02 的通用评分维度不能当成教师已填写的标准。本机检查通过不代表所有未来题目或模型评分保证准确。

最初的联网复测因外发目的地和内容授权不足被自动审批拒绝。用户一度限定本机，后允许最多 20 条。复测登录输入被自动审批按先前限制拒绝后，结束该进程，没有发出新请求。用户明确确认覆盖旧限制、允许指定课程内容和合成输入发往 OpenRouter 后，用 `model-local.cjs` 运行以下两次检查。这个独立进程把外部模型请求限制到 OpenRouter 的 chat/completions 和 embeddings 两个地址，同步累计请求，包含应用重试。浏览器仍只访问本机。

1. 后台 AI 导师选择 SCI001 已上线版本、苏格拉底。输入 7 只鹰、3 只鸽子的合成问题。4 次 Google Gemini 3.5 Flash 和 1 次 text-embedding-3-small 均返回 403。后台 chat-stream 返回 502，界面显示上游 403、回答未完成，见 Tutor-upstream.png。
2. 测评服务使用同一真实 L01 来源和合成误解作答，检查 70% 胜率等同于种群占比的说法。准备阶段通过，评分第一次请求返回 HTTP 403，OpenRouter 返回 “This model is not available in your region.”。服务返回 provider_403 和 stop，没有生成报告。未继续请求、切换模型或修改配置。仅对读到错误正文的该次请求确认地区限制。
3. 上述首次有计数复测使用 6 条，记录为 local-results/requests-count.txt。此前有一次浏览器 502，未记录底层请求数量或上游送达情况，不能把它当成只有一次底层调用。未把任何真实账号、密码或学生对话作为模型输入。当时未验证模型对 70% 的上下文判断、学生提交、报告持久化和 Tutor 恢复。

## 执行和回查依据

- 本机 Windows 用 `guard.py run` 串行启动 Node 和子进程。先前热编译、两端服务与 Chromium 合并运行曾达到 3,076.72 MiB，护栏中止。随后分开编译并加载构建产物，双端网页测试的护栏峰值为 1,317.90 MiB。未修改护栏、项目配置和依赖。
- 在 Backoffice-dev/client 运行 `node --v8-pool-size=1 node_modules/vite/bin/vite.js build --outDir ../../work/knowledge-accept-4-6-1224/local-ui --minify false`。启动真实后台使用工作区验收脚本 local-admin.cjs、live.cjs。后者将浏览器和服务网络限制在本机，用于上传限速和学生登录。
- 在工作区运行已有的 `node portal-build-local.cjs`，依次执行 ESLint、Next compile、`tsc --noEmit --incremental false`、Next generate。ESLint 为 0 错误和 13 条 img 警告，类型检查通过，静态页 191/191。另有 portal-design.css 原有的两处 autoprefixer 警告，未改动该文件。
- 样式验证用 `node work/knowledge-accept-4-6-1224/portal.cjs --r06`。检查 `git -C LearningGuidePortal-dev diff --check -- app/styles.css` 通过。
- 各阶段完整分层测试名称和命令保存在首轮记录，本轮没有重新统计成真实网页用例。

## 本机实测与分层回归的差异

| 范围 | 本次证据 | 仍未在真实业务环境完整复现 |
|---|---|---|
| A01–A10 单测试及兼容 | 真实编辑区关联、解除和持久化。预留多测试只在知识库适配层 | 未在原课切换发布指针或发布临时误解卡。多测试按手册仅使用合成输入 |
| T01–T09 上下文教学 | 后台首次 502，L02 合成作答的误解识别、恢复原追问、纠错与刷新均已实测 | 不把单个回答或模拟语义结果外推为全部场景命中率 |
| P01–P07 传输 | 实际 Excel、两份 ZIP 及限速取消重传 | 图片、课件、异常网络等全入口矩阵见分层测试。没有对真实课执行失败注入及发布包应用 |
| X01–X05 教学 Excel | 模板、示例、导出和回传均有文件证据 | 未在第二门真实课程写入及验证用途 |
| F01–F07 公式 | 规则修复、恢复、复检、导入和导出，未使用 AI 修复 | 未发布修正样本并对照真实历史报告 |
| R01–R07 表格 | 矩形粘贴、修改、回读、导出，R06 单独进行浏览器布局复测 | 未在真实课做跨课迁移及两版学生历史回看 |
| E01–E04 综合 | 本机登录、课程、权限、传输、L02 提交、评分、教学恢复、纠错与报告回读 | 未在真实学生环境按三种关联分别重新评估。未用测试内容切换现有发布版本 |

按手册统计，Phase 1–6 各有 10、9、7、5、7、7 项，加综合验收 4 项共 49 项。分层回归对齐 49 项，未对齐 0 项，100%。若单独要求所有适用场景在真实网页与持久层走通，六个阶段均有保留项，整阶段完整验收为 0/6。此数字不表示 49 项测试失败。没有提交、推送、触发 CI 或部署。
