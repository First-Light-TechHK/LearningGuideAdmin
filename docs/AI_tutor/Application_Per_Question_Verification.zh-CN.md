# 应用测试逐题评分验收记录

本次按原方案第十六章的 15 项需求统计。第十二章的 85 个场景用于追溯，属于 8 组验收证据，不再单独计入总数。范围限于本机及离线验证。真实模型的历史表现单独记录。

## 验收结论

本次改造范围内的本地及离线验收已完成。原方案 15 项，已对齐 15 项，未对齐 0 项，对齐率 100%。已逐项复核第十二章的 85 个场景，包含后续确认的标题栏导出及英文补译。第 11、12、14 项的结论仅涉及评分规则、调用参数、证据和结果处理。真实模型整体质量和部署环境未纳入本次通过结论。

| 验证层 | 结果 | 范围与限制 |
|---|---|---|
| Backoffice Server | 32 组 646 例通过 | 核心 20 组 396 例，扩展 12 组 250 例。收尾另外复跑 5 组 58 例，不重复计数 |
| Backoffice Client | 8 个文件 66/66 例通过 | 补译后重新运行全部 8 个文件。全局 i18n 检查 9/9，其余 7 个文件 57/57 |
| Chromium | 英文 E2E 1/1，中文本机联调通过 | 模拟 API 与连接实际业务层的测试分别执行 |
| Portal | 原方案 12 个文件 115/115 例通过，追加复测 2 个文件 6/6 | 含页面、API、历史记录、Worker、轮询和输入边界。追加复测包含 5 个重叠用例和 1 个新增用例，不与前一批直接相加 |
| 静态检查 | 三端类型检查通过。客户端 oxlint、Portal 定向 ESLint、模块边界和样式检查通过 | 客户端测试夹具有 1 条 Fast Refresh 警告。Server 核心 13 文件 ESLint 通过。扩大到 24 文件存在 898 个错误、3 个警告，均未命中 Git 相对 HEAD 新增或改动行。新文件另由核心检查覆盖。未批量格式化无关行 |
| 构建 | Server tsc、Client Vite、Portal Next 均通过 | 隔离输出。Portal 在源码指纹一致的副本分阶段编译、检查和生成。Vite 有大文件块提示，Portal 原 CSS 有 Autoprefixer 兼容性提示 |

经确认，仅在客户端 src/backoffice/lib/i18n/serverText.ts:122 补充服务端 src/ai/learner-image.controller.ts:47 对应的英文映射。英文页面显示 “The image preview exceeds the size limit.”，中文仍为“图片预览超过大小限制”。tests/i18n-guard.test.ts:173–174 精确断言两个语言的输出。沿用原错误触发条件与显示位置，未改图片限制、样式或操作流程。

根据最终确认，历史 lint 问题单独保留，不计入本次改造的未对齐项。此次未改 lint 配置或放宽断言。真实模型沿用原有 6 次上限，最后一轮仅做本地和离线验证。

补译后的验证顺序为客户端 oxlint、类型检查、8 个测试文件、Chromium 交互、隔离 Vite 构建。产物 serverText-B5ztrcyQ.js 已检出完整英文译文。验收期间另一任务更新了 Portal 的会话恢复及延迟重试功能。首次追加复测出现 Tutor GET 尚未提供、延迟标记尚未返回两项失败。对应实现写入后，重新执行 Portal 定向 lint、类型检查及两个文件中的 6 个用例，全部通过。Repository 更新后也重跑了 PostgreSQL 临时表历史记录验证。Portal 隔离构建和 115 例结果来自本次改造原验收版本，未将另一任务后续的整体改动计入本次构建结论。

## 需求、改动与验收入口

以下路径相对各自仓库。客户端路径从 Backoffice-dev/client 开始，服务端路径从 Backoffice-dev/server 开始，Portal 路径从 LearningGuidePortal-dev 开始。

| 序号 | 可核对的结果 | 主要实现与验证位置 |
|---|---|---|
| 1 | 单题直接编辑，多题折叠、排序、确认删除并可恢复单题。标题栏右侧导出已保存的当前教学语言版本。未保存、只读、已停用、导出失败和重试均有对应状态 | 客户端 src/backoffice/pages/course-editor/ApplicationTestEditor.tsx:38，e2e/application-multi.e2e.test.mjs:17，tests/ui-state-regressions.test.tsx:117 |
| 2 | 每课每语言仍为一个应用测试。题目、参考答案和标准随稳定 ID 移动，新增题不复制标准 | 客户端 src/backoffice/pages/course-editor/UnderstandingPanel.tsx:188，服务端 src/commerce-courses/course-authoring.service.ts:731 |
| 3 | 允许留空。忽略空白行，拒绝只有编号或项目符号的评分项，最多 100 个非空项 | 服务端 src/ks/contract/application-criteria.ts:2，src/commerce-courses/application-questions.spec.ts:156 |
| 4 | 移除默认标准操作。新版保存按题显式传值，测试级旧字段归空，拒绝旧页面覆盖已转换的数据 | 服务端 src/commerce-courses/application-questions.ts:80，src/commerce-courses/understanding-import.spec.ts:164 |
| 5 | 旧单题按原身份读取，保留题干、答案、标准原文及启用状态。打开、下载不写回 | 服务端 src/commerce-courses/application-questions.spec.ts:127，本机历史数据只读核对及临时表验证 |
| 6 | 旧多题先取有效独立值，再将原共享值展开到其余旧题。草稿合并保留本地编辑并识别远端冲突 | 客户端 src/backoffice/pages/course-editor/drafts/understandingDraft.ts:19，tests/imported-question-draft.test.ts:33，服务端 src/commerce-courses/application-questions.ts:21 |
| 7 | 新模板仅一列 Marking criteria。导出和回导核对题目 ID、顺序、语言、题干、答案、换行及公式文本 | 服务端 src/commerce-courses/course-authoring.service.ts:1133、1452，src/commerce-courses/understanding-import.spec.ts:396 |
| 8 | 识别历史中英文列名、共享和独立标准。歧义列、重复 ID、顺序冲突、错课错语言和同组坏行均在写入前处理 | 服务端 src/commerce-courses/application-sheet.ts:32，src/commerce-courses/understanding-import.spec.ts:639 起的旧模板用例 |
| 9 | 双语整课文件按语言取值。发布快照和 ZIP 往返保留 ID、顺序和各题有效标准 | 服务端 src/commerce-courses/excel-package.spec.ts:90、147、224，src/commerce-courses/application-questions.spec.ts:44 |
| 10 | 导入缺列时按已知 ID 保留原值，提供空列值则清空。新版保存请求缺失标准属性时拒绝写入，明确传 null 时清空 | 服务端 src/commerce-courses/understanding-import.spec.ts:164、639 |
| 11 | 教师标准按原顺序生成 c1 至 cN。按 ID 选题，同题干不跨题，评分文本中的指令只作数据 | 服务端 src/ks/contract/application-plan.ts:336，src/ai/application-assessment.service.spec.ts:1105、1168 |
| 12 | 新版空标准仅有一个整题目标 d1，保留三档评价。绑定缺失或评分数据损坏会报错，避免进入正常自主评估 | 服务端 src/ai/application-reference.ts:111，src/ai/application-assessment.service.spec.ts:640 |
| 13 | 草稿、发布和历史绑定分离。旧版本保留旧策略，切版和回退按原版本读取，旧成绩不重算 | 服务端 src/commerce-courses/content-hash.spec.ts:154，Portal tests/unit/application-assessment-worker.test.ts:302 及本机历史记录验证 |
| 14 | 同步与异步使用一致的评分计划。重试保留已接受的结果，校验教学证据，Tutor 继续使用初次作答及绑定 | 服务端 src/ai/application-assessment.service.ts:1333、1586、1934，Portal tests/unit/application-assessment-worker.test.ts:39 |
| 15 | 已补齐图片预览的英文译文，重新检查两种语言、前端回归、构建及方案中的回退路径 | 见本机执行记录、发布与回退、主要验证命令 |

## 本机执行记录

- 课程基线使用 PostgreSQL 只读事务，逐条比较题目 ID、题干、答案、标准文本、顺序、启用状态及二次转换结果。3 条均为启用的旧单题，包含 1 条有效标准和 2 条留空，无异常。SCI001-L01 的 4 条原标准共 684 字符。SCI001-L02、ERH001 第 5 课保持留空。现有数据未批量迁移。
- 服务端使用 Prisma 和单连接临时表，复制 SCI001-L01 后替换临时身份。导入已保存的 XLSX、同题干不同答案、排序、清空、再次导入后读回一致。过期保存返回 409，再读没有覆盖新内容。两条 Backoffice 测试事务均主动回滚。
- 浏览器实际运行 Chromium。英文用例通过模拟接口检查交互。中文用例在本机 Vite 测试页将浏览器请求转交实际 Controller、Service 和临时数据库，下载后解读文件，回导后再读，核对全部 9 个字段。1024 和 390 像素视口下核对展示。此路径没有经过完整登录、中间件与网络网关。
- Portal 使用本机 PostgreSQL 会话临时表及真实 Repository 检查旧成绩、两个语言、不同题目、Tutor 数据、重复事件、冲突和跨用户访问。使用模拟成绩，连接关闭时释放临时表，没有改写任何真实学生记录。
- 真实模型沿用前轮 6 次模拟数据请求记录，本轮新增 0 次。前四次中英各两种模式，分项正确但综合结果为 developing。第 5 次定位到教学目标被误填入评分维度 key，证据丢失。分开约束 key 与 goal 后，第 6 次英文无标准样例评为 strong。最终代码增加证据校验和定向修复，中英四组合只做离线验证。其余三个组合和 Tutor 没有修复后的真实模型验收结果。
- 统一按题选用评分依据。格式损坏、绑定错误、参考答案无法读取时拒绝套用自主评估。教师的评分文本作为数据传入。按原规则保留历史评分版本及 Portal 的旧身份映射。
- 回查修正还包括旧草稿中空白覆盖值与共享标准的处理、停用时防止空题组覆盖、Excel 原文空白与多行公式、双语歧义列、已确认的评分证据和重试。修复测试选择器范围及测试时钟，保留实际限流和并发配置。
- 可见改动依据为已确认的单题与多题 Demo、标题栏导出方案和 Excel 导入规则。逐项检查了题目区、可选评分提示、折叠和操作区、导出范围与状态、导入帮助和校验反馈。没有更改 Portal 的界面设计，没有改写课程原文。

## 发布与回退

仅本地修改。未提交、推送、触发 CI、部署或线上验收，未改数据库 Schema、模型配置、依赖和锁文件。后续若发布，先上线兼容新旧结构的服务，再切换编辑入口。在测试课程验证版本绑定后再按课程逐步发布。

转换失败应回滚事务，导入异常时停用对应入口并保留已保存内容。编辑器回退版本必须能读逐题标准。评估策略异常时恢复已验证的课程版本并保留对应 Worker 处理在途任务。报告展示异常仅回退展示层，保留原记录。禁止将多题标准收缩成一个共用值。此次验证覆盖临时事务回滚、旧快照读取与模拟版本切换，未执行线上回退。

## 原方案第十二章逐项对照

### 课程管理界面验收（12 项）

客户端 UI 回归、草稿用例、Chromium 英文模拟接口与中文本地联调。单题、增删、排序、折叠、聚焦及清空均检查操作后的实际页面。导出额外检查标题栏位置、失败重试、只读、禁用与未保存提示。

- UI-01 新建单题 → 仅有一个选填评分标准
- UI-02 打开历史单题 → 原标准正确展示
- UI-03 添加第二题 → 自动进入多题模式
- UI-04 新建第二题 → 不复制第一题标准
- UI-05 展开和折叠题目 → 编辑内容保留
- UI-06 题目上移下移 → 标准与题目一起移动
- UI-07 删除题目 → 正确确认，取消时无损失
- UI-08 删除至单题 → 自动恢复单题界面
- UI-09 清空评分标准 → 允许保存并显示 AI 自主评估
- UI-10 停用再启用 → 数据完整恢复
- UI-11 保存后刷新 → 全部内容与保存时一致
- UI-12 中英文界面 → 无遗留默认标准相关操作

### 历史数据验收（9 项）

本机只读扫描、临时表回滚、旧草稿和课程包测试。现有数据全部为启用的旧单题。旧多题、停用、重排和冲突使用构造数据。历史成绩验证使用模拟记录。

- DATA-01 SCI001 第一课 → 四条原评分标准完整保留
- DATA-02 SCI001 第二课 → 无评分标准，不自动添加
- DATA-03 ERH001 第五课 → 无评分标准，不自动添加
- DATA-04 历史多题全部继承 → 各题保留原有效标准
- DATA-05 历史多题混合设置 → 独立标准优先，其他有效标准保留
- DATA-06 已停用测试 → 数据及状态不变
- DATA-07 清空历史标准后刷新 → 不再自动恢复旧标准
- DATA-08 旧浏览器草稿恢复 → 未保存内容不丢失
- DATA-09 已有学生记录 → 身份、成绩及历史记录不变

### Excel 验收（16 项）

理解测试导入、双语 Excel、真实 XLSX 下载与回导、CSV 解析用例。按 ID 对比每行全部 9 个字段。同一应用测试任一行非法，整组拒绝。

- XLS-01 下载新模板 → 只有一列评分标准
- XLS-02 新版单题导入 → 正确保存
- XLS-03 新版多题导入 → 每题标准独立
- XLS-04 新模板评分标准为空 → 清空已有标准
- XLS-05 旧文件缺少评分列 → 保留已有标准
- XLS-06 旧版共用标准导入 → 保留每题原有效标准
- XLS-07 旧版独立标准导入 → 正确保留独立值
- XLS-08 旧版混合标准导入 → 按原规则完成转换
- XLS-09 导出再导入 → 逐题内容一致
- XLS-10 重复题目 ID → 明确拒绝
- XLS-11 题目顺序重复 → 明确拒绝
- XLS-12 错误课程或语言 → 不写入错误课程
- XLS-13 多行、公式、特殊字符 → 内容保持完整
- XLS-14 单个测试部分行错误 → 该测试不发生部分更新
- XLS-15 整课双语模板 → 两种语言评分标准不串用
- XLS-16 CSV 与 XLSX → 对同一业务数据处理一致

### AI 评分验收（16 项）

评分计划、同步及异步 Assessment、证据验证和 Tutor 离线用例。正确、部分正确、错误、不会和等价解法使用预设模型响应及证据检查。由此验证服务如何处理判断，模型判断质量另列。

- AI-01 本题四项评分标准 → 使用对应四项评估目标
- AI-02 本题两项评分标准 → 使用对应两项评估目标
- AI-03 完全没有评分标准 → AI 按整题自主评估
- AI-04 评分标准只有空格 → 进入自主评估
- AI-05 两道题评分标准不同 → 不互相使用
- AI-06 相同题干、不同 ID 和标准 → 根据题目 ID 正确定位
- AI-07 学生完全正确 → 正确识别有效作答
- AI-08 学生部分正确 → 能指出已完成和缺失内容
- AI-09 学生完全错误 → 依据真实作答诊断
- AI-10 学生表示不会 → 不虚构学生错误推理
- AI-11 等价解法 → 接受有效替代方法
- AI-12 原有标准被清空 → 不继续使用旧评分维度
- AI-13 同步与异步评估 → 使用相同评分依据
- AI-14 模型失败重试 → 不改变评估计划
- AI-15 参考答案或绑定缺失 → 不虚报正常自主评估
- AI-16 评分标准包含异常指令 → 不破坏系统评估约束

### 课程发布与历史版本验收（7 项）

发布、课程包、指纹、已发布内容查询以及 Portal 版本切换用例。发布与回退按本地快照和版本绑定验证。未对真实课程执行发布或回退。

- VER-01 历史版本正常读取。
- VER-02 草稿保存不立即改变生效版本。
- VER-03 新版本发布后读取正确题目标准。
- VER-04 历史版本回退后恢复原有评估行为。
- VER-05 新旧版本切换时正在运行的任务正常完成。
- VER-06 课程包导出、导入及重新发布后评分依据保持一致。
- VER-07 课程内容指纹与实际内容变更一致。

### Portal 验收（8 项）

Portal 页面、API、Worker、题目切换与本机 PostgreSQL 临时表。页面和 Worker 测试模拟上游服务。数据库单独验证事件幂等、版本冲突、旧身份及语言隔离。

- PORTAL-01 学生提交单道应用题。
- PORTAL-02 学生分别提交多道应用题。
- PORTAL-03 已完成题目及未完成题目的状态正确。
- PORTAL-04 单题新增为多题后，旧题成绩不丢失。
- PORTAL-05 多题重排后，学生历史记录不串题。
- PORTAL-06 Worker 重试不产生重复成绩。
- PORTAL-07 无评分标准的整题评价能够正常展示。
- PORTAL-08 有评分标准的多维度报告正常展示。

### AI Tutor 验收（8 项）

Assessment service、application-dialogue、teaching、recovery、候选匹配、Portal Worker。使用模拟模型及测试会话核对原始答案、已确认教学证据和恢复后的绑定。未新增真实 Tutor 请求。

- TUTOR-01 填写标准的题目可以继续辅导。
- TUTOR-02 留空标准的题目可以继续辅导。
- TUTOR-03 正确识别学生原始答案。
- TUTOR-04 正常使用 Misunderstanding。
- TUTOR-05 不因为评分模式改变而丢失已确认的教学证据。
- TUTOR-06 正常恢复历史 Tutor 会话。
- TUTOR-07 后续对话不擅自覆盖首次提交的 Assessment 结果。
- TUTOR-08 修改另一题评分标准不改变当前 Tutor 对话的依据。

### 不相关功能回归（9 项）

前端编辑与只读、Study、完整性、导入导出、教学条目和 release-package 相关回归。仅覆盖与本次改动相邻的路径。未触发支付、邮件、发布或外部写入。

- REG-01 Knowledge Test。
- REG-02 课程其他内容编辑。
- REG-03 其他语言课程内容。
- REG-04 Study。
- REG-05 课程完整性检查。
- REG-06 Excel 中 Knowledge 类型的行。
- REG-07 教学条目及知识库发布。
- REG-08 已有课程导入导出。
- REG-09 现有课程权限和只读状态。

## 主要验证命令

以下列出执行参数，按注释对应的工作目录串行执行。每行 node.exe 前都使用 AGENTS.md 第 6 节的固定 4 GiB 护栏。实际数据库与浏览器联调使用本机临时脚本，未作为生产代码加入仓库。

```text
# Backoffice-dev/client
node.exe node_modules/oxlint/bin/oxlint
# Backoffice-dev/client
node.exe node_modules/typescript/bin/tsc -b --pretty false
# Backoffice-dev/client
node.exe --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1 tests/imported-question-draft.test.ts
# Backoffice-dev/client
node.exe --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1 tests/ui-state-regressions.test.tsx
# Backoffice-dev/client
node.exe --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1 tests/course-preview-issues.test.tsx
# Backoffice-dev/client
node.exe --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1 tests/i18n-guard.test.ts
# Backoffice-dev/client
node.exe --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1 tests/course-editor-draft-preservation.test.tsx
# Backoffice-dev/client
node.exe --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1 tests/course-editor-draft-storage.test.tsx
# Backoffice-dev/client
node.exe --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1 tests/course-editor-draft-store.test.ts
# Backoffice-dev/client
node.exe --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1 tests/ordered-draft-rows.test.ts
# Backoffice-dev/client
node.exe --test --test-concurrency=1 e2e/application-multi.e2e.test.mjs
# Backoffice-dev/server
node.exe node_modules/eslint/bin/eslint.js src/ai/application-assessment.service.ts src/ai/application-reference.ts src/ai/application-assessment.service.spec.ts src/ai/tutor/application-teaching.ts src/commerce-courses/application-questions.ts src/commerce-courses/application-sheet.ts src/ks/contract/application-criteria.ts src/ks/contract/application-plan.ts src/ks/contract/application-plan.spec.ts src/commerce-courses/published-applications.spec.ts src/commerce-courses/sheet-table.ts src/ai/tutor/application-teaching.spec.ts src/ai/tutor/application-answer-evidence.ts
# Backoffice-dev/server
node.exe node_modules/typescript/bin/tsc --noEmit --incremental false --pretty false
# Backoffice-dev/server
node.exe --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --runTestsByPath src/commerce-courses/application-questions.spec.ts src/commerce-courses/exporter.spec.ts src/commerce-courses/understanding-import.spec.ts src/commerce-courses/package-validate.spec.ts src/commerce-courses/excel-package.spec.ts src/commerce-courses/content-hash.spec.ts src/commerce-courses/published-applications.spec.ts src/ks/contract/application-plan.spec.ts src/ai/application-assessment.service.spec.ts src/ai/application-batch.spec.ts src/ai/application-semantic.spec.ts src/ai/tutor/application-dialogue.spec.ts src/commerce-courses/sheet-table.spec.ts src/commerce-courses/reading-import.spec.ts src/commerce-courses/portal-projection.service.spec.ts src/commerce-courses/package-importer.spec.ts src/commerce-courses/snapshot-completeness.spec.ts src/commerce-courses/completeness.spec.ts src/commerce-courses/draft-revision.spec.ts src/ks/published-assessments.spec.ts
# Backoffice-dev/server
node.exe --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --runTestsByPath src/ai/application-v12.spec.ts src/ai/tutor/application-teaching.spec.ts src/ai/tutor/application-guidance.spec.ts src/ai/tutor/application-recovery.spec.ts src/ai/tutor/candidate-selector.spec.ts src/commerce-courses/publishing.service.spec.ts src/commerce-courses/study-command.spec.ts src/commerce-courses/study-points.spec.ts src/releases/teaching-cards.import.spec.ts src/releases/teaching-workbook-upload.spec.ts src/releases/teaching-misunderstandings.spec.ts src/releases/release-package.spec.ts
# Backoffice-dev/server
node.exe node_modules/typescript/bin/tsc -p tsconfig.build.json --incremental false --outDir ../../tmp/application-assessment-check-20261225/server
# LearningGuidePortal-dev
node.exe node_modules/eslint/bin/eslint.js services/applicationAssessmentService.ts tests/unit/application-assessment-worker.test.ts
# LearningGuidePortal-dev
node.exe scripts/lint-boundaries.mjs
# LearningGuidePortal-dev
node.exe scripts/lint-player-styles.mjs
# LearningGuidePortal-dev
node.exe node_modules/typescript/bin/tsc --noEmit --incremental false --pretty false
# LearningGuidePortal-dev
node.exe --import tsx --require ./scripts/register-tsconfig-paths.cjs --test --test-concurrency=1 tests/unit/application-assessment-worker.test.ts tests/unit/application-assessment-api.test.ts tests/unit/application-multiple-questions.test.ts tests/unit/application-assessment-page.test.ts tests/unit/application-question-switch.test.ts tests/unit/application-test-page.test.ts tests/unit/application-test.test.ts tests/unit/assessment-answer-boundaries.test.ts tests/unit/assessment-answer-document.test.ts tests/unit/assessment-answer-input-boundaries.test.ts tests/unit/assessment-answer-latex.test.ts tests/unit/assessment-polling.test.ts
# Backoffice-dev/client
node.exe node_modules/vite/bin/vite.js build --outDir ../../tmp/application-assessment-check-20261225/client-i18n-final
# LearningGuidePortal-dev 追加复测
node.exe --import tsx --require ./scripts/register-tsconfig-paths.cjs --test --test-concurrency=1 tests/unit/application-assessment-worker.test.ts tests/unit/application-assessment-api.test.ts
# LearningGuidePortal-dev 隔离副本
node.exe node_modules/next/dist/bin/next build --experimental-build-mode compile
node.exe node_modules/typescript/bin/tsc --noEmit --incremental false
node.exe node_modules/next/dist/bin/next build --experimental-build-mode generate
```
