# Phase 1 单测试兼容与验证记录

本轮按[实施手册第 1 章](Knowledge_Assessment_Implementation_Manual.zh-CN.md)执行。当前每个 Lesson 只有一个测试。调整仅涉及 Backoffice 项目的 AI Tutor 和知识库。课程管理、数据库、课程文件格式、Portal 页面、学生作答记录和评分规则保持本轮开始时的状态。未发布、未迁移数据。

## 本轮使用说明

1. 使用已经有单个启用应用测试的已发布 Lesson。知识库无需再创建测试，也无需手填 ID。
2. 编辑误解卡，可保留原关联、解除关联或完全不选。未关联时 Tutor 仍可依据学生的回答召回教学内容。遇到旧关联有歧义时，先核对课程、课时和题干，不任意关联到第一条。
3. 按当前入口提交作答，查看报告并进入 Tutor。核对所用参考答案与标准是否属于原课时。补答后重新查看原报告，确认原始回答和评分不变。
4. 有条件时用第二个 Lesson 的单测试作对照。不要求在同一个 Lesson 创建第二个测试。

## 本轮本地验证

下列检查均经现有 Windows 3 GiB 护栏串行执行。服务端按改动行核查 ESLint，未自动整理整份共享文件。示例参数省略护栏前缀，实际运行方式见手册第 7 章。

| 检查 | 结果 |
|---|---|
| ESLint Node API、客户端 `oxlint --threads=1` | 服务端 14 个涉及文件本轮变更行 0 项，其余行有 15 项提示。客户端检查通过 |
| `tsc --noEmit -p tsconfig.json`、`tsc --noEmit -p tsconfig.app.json` | 服务端与客户端通过。扩展用例后服务端降低 Node 堆上限至 1536 MiB 复验通过 |
| `node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --runTestsByPath <文件>` | 10 套共 243 项通过，含单测试读取、评分、Tutor、知识库关联编译及版本包迁移 |
| `node --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1 <文件>` | 知识库编辑回归 21 项，国际化检查 9 项，均通过 |
| 单测试专项 | 两条用例覆盖省略身份和 `default`。扩展至实际知识库读取逻辑、模拟发布快照、同步和分步评分、v4 报告、Tutor 首轮及原报告不变。服务端单文件复跑 77 项通过，已计入 243 项 |
| Portal 原有测试 | `node --import tsx --require ./scripts/register-tsconfig-paths.cjs --test --test-concurrency=1 <文件>` 分别运行 `tests/unit/application-assessment-worker.test.ts` 和 `tests/unit/application-assessment-api.test.ts`。4 项通过，覆盖提交、重试、发布切换、结果保存和 Tutor。仅使用隔离测试环境 |

本轮合计 277 项，使用本地测试数据和模型替身。未来多 Assessment 的身份分流只通过模拟输入验证。未以此推断生产课程、真实模型或完整浏览器链路已验收。未改动 Portal。主验收场景为每个 Lesson 一个测试，当前手册的 A01–A10 与文末旧编号分别统计。

## 本轮改动文件

以下路径相对 `Backoffice-dev`。工作区原有其他修改保持原样，此清单只代表本轮涉及的文件。

- `client/src/api/teachingCards.ts`
- `client/src/backoffice/messages/en-GB.json`
- `client/src/backoffice/messages/zh-CN.json`
- `client/src/components/knowledge/CourseApplicationLinks.tsx`
- `client/src/components/knowledge/TeachingCardsPanel.tsx`
- `client/tests/knowledge-editor-regressions.test.tsx`
- `docs/AI_tutor/Knowledge_Assessment_Implementation_Manual.zh-CN.md`
- `docs/AI_tutor/Knowledge_Assessment_Phase1_Verification.zh-CN.md`
- `server/src/ai/application-assessment.service.spec.ts`
- `server/src/ai/application-assessment.service.ts`
- `server/src/ai/application-reference.ts`
- `server/src/ai/tutor/application-candidates.ts`
- `server/src/ai/tutor/application-dialogue.spec.ts`
- `server/src/ks/contract/application-link.ts`
- `server/src/ks/contract/socratic-package.spec.ts`
- `server/src/ks/prisma-knowledge.client.ts`
- `server/src/ks/published-assessments.spec.ts`
- `server/src/ks/published-assessments.ts`
- `server/src/releases/release-package.spec.ts`
- `server/src/releases/release-package.ts`
- `server/src/releases/release-packages.service.ts`
- `server/src/releases/teaching-cards.service.ts`

---

## 附录　原 Phase 1 逐题评分历史记录

**下文仅存档。** 以下内容对应旧方案及旧版 A01–A09。默认标准继承、课程管理多题编辑和 Portal 改造均不属于本轮操作。旧记录的测试数量、文件清单及编号不计入本轮验收。B 代表 Backoffice-dev，P 代表 LearningGuidePortal-dev。

### 课程专家如何使用

1. 进入课程编辑的应用测试区域，先选定课时和内容语言。设置测试默认评分标准，每个非空行代表一个评分维度。最多 100 项。
2. 继承默认标准的题目可直接预览生效内容。取消“使用本测试默认标准”后，编辑本题专属标准。此时必须填写内容。重新勾选后保存，会清除该题覆盖。两级都没配置时继续使用通用评分，后台明确提示。
3. 调整顺序后保存。题目 ID 随题移动。对已保存且已启用的应用测试，使用“下载已保存的应用题（Excel）”获取当前课时和语言的文件。未保存编辑不会写进文件。
4. 修改下载的工作簿后导回同一课程、课时和语言。更新现有启用测试时保留原有整组 ID，增删题目用编辑器。新建使用空白模板，多题逐行填写顺序，未填 ID 时由系统分配。导入后检查题目、答案和继承预览，再按原流程发布。教学条目 Excel 不在本次改动范围。

| Excel 列 | 如何填写 |
| --- | --- |
| Course ID、Lesson ID、Content language | 保留下载的值。最后一列仅随已保存的工作簿导出 |
| Type、Question、Reference answer | Application、题干、参考答案。同题干允许不同 ID |
| Question ID、Question order | 已有题 ID 不变。顺序为不重复的正整数，按从小到大排序 |
| Assessment criteria | 测试共用标准，同组非空值必须相同。导入留空保留已有默认值，清空默认值请用编辑器 |
| Use default、Question criteria | Yes 或“是”时本题标准留空。No 或“否”时填写本题标准。旧表两列均缺时保留同 ID 原有覆盖 |

### 评分和兼容范围

- B 的 `server/src/ai/application-reference.ts:148` 先用课程、已发布版本、课时、内容语言及测试身份取数据，再按题 ID 唯一定位，复核题干。新绑定包含版本、测试、题目、答案和生效标准等信息。多题缺 ID 或不唯一时停止，禁止按题干猜测。
- P 的 `services/applicationAssessmentService.ts:79` 由服务端指定当前测试身份 `default`。旧记录继续按原绑定格式验证。同步评分核验参考答案、绑定和维度顺序。异步任务在 `services/applicationAssessmentWorker.ts:128` 核对原来源与后续回包，Tutor 在 `services/applicationTutorService.ts:53` 核对原评估。
- 一课多卷仅预留身份和唯一选择逻辑。现有记录、队列和会话仍使用单份测试的存储键。启用多卷前需同步扩展唯一约束、选择界面、发布投影、完成统计及历史键。未修改数据库结构。
- 联调时先使用支持新增字段的 Backoffice，再接入新版 Portal。回退时保留能读取新版绑定的服务，避免把新版进行中的评估交给旧 Worker。未执行部署。

### 对照手册的验收证据

| 编号 | 本地已验证范围 |
| --- | --- |
| A01 | B 以同题干 70% 和 30% 校验两题的准备结果，重排后检查 B 题的同步和分批模型请求，核对 30% 和三行标准。模型为测试替身 |
| A02 | 修改默认标准会更改继承题的绑定，覆盖题绑定不变。单改覆盖会改变发布内容指纹并使原绑定失效 |
| A03 | 验证旧编辑器缺字段时保留覆盖、显式恢复继承、旧记录读取、旧知识库题目路径和未配置标准的兼容 |
| A04 | 模拟发布切换和语言变化，旧任务按原版本完成，Tutor 使用原版本，旧页面的新提交被拒绝 |
| A05 | 验证缺失或错误题 ID、无效选择、错误绑定。同步和异步均拒写伪造结果，既有提交结果保留 |
| A06 | 同一事件重放、逐题存储、切题恢复、失败重试已有回归。未做真实进程重启及多实例并发故障演练 |
| A07 | 已保存 XLSX 导出再导入、错语言拒绝、旧表冲突行、ZIP 快照导出和 manifest 回读、发布投影及内容指纹均有测试 |
| A08 | 模拟两个测试复用题 ID，验证按测试选择和歧义拒绝。未开放创建第二份测试 |
| A09 | 校验答题前接口返回无参考答案、已完成结果按原版本恢复。未抓取真实课程的完整网络流量 |

此处没有使用课程专家核准的期望清单对真实发布版本逐题核对，也没有调用真实评分模型。绑定率和模型评分质量均不能由测试数量推算。生产数据验收按手册第 1.4 节另行记录分母、漏题、重复和拒绝结果。

### 本地复核

均通过 Windows 3 GiB 内存护栏串行运行。下列为护栏内的检查内容，测试按文件或小批次执行。没有安装依赖、修改配置、提交、推送或部署。

| 范围 | 操作与结果 |
| --- | --- |
| B 服务端 | ESLint Node API 对 21 个涉及文件检查，按本次改动行筛选为 0 项。其他行仍报告 790 项，未做全文件格式化。执行 `tsc --noEmit -p tsconfig.json` 通过 |
| B 客户端 | 对改动源码和测试运行 oxlint，通过。`tsc --noEmit -p tsconfig.app.json` 通过 |
| P | 变更文件 ESLint 和 `tsc --noEmit -p tsconfig.io.json` 通过。默认 `tsc --noEmit -p tsconfig.json` 报 12 条 TS2307，涉及旧演示页 modeling-life-demo 及 study 路由。TypeScript API 在内存中仅跳过 .next-e2e-sg、.next-ui-check 各自的两个失效 page.ts 和一个 validator.ts，余下 1,860 文件为 0 错误。未修改项目配置或移除生成文件 |
| B 服务端测试 | `node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --runTestsByPath <测试文件>`，13 套共 275 项 |
| B 客户端 | `node --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1 <测试文件>`，28 项。另用 `node --test --test-concurrency=1 e2e/application-multi.e2e.test.mjs` 跑 Chromium 1 项。临时 Vite 已关闭 |
| P 测试 | `node --import tsx --require ./scripts/register-tsconfig-paths.cjs --test --test-concurrency=1 <测试文件>`，8 项，含切题及双语报告 Chromium 测试 |
| 差异 | 两个仓库对应文件执行 `git diff --check`，无空白错误。工作区原有的其他修改保留，未纳入本次文件清单 |

#### 测试文件

**B/server**

- `src/ai/application-assessment.service.spec.ts`
- `src/commerce-courses/application-questions.spec.ts`
- `src/commerce-courses/understanding-import.spec.ts`
- `src/commerce-courses/excel-package.spec.ts`
- `src/commerce-courses/published-applications.spec.ts`
- `src/commerce-courses/content-hash.spec.ts`
- `src/commerce-courses/exporter.spec.ts`
- `src/contracts/application-assessment.spec.ts`
- `src/ks/contract/application-plan.spec.ts`
- `src/commerce-courses/portal-projection.service.spec.ts`
- `src/commerce-courses/snapshot-completeness.spec.ts`
- `src/commerce-courses/package-validate.spec.ts`
- `src/commerce-courses/completeness.spec.ts`

**B/client**

- `tests/imported-question-draft.test.ts`
- `tests/ui-state-regressions.test.tsx`
- `tests/i18n-guard.test.ts`
- `tests/course-preview-issues.test.tsx`
- `e2e/application-multi.e2e.test.mjs`

**P**

- `tests/unit/application-assessment-worker.test.ts`
- `tests/unit/application-multiple-questions.test.ts`
- `tests/unit/application-assessment-api.test.ts`
- `tests/unit/application-question-switch.test.ts`
- `tests/unit/application-assessment-page.test.ts`

### 本次改动文件

同一文件可能有其他在先改动。下列路径指本次涉及的文件，不能据此直接整文件提交。

**Backoffice-dev**

- `client/e2e/application-multi.e2e.test.mjs`
- `client/src/backoffice/contracts/course.ts`
- `client/src/backoffice/messages/en-GB.json`
- `client/src/backoffice/messages/zh-CN.json`
- `client/src/backoffice/pages/course-editor/UnderstandingPanel.tsx`
- `client/src/backoffice/pages/course-editor/drafts/understandingDraft.ts`
- `client/tests/imported-question-draft.test.ts`
- `client/tests/ui-state-regressions.test.tsx`
- `docs/AI_tutor/Knowledge_Assessment_Phase1_Verification.zh-CN.md`
- `server/src/ai/application-assessment.service.spec.ts`
- `server/src/ai/application-assessment.service.ts`
- `server/src/ai/application-reference.ts`
- `server/src/ai/dto/application-assessment.dto.ts`
- `server/src/commerce-courses/application-questions.spec.ts`
- `server/src/commerce-courses/application-questions.ts`
- `server/src/commerce-courses/commerce-courses.controller.ts`
- `server/src/commerce-courses/completeness.ts`
- `server/src/commerce-courses/content-hash.spec.ts`
- `server/src/commerce-courses/contracts/manifest.ts`
- `server/src/commerce-courses/course-authoring.service.ts`
- `server/src/commerce-courses/excel-package.spec.ts`
- `server/src/commerce-courses/excel-package.ts`
- `server/src/commerce-courses/package-validate.ts`
- `server/src/commerce-courses/published-applications.ts`
- `server/src/commerce-courses/snapshot.ts`
- `server/src/commerce-courses/understanding-import.spec.ts`
- `server/src/commerce-courses/version-snapshot.ts`
- `server/src/contracts/application-assessment.ts`
- `server/src/ks/contract/knowledge-client.ts`
- `server/src/ks/prisma-knowledge.client.ts`

**LearningGuidePortal-dev**

- `contracts/application-assessment.ts`
- `contracts/lesson-assessment.ts`
- `docs/phase1/api-contracts.md`
- `docs/phase1/requirements-map.md`
- `services/applicationAssessmentService.ts`
- `services/applicationAssessmentWorker.ts`
- `services/applicationTutorService.ts`
- `tests/unit/application-assessment-worker.test.ts`
