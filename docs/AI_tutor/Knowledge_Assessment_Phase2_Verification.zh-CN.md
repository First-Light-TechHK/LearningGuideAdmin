# Phase 2　上下文教学验证记录

本轮只调整 Backoffice 的 AI Tutor。知识库现有编辑、校验和编译逻辑沿用 Phase 1。每个 Lesson 继续使用现有单测试，无需补填 Assessment ID 或导入课程。课程管理、Portal、数据库、评分维度与报告存储未改动。

## 实施与复核

| 手册项 | 修改原因及实际行为 | 可复核证据 |
|---|---|---|
| T01 | 以前只看 basis 等大目标会多要理由。现在按当前问题判断，独立换算可直接通过 | `contextual-answer.spec.ts` 的百分比换算用例 |
| T02 | 当前结果与同一步已经给出的算法联合判断。纯数字只能引用当轮值，不能把前一轮解释写成本轮原话。还有其他未完成目标时，不能因数值正确结束整题 | 同一用例先给方法再给结果，模拟模型误报整题完成，检查进度和下一个问题 |
| T03 | 只给结果时肯定可核实的部分，只追问缺失运算。模型在问题前复述数字时，单独提取问题，仍执行泄题和开放式提问校验 | 纯问题及带前缀的两种输出均测试 |
| T04 | 已确认的错误推理只供当前问题复核。数字不能独立触发诊断，必须重新确认同一卡和原话。普通 Socratic 用已保存的作答摘要标识核对原文 | 同目标正例、换题、仅相关、错引、未匹配及普通对话回放 |
| T05 | 换问剩余群体时重新核对目标。先前正确的 70% 不会直接沿用 | 检查目标字段、错误判定及互补关系提示 |
| T06 | 拒绝把引用、否定、求助认作错误主张。主动改口后，讲解失败也不恢复撤销的主张 | 引用、否定、不会、改口及旧证据回归 |
| T07 | 检索加入当前提示、同目标进度、课程定义中的术语和汉字双字组合。唯一已发布样例优先，人工关联只影响候选。Assessment 常规 8 加补充 24，普通对话 6 | 见下表。另在 `application-assessment.service.spec.ts` 比较三种关联的评分请求与报告 |
| T08 | 原题未完成时保留返回目标。纠正检查只带本题材料。单次检查等待上限由 8 秒改为 20 秒，使用现有 Socratic 模型输出预算，仍遵守外层截止时间和取消信号。其他 JSON 请求维持原上限 | `assessment-socratic.spec.ts` 的暂停、翻译、回题、失败恢复和 HTTP 测试，另测父级取消 |
| T09 | 新会话在返回状态中保留评估范围摘要，核对课程、发布版本、Lesson、绑定、用户及评估。切换展示语言不改变来源。缺少摘要的旧状态沿用原绑定检查，下一轮补上摘要 | 同题干跨课误传和同课跨评估误传均拒绝，单独打开第二课后再恢复第一课，原报告保持一致 |

## T07 固定样本

每行各加 100 张干扰卡。进入候选由实际检索计算，确认由模拟语义判定和真实服务端证据校验共同完成。目标卡为 `win`，错误关联指向 `d0`。样本使用含中文定义的英文卡，未测任意跨语言语义召回率。

| 学生原话 | 无关联 | 正确关联 | 错误关联 | 证据 |
|---|---|---|---|---|
| 因为鹰胜率是70%，所以鹰在种群中也占70%。 | 入选并确认 | 入选并确认 | 入选并确认 | 本行原话 |
| 获胜概率决定了鹰的数量占比。 | 入选并确认 | 入选并确认 | 入选并确认 | 本行原话 |
| Winning more often implies a larger fraction of hawks. | 入选并确认 | 入选并确认 | 入选并确认 | 本行原话 |

## 开发环境实模抽测

使用同一已发布知识库 `Modeling life_202612141824` 和开发库 SCI001 的鹰鸽应用题。通过 ts-node 直接调用当前源码的 `ApplicationAssessmentService.tutor`，读取当前课程版本与其参考答案，使用合成作答和预置待答状态，逐项比对手册。未使用真实学生对话。版本包含 24 张卡，`Win probability confused with population share` 无人工关联、无专用追问。

默认 `google/gemini-3.5-flash` 在本次网络环境返回 HTTP 403，提示模型在当地不可用。在测试进程内选择开发环境可用列表中的 `deepseek/deepseek-v4.1-flash`。未改配置、数据库或发布版本。自动审批拒绝了另行尝试 Qwen 的命令，该请求未发出。

| 场景 | 实际观察 | 证据边界 |
|---|---|---|
| T01 | 7/10 换算答 70%，确认正确，继续问相遇概率 | 未重复问含义 |
| T02 | 给出 7 只鹰除以总数 10，再答 70%。末次复测为 correct、advance、continue，进入 reasoning | 调试时曾出现引用错位、输出截断和提前结束，增加引用约束和未完成目标检查后复测 |
| T03 | 首次曾因数字前缀误删提示。修正后先肯定 70%，再问鹰的数量与鸟的总数要做什么运算 | 未误诊，未给出算式 |
| T04 | 使用开发题真实的 50% 胜率。明确声称胜率决定占比时，目标卡入选且确认。预置同一步追问后答 50%，依据为上一轮学生因果断言，展示专家纠正并检验理解 | 目标卡未漏选。手册 70% 版本由离线回放覆盖 |
| T05 | 已知鹰占 70%，询问剩余鸽子，答 70% 被判错误，提示考虑所有鸟的占比之和 | 未沿用上一问的正确判断 |
| T06 | 否定“胜率就是占比”时，模型给出相关候选，服务端未确认，继续问稳定条件 | 引用、不会及改口分支另有离线覆盖 |
| T08 | 纠正检查起初在 8022 ms 超时，保留原问题。用同版本的对照检查重放，8297 ms 返回有效判定，确认学生已区分两种量，退出卡片并返回原题 basis，询问决定混合比例的等式条件 | 用合成状态单独复测恢复，未连续跑完整浏览器会话 |

以上为开发期间逐项诊断和修正后的观察，不是同一轮完整会话或稳定性统计。目标卡正例未见漏选，否定样本未确诊误解，已说明算法的末次复测未重复索要理由，纠正检查末次回到原题。T07 的关联矩阵和 T09 的同题干跨课隔离使用可控测试数据，不在开发库创建第二份测试。未验证默认模型、生产环境或真实学生端到端流程。

## 验证命令

2026-12-23 使用工作区源码，Windows 3 GiB 内存护栏下串行运行。服务端目录为 `Backoffice-dev/server`，以下测试名均为对应的 `.spec.ts` 文件。

- `node node_modules/eslint/bin/eslint.js <本轮 9 个 TS 文件>` 通过。按仓库规则只格式化本轮涉及的代码。
- `tsc --noEmit --incremental false -p tsconfig.build.json` 和 `tsc --noEmit --incremental false -p tsconfig.json --pretty false` 均通过。首次增量检查异常退出，峰值 1714 MiB。先用 TypeScript API 检查改动及依赖，1178 文件零错误，再以非增量方式通过全量检查，峰值 1656 MiB。未更改项目配置。
- `node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --runTestsByPath <文件>` 分三批通过 151、155、57 项，共 363 项。含本地 Nest HTTP 回放，使用模拟模型。
  - `src/ai/application-assessment.service` 和 `src/ai/tutor` 下 contextual-answer、assessment-socratic、socratic-steps。
  - `src/ai/tutor` 下 application-dialogue、application-recovery、application-teaching、socratic-core、socratic-dialogue、socratic-guidance、socratic-opening、student-response-analysis、teaching-content。
  - `src/releases` 下 teaching-cards.types、release-package，`src/ks` 下 contract/socratic-package、published-assessments。
- 在 `Backoffice-dev/client` 运行 `node --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1 tests/knowledge-editor-regressions.test.tsx`，21 项通过。
- 在 `LearningGuidePortal-dev` 运行 `node --import tsx --require ./scripts/register-tsconfig-paths.cjs --test --test-concurrency=1 tests/unit/application-assessment-api.test.ts` 和同目录的 `application-assessment-worker.test.ts`，共 4 项通过。首次在沙箱中启动 tsx 读取用户信息返回 ENOMEM，护栏峰值 51 MiB，经审批后在护栏下分文件执行。使用隔离存储和替代接口，覆盖提交、重试、回读及 Tutor。

## 本轮文件

下列路径相对 `Backoffice-dev`。相关入口均保留已有改动。

- `server/src/ai/tutor/contextual-answer.spec.ts`
- `server/src/ai/tutor/application-candidates.ts`
- `server/src/ai/tutor/application-dialogue.ts`
- `server/src/ai/tutor/assessment-socratic.ts`
- `server/src/ai/tutor/question-cycle.ts`
- `server/src/ai/tutor/socratic-core.ts`
- `server/src/ai/tutor/socratic-dialogue.ts`
- `server/src/ai/application-assessment.service.ts`
- `server/src/ai/application-assessment.service.spec.ts`
- [实施手册](Knowledge_Assessment_Implementation_Manual.zh-CN.md)
- `docs/AI_tutor/Knowledge_Assessment_Phase2_Verification.zh-CN.md`
