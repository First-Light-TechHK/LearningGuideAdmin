# 知识库与 AI Tutor · Phase 1–6 本地验收记录

2026-12-24。按[实施手册](Knowledge_Assessment_Implementation_Manual.zh-CN.md)的 49 个编号统计。跨层组合用例必须同时满足各项条件。以下“通过”限定于指定本地环境，缺证据项不折算为通过。工作树基线为 Backoffice-dev 2c42874、LearningGuidePortal-dev 5e5849a8。未使用管理员账号、真实学生数据、线上存储或真实模型，未发布。本次只改 Backoffice 的知识库和 AI Tutor，课程管理、Portal 业务代码、数据库结构和评分规则未改。

**首轮记录**。当时 49 项中有 48 项对齐，R06 部分对齐。下表保留当时结果。后续按用户授权仅修改 Portal 的 AI Tutor 表格样式，R06 在四种宽度下复测通过。合并分层验证为 49/49。另见[本机 DEV 网页验收记录](Knowledge_Assessment_Local_DEV_20261224.zh-CN.md)，真实环境覆盖范围单列。

## 操作与预期

1. 进入知识库 → 教学条目 → 误解卡。先不选 Assessment，保存后选上当前 Lesson 的唯一测试，重开后解除关联。核对选择项未泄露参考答案。使用同一作答分别走无关联、正确和干扰关联，确认评分维度、排序和内容一致。学生暂停后输入 `continue` 须恢复原追问。修正答案时对照原报告。
2. 下载教授问答模板、示例和选中项。在 Excel 查看问题、教授回答、相似问题三列。用表头筛选器按整行排序，原课回导再跨课预览。专用追问不进入 Lecture。隐藏用途和来源列随行移动，单独移动可见区造成身份冲突时，核对行错误再决定如何修改。保留原文件。
3. 打开公式引用或在 Excel 预览中展开公式行。用 `$$x^2$$` 点“修复可确定项”，检查前后内容，恢复原文，再手动修改、重新检查并选择导入。用缺括号、歧义负号和两个表达式核对保护。对象跨行或同格多个对象必须回原文件处理。修正只对当前会话生效，确认后才写入，过期版本需重新预览。
4. 新建 Table 引用，粘贴包含行名的矩形数据，调整行列，保存重开。Excel 使用 Table References 工作表，每块以 A 列 Table start 和 Table end 分隔，按示例填写编号、名称、说明、表头和各行。首列作行名，01、02 应以文本保存。避免合并格和计算公式。单表暂定上限 200 行、32 列、3,200 个数据格、序列化后 64,000 字符，每格最多 1,000 字符。受多个上限共同约束，未做大规模容量测试。
5. 修改引用前展开影响清单。确认更新后导出单项或选择误解卡及关联项，重新导入并检查引用。学生在已可查看教学内容的会话中询问“第 02 期有多少只 Hawk？”，应读到 3。第 03 期未提供时应澄清。切换版本后重查历史会话。查表仅覆盖能定位表、行、列的请求，不承担自由文本的任意推算。
6. 文件传输分别检查上传、解析、等待确认、应用和失败重试。字节数未知时不显示虚构的百分比。知识库包中无法定位的人工关联应保留核对提示，不能只看传输结束。

## 证据边界

- 管理端加载本机 Vite 和真实 React 页面。Playwright 操作控件、选择文件、等待状态、检查下载内容和重开结果。限速分片和流式下载使用本机 HTTP。大部分业务接口使用路由夹具。混合 Excel 用例使用真正的上传会话、解析、复检、应用和导出服务，Prisma 与文件暂存使用内存替身，最后导出由测试直接调用服务。另有下载按钮测试。
- 学生端独立页面加载现有 ApplicationTestDialog、报告和 ApplicationTutor 组件。评估演示使用课程版本 v1、Lesson lesson、单测试旧身份、知识库 live、英文、eval-none / eval-win / eval-other。浏览器拦截请求后调用 ApplicationAssessmentService.step 和 tutor，固定评分输出，逐次对比完整 feedback 和可见表格。T01–T06 使用 v1、l1、eval、英文内容与中文界面，调用 applicationDialogue，按用例模拟语义判断。断言结果包括学生依据、待答问题和状态，不能据此推算真实模型命中率。
- 学生端脚本和截图保存在工作区根目录 `work/knowledge-accept-4-6-1224/`，包括 assessment.cjs、portal.cjs、E01-*.png、T01–T06、R05。仅用于本地复核。此前独立实模样本及限制见 [Phase 2 记录](Knowledge_Assessment_Phase2_Verification.zh-CN.md#开发环境实模抽测)。

## 分项核对

| 编号 | 本地结论 | 核对内容与依据 |
|---|---|---|
| A01、A02、A03 | 通过 | application-assessment.service.spec.ts、socratic-package.spec.ts 与 E01 分层验证省略身份和 default、关联编译、无关联及干扰关联下评分不变。knowledge-editor.e2e.test.mjs:868 点击新建、关联、移除和未来双 ID。 |
| A04、A06、A10 | 通过 | phase-one-compatibility.spec.ts:42 依次读两个 Lesson、按 ID 读取同题干不同测试、交换顺序、伪造身份和跨语言复用旧绑定。恢复原绑定后数据相同。 |
| A05 | 通过 | Portal Worker 在换版和重试后核对快照，API 测试覆盖提交及结果读取。 |
| A07、A08、A09 | 通过 | published-assessments、release-package、knowledge-migration 及应用服务用例覆盖旧内容、绑定迁移、歧义及公开数据边界。 |
| T01–T06 | 通过 | portal.cjs 在六种题目和前文下实际发送。换算通过、前轮推理保留、缺方法才追问、复用明确因果主张、剩余部分需互补、否定不确认误解。T06 的模拟措辞不参与自然度评价。 |
| T07 | 通过 | contextual-answer.spec.ts:330 三类关联 × 三种中英文表述，每组 100 张干扰卡。目标进入候选，模拟判断后核对证据。评分输入另比对。 |
| T08、T09 | 通过 | assessment-socratic、application-assessment.service 用例覆盖换语言、切题、跨 Lesson 状态隔离。E01 三次暂停后用 continue 得到同一原问题。多语言和跨课时切换分场景验证。 |
| P01–P03 | 通过 | 知识页文档、两处图片、HTML/ZIP 课件、Excel、知识包和模板入口。限速、重试、无长度下载采用本机 HTTP。示例等部分入口通过组件事件检查。详见 [Phase 3 记录](Knowledge_Assessment_Phase3_Verification.zh-CN.md)。 |
| P04、P05、P07 | 通过 | knowledge-package-progress.e2e.test.mjs 浏览器验证上传后等待确认，应用失败保留原文件及待核对卡，双文件仅重取失败件并逐字节检查。 |
| P06 | 通过 | Chromium 取消上传、组件关闭后忽略迟到响应。传输测试另测断流、权限和切课。 |
| X01–X04 | 通过 | teaching-purpose.spec.ts:69、teaching-misunderstandings.spec.ts:301。隐藏列随整行排序，单独错移内容被拒，跨课重新分配 ID。旧中文、英文用途列可读，冲突定位到单元格。 |
| X05 | 通过 | teaching-misunderstandings.spec.ts:266 反序处理已关联与未关联卡，不凭空新增或移除关联。ZIP 映射另用 release-package 和 knowledge-migration 验证。 |
| F01、F02、F06 | 通过 | knowledge-formula-repair.test.tsx 验证幂等、旧矩阵、负号等歧义保护、撤销、手改即时反馈和零网络调用。网页另测原文对照和重检。 |
| F03、F05 | 通过 | teaching-workbook-upload.spec.ts:187、276、414。原生对象移行、重复和冲突不能误填。相同版本并发重检只有一方成功，旧提交无效。 |
| F04、F07 | 通过 | teaching-workbook-upload.spec.ts:414 与 history.cjs 结合。问答和关联测试的误解卡均引用 F1。在线将 x² 改成 x³ 后应用、编译、再导出回读。学生端 DOM 检查公式底数和上标依次为 x²、x³、x²。原评估对象、作答、课程来源、会话状态和旧版快照未变。 |
| R01–R03 | 通过 | teaching-table-sheet.spec.ts:23。三块不同宽度，0、空值、文本前导零、百分数、数学表达式及竖线回读。错误位置不影响下块。引用行计划另核对重复编号。 |
| R04 | 通过 | teaching-cards.deletion.spec.ts 的 R04 用例和 knowledge-editor.e2e.test.mjs:1007。服务预览列出四个来源，未写入。浏览器独立检查展示、粘贴、调整和重开。未发布草稿与学生读取的快照分开。 |
| R05、R07 | 通过 | table-answer、assessment-socratic.spec.ts:204 实测旧 → 新 → 旧为 3 → 8 → 3。查表不触发判分或模型。手机页面验证第 02 期有值、第 03 期缺失时澄清。 |
| R06 | 部分 | 表格与关联项 Excel、ZIP 迁移、引用重绑和移动端滚动有证据。四列表格在两种视口完整显示。19 列在 390 px 视口可横向滚动，长英文表头逐字母折行。Portal 样式未改。 |
| E01、E04 | 通过 | assessment.cjs 分别提交 70%，打开双维度报告，暂停、恢复、改答 30%，报告内容逐次不变。A10 模拟多测试后换回单测试，身份及关联不变。 |
| E02 | 通过 | 在同一组本地内存课程上，按 V1 评估 → 修改 F1 与 T1 → 编译 V2 → Excel 与 ZIP 分别回导原课及另一课 → 新评估 → 对照两版执行。专用问答仍排除在 Lecture 外，Excel 跨课提示复核且不代填，ZIP 唯一匹配时重绑。详见下方。 |
| E03 | 通过 | 限速、取消、旧预览、解析错误、Worker 重试和切课按入口注入。用新版生成器生成 final 下的三份文件，在本机独立 Excel 实例开启警告、只读打开，均无需处理修复对话框，Saved 为真。导出件 D/E 已隐藏，模板和示例无用途列。示例和导出件 A7/B7/B15 分别为 02、3、70%，公式页对象计数为 2 和 1。 |

## 组合用例如何复核

在 Backoffice-dev/client 经护栏以 Node 运行 `--max-old-space-size=490 --v8-pool-size=1 ../../work/knowledge-accept-4-6-1224/assessment.cjs --versions`。history.cjs 通过业务服务处理工作簿和压缩包。数据在此进程内创建并销毁。编译调用 mergeApprovedCards、rebuild 和 compileTeachingPublication，无真实发布操作。

- 在 eval-win 评分和学生纠正后保存报告、作答、题干、评分标准及会话的副本。修正 F1 并将 T1 第 02 期由 3 改为 8。新评估 eval-v2 只切换知识库版本，课程仍为 v1。比较新旧评估的 feedback 并重新检查原副本。
- 按 live、v2、live 三次调用真实 Tutor 服务查表，使用构造的已讲解状态，返回 3、8、3。公式由真实引用渲染函数生成，在同一个浏览器预览中依次注入两个版本的展示结果以便对照，并检查 KaTeX 的 HTML 上标。对应截图为 F04-old、F04-new、F04-restored。这里验证了版本解析与渲染，页面没有提供学生主动切换历史版本的功能。
- R06 可用同目录 portal.cjs 重现。在两种视口对比 R06-mobile-table.png 和 R06-desktop-table.png。R05-table.png 为额外的 19 列样本。现有 `LearningGuidePortal-dev/app/styles.css:310` 允许任意断词，`:323` 允许横向滚动。在保留单张表与学生端代码不变的范围内，超宽表仍有窄列断字问题。

## 本轮主要改动

| 范围 | 位置（相对 Backoffice-dev） | 变更原因和效果 |
|---|---|---|
| 暂停与继续 | server/src/ai/tutor/assessment-socratic.ts:500 | 网页复现 continue 被当成作答，仅对已经暂停的会话识别该指令。 |
| 问答用途 | server/src/releases/teaching-import-files.ts:197、teaching-misunderstandings.ts:94、teaching-sheet-rows.ts、teaching-cards.service.ts | 单独与联合导出共用来源信息。问答用途与误解卡关联独立，兼容旧表。 |
| 公式和导入会话 | client/src/components/knowledge/formulaRepair.ts:3、FormulaReview.tsx:6、TeachingCardsPanel.tsx:774、TeachingSheetImportModal.tsx:351、client/src/api/teachingCards.ts、server/src/releases/releases.controller.ts:425、teaching-workbook-upload.service.ts:327 | 修正前后可见。服务端校验会话、版本、编号及原文摘要，重新计算选择和依赖。 |
| 表格与引用 | client/src/components/knowledge/ReferenceTableEditor.tsx:8、referenceTable.ts、CourseReferencePicker.tsx、KnowledgeMarkdown.tsx、markdownWidgets.ts、client/src/backoffice/messages 下的中英文文件 | 支持编辑、预览、影响清单和选择器。 |
| 表格传输及教学 | server/src/ks/contract/reference-table.ts:3、teaching-references.ts，server/src/releases/teaching-table-sheet.ts:64、release-package.ts，server/src/ai/tutor/table-answer.ts:21、lecture-references.ts:9、assessment-socratic.ts:599、server/src/ai/ai-chat.service.ts:521 | 在现有引用中保存版本化表格数据。Excel 专用解析器处理多块，跨课迁移重绑引用。已绑定的教学快照决定读到哪一份数据。 |

## 可复测命令和限制

使用手册 7.1 的 Windows 护栏前缀，测试单进程、串行。下列为同一护栏内的 Node 参数。按当前目录分别执行，涉及多个用例时按文件或名称分批。测试文件可通过下方文件名在对应目录定位。

- 服务端 ESLint 检查涉及的源文件及测试，未使用 --fix。业务类型检查 `node_modules/typescript/bin/tsc --noEmit --incremental false -p tsconfig.build.json`。测试文件以 TypeScript API 加载 tsconfig.json，入口仅选本轮涉及的 spec 和仓库声明文件。全量 tsconfig.json 曾在 V8 堆 1,350 MiB 限额下中止，拆分后不代表全库所有测试文件的类型检查。
- 服务端 `--experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --runTestsByPath --silent` 后接 teaching-table-sheet、teaching-workbook-upload、teaching-workbook、teaching-misunderstandings、release-package、knowledge-migration、assessment-socratic、ai-chat.service、phase-one-compatibility、published-assessments、application-assessment.service、application-dialogue、socratic-package、contextual-answer、application-recovery、application-teaching、socratic-dialogue、teaching-purpose、teaching-cards.types、teaching-cards.deletion 对应的 .spec.ts。
- 客户端 `node_modules/oxlint/bin/oxlint --threads=1` 指定改动文件，`node_modules/typescript/bin/tsc --noEmit -p tsconfig.app.json`。组件测试使用 `--experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1`，涵盖 knowledge-formula-repair、knowledge-transfer、knowledge-latex-preview、knowledge-markdown-widgets、i18n-guard、knowledge-create-page、knowledge-editor-regressions、knowledge-release-index、knowledge-teaching-cards。
- 浏览器使用 `--max-old-space-size=384 --v8-pool-size=1 --test-isolation=none --test --test-concurrency=1 --test-name-pattern=<用例名>` 选择 e2e/knowledge-editor.e2e.test.mjs 及 e2e/knowledge-package-progress.e2e.test.mjs 的对应场景。曾有一批触及 3 GiB 护栏，峰值 3,072.59 MiB，按场景拆分并缩小 Chromium 资源占用后重跑。控制台有既有 Ant Design 与 React 版本兼容提示。
- Portal 仅运行现有回归，使用 `--import tsx --require ./scripts/register-tsconfig-paths.cjs --test --test-concurrency=1` 分别指定 tests/unit/application-assessment-worker.test.ts、application-assessment-api.test.ts、application-assessment-page.test.ts。生产数据和远程服务不在这些测试范围内。

## 执行结果

| 验证层 | 结果 |
|---|---|
| Backoffice 服务端 | ESLint、业务类型检查和 9 份改动测试文件的类型检查通过。Jest 20 套，485 项通过。 |
| Backoffice 客户端 | Oxlint 和应用类型检查通过。三批各 44、50、45 项通过，按用例名称去重合计 85 项。 |
| 管理端实际点击 | 16 项 Chromium 场景通过。其中单独两项覆盖包预览失败重试及双 ZIP 部分失败。 |
| Portal 既有测试 | Worker 2 项、API 2 项、本地中英文 Chromium 1 项通过。临时存储的持久化和重试单独验证，网页测试拦截网络。 |
| 学生端补充 | E01 三组分别恢复到 Which individuals remain?。四列示例在 390 px 和 1120 px 视口均完整可读。19 列压力样本滚动区域 269 px，内容宽 482 px，页面宽保持 390 px。 |

### Chromium 用例名称

- phase one creates an unlinked card, links the only test, removes it and distinguishes two future IDs
- actual Excel service corrects and downloads a reviewed workbook through browser clicks
- table editor pastes a rectangle, resizes, saves and reopens on a phone viewport
- a numbered formula can be authored without a teaching evidence card
- misunderstanding import rechecks ambiguous links and requires its selected question
- imports two selected reference sheets through a single Excel upload session
- historical previews resolve the same reference using each release caption
- knowledge transfers show generation and streamed bytes, cancel upload and retry a throttled chunk
- misunderstanding download sends the exact reviewed dependency digest
- right-click image insertion shows the upload limit and renders both images without Enter
- knowledge image transfers retain the previous asset on failure in both reference editors
- knowledge courseware shows processing until the html version can be selected
- knowledge courseware shows processing until the zip version can be selected
- DOCX HTML table and upload preview display loaded images
- P04 P07 package preview waits for confirmation and failed application preserves the file and unresolved cards
- P05 retries only the failed second ZIP and verifies both downloaded bodies
