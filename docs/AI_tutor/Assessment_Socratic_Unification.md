# Assessment AI Tutor 统一到 Socratic

## 目标、交付顺序和验收口径

一次原始提交产生一份独立评价。普通问答和评后辅导使用相同的 Socratic 教学决策，Assessment 提供已核验的学习起点、当前可披露的依据和原题完成条件。相同知识、学生证据和待答状态下比较动作、题目、依据、难度与返回目标，允许自然语言措辞不同。涉及原题答案时优先限制披露。

0. 固化双入口离线基线，覆盖下表全部场景。记录故障与回归证据。
1. 共用卡片、普通引导、意图、纠错验证、提示升级、Parent、练习和恢复。普通 Socratic、Lecture、Group Study 保持回归。
2. 从原答、诊断、历史困难和原题目标初始化。无作答问具体条件，裸结果先问依据，已证明部分跳过。候选排序的变化不能推翻已确认进度。新证据可改变后续目标。
3. 复用 MAIN、SOCRATIC、课程正文检索、Definition、引用和教师题。单独使用 ASSESSMENT 评分。教师题按自己的 Answer 判定，误解按该卡的 Answer 纠正，原题步骤按局部参考证据讲解。保留数学核验和学科规则。统一超时、重试、有限调用与失败恢复，记录来源、动作、耗时、调用和回退。无依据不编造。
4. Portal 分离评价、辅导结果和会话生命周期。兼容旧记录，保留事件幂等、版本冲突、已暴露提示、Undo 和 Regenerate。支持总结、暂停、恢复、插问后返回、继续练习。共用消息、输入、公式、复制、流式展示、重试、反馈、引用和可用课件。验证中英文、桌面、移动端。
5. Admin 说明四类 Prompt 的作用，保留 AI 测试和反馈场景筛选。学员在 Portal 提交原答、查看评价并进入多轮辅导。禁止向学生暴露内部诊断和日志。
6. 先部署兼容服务，再切换 Portal 新会话。旧会话可恢复，异常时暂停新会话切换并保留新版读取能力。确认替代路径和历史数据兼容后清理重复教学分支。逐项审查，失败则修复和重测。

## 11 项保留能力

| 编号 | 不变量 |
| --- | --- |
| K01 | Evaluation 独立评价原始作答，同输入和相同模型夹具下评分一致 |
| K02 | Assessment Prompt 用于评分与诊断，不控制通用教学规则 |
| K03 | Criteria 确定评价维度与目标，内部标准不出现在对话中 |
| K04 | Reference Answer 绑定原题，分步披露，保留单独查看入口 |
| K05 | Teaching Diagnosis 定位首个有证据的困难与合适难度 |
| K06 | 保存原答，撤销、重试、重生成均不改写 |
| K07 | 同题历史困难作为补充，不能作为本次错误证据 |
| K08 | 新证据允许插入误解、调整顺序和跳过已掌握内容 |
| K09 | 需要整体验证时回到原题 Synthesis，已完整解决时不重复 |
| K10 | Assessment Report 不受辅导污染，区分独立、提示后完成、已讲解和未解决 |
| K11 | 绑定用户、课程版本、课时、题目、评估及知识 Release，兼容无 KS 的已发布课程 |

## 双入口验收

| 编号 | 输入和预期 |
| --- | --- |
| S01 | 唯一错误示例命中同卡 |
| S02 | 转述他人观点不自动确诊 |
| S03 | 否认错误观点不命中 |
| S04 | 中文回答能召回英文卡并核验原话 |
| S05 | 依据理解深度选 Low / Medium / High 教师题 |
| S06 | 无教师题先纠正再验证 |
| S07 | 首次错只提示 |
| S08 | 二次错只讲当前步骤 |
| S09 | 连续两次不知道触发讲解和前置处理 |
| S10 | 索要答案同样先提示 |
| S11 | 提示后正确记 prompted |
| S12 | 合并同题两次贡献，矛盾不通过 |
| S13 | Low 连续错误进入可用 Parent |
| S14 | 优先使用 Parent 教师题 |
| S15 | 多层回溯逐层返回 |
| S16 | 先判当前回答再处理独立新误解 |
| S17 | 总结只引用已确认内容，保留尝试 |
| S18 | 停止不消耗机会 |
| S19 | 临时新问题可进入独立目标 |
| S20 | 请求继续练习可以独立出题 |
| S21 | 排除重复题 |
| S22 | 无效判断不推进 |
| S23 | 无依据的新练习不能发布 |
| S24 | 题目耗尽按规则收束或推荐复习 |

## Assessment 专项验收

| 编号 | 输入和预期 |
| --- | --- |
| A01 | 无实质作答由具体问题开始 |
| A02 | 纯数字先问理由 |
| A03 | 跳过已证明步骤 |
| A04 | 连带错误优先处理根因 |
| A05 | 全对可直接完成原题 |
| A06 | 需复核时不用错误诊断 |
| A07 | 第一步不泄露后续答案 |
| A08 | 中途完整解决跳过重复综合题 |
| A09 | 讲解后重试保留暴露 |
| A10 | 完成后仍可输入 |
| A11 | 报告不变 |
| A12 | 重新提交独立会话 |
| A13 | 发布新版本不切换旧依据 |
| A14 | 旧会话恢复待答题与提示次数 |
| A15 | 无独立 KS 使用已验证课程内容 |
| A16 | 缺少参考依据不编造 |
| A17 | 插问 Definition 后返回原目标 |
| A18 | 教师题使用独立 Answer |
| A19 | 数学冲突不输出未经验证的计算 |
| A20 | 撤销讲解后不误判独立完成 |

## 12 月 16 日鹰鸽题实测补充

先用脱敏原话固定这次回归，再修复 Assessment 识别题干、提示、检索和讲解的顺序。保留 K01–K11、普通 Socratic 教学规则、既有模型调用上限和原题分步披露。无需迁移历史会话。

### 复现与故障定位

本地 `Modeling life_202612141824`，11:55–11:56。学生提交「我认为30%是老鹰，70%是鸽子」，Tutor 询问依据。学生以「我是根据 … 来确定的」引用英文题干中从 “If a hawk competes with another hawk” 到 “since the dove doesn’t fight.” 的两种相遇条件。Tutor 问「先看题目给出的概率，它描述的是哪一个事件？」。学生回答「我不知道」，Tutor 提示暂时无法核实讲解。

修复前，`application-explanation.ts:43` 把带引导语的引文视作推理。运行日志显示召回 24 张卡，匹配为 none。学生没有声称胜率等于占比，未确诊合理。提示回退为 `unsafe_or_missing_hint`。随后两次讲解先后出现 `invalid_evidence_ids` 和 `unsafe_explanation`。日志未记录生成原文，不能推断具体违规内容。

离线按当时 `application-dialogue.ts:888` 重建检索，只有 R9、R18、R23、R24。加入上一轮引文可找到 R5（两鹰相遇时的胜负概率）。R5 是本份参考答案的分段编号，运行时按内容定位。讲解数据缺原答和首次尝试，且 basis 禁止直接展示整段参考答案。保留此限制。

### 本次修复的验收标准

| 编号 | 实施与可观察的通过条件 |
| --- | --- |
| R01 | 用原始三次输入、英文题干和参考片段回放。裸比例先问依据。只引用题干时保留首次尝试，不调用误解匹配、不确认卡片、不计掌握。兼容中英文引导语、空白和引号。 |
| R02 | 根据引用条件给一个开放提示，先问获胜概率描述的事件，不提前算收益。学生明确声称胜率等于占比时仍允许凭原话匹配，否定、纯引文、求助不确诊。 |
| R03 | 检索结合当前目标、问题、提示与学生选取的条件。讲解请求带原答、首次尝试和最新回答，学生文本仅作上下文。只用绑定 Reference Answer 支持讲解，命中本例的 R5，偏移编号后仍定位正确。 |
| R04 | 在提示后收到「我不知道」，新会话及历史已回退状态都应解释两鹰相遇条件下的胜率，区分种群占比，只问获胜后生存率增加多少。可靠局部依据可直接核验并讲解，不依赖模型重试。答对单次收益仍需推导期望收益。持续求助先提示后讲解单次收益，记录讲解暴露，不把学生记作独立掌握，不泄露期望值、均衡或内部编号。 |
| R05 | 无依据、矛盾或不安全时不猜测、不推进。其他步骤仍按原规则核验生成内容、限制重试和安全摘录。核对普通教学、已有计算、原始评价和课程版本隔离。 |
| R06 | 服务端可区分纯引文跳过匹配、明确主张匹配、候选与实际引用片段、讲解方式及失败分类。日志不增加学生原文、参考答案或模型原文。 |
| R07 | 脱敏用例在本地离线、单 worker 下运行，记录 lint、类型检查、相关测试和复审结果。真实模型教学质量及原有视觉核对分别记录，不能由离线结果代签。 |

按 R01–R02、R03–R05、R06–R07 顺序交付。若复测出现误诊、泄露或错误推进，保留评估与会话，回退本次服务端变更并以相同脱敏用例复核。

### 本次复审结果（本地，2026-12-16）

R01–R07 的本地验收均通过。第一版已能核验胜率，但下一问直接要求计算期望收益。复审后将它拆成「获胜时生存率增加多少」和「怎样计算期望收益」，为单次收益保存提示或讲解记录，补测后再验收。无新增依赖、数据库变更或付费推理。

| 条款 | 复核结果和证据（服务端路径相对于 `server/src/ai`） |
| --- | --- |
| R01、R02 | 通过。[服务回放](../../server/src/ai/application-assessment.service.spec.ts#L112) 保留三条原始学生输入、原题及相关参考片段。[误解证据对照](../../server/src/ai/tutor/application-recovery.spec.ts#L84) 验证有卡时纯引文跳过匹配，明确推理配合可核验的语义匹配回包才进入卡片。 |
| R03 | 通过。检索分别提取当前问题和已核实引文的词项。已核实片段经过同一套过滤才可优先入选。[检索和编号变化](../../server/src/ai/tutor/application-recovery.spec.ts#L138) 与 [通用讲解输入](../../server/src/ai/application-assessment.service.spec.ts#L686) 均通过。 |
| R04 | 通过。使用原记录、完整参考答案及绑定的 24 张发布卡，只读回放新提示和原已失败状态。两条路径均引用 R5，记录 basis 为 explained。不计入学生已证明的进度。继续两次求助时先提示，后讲解 +2 并追问期望收益。这些步骤未调用模型。[连续求助](../../server/src/ai/tutor/application-recovery.spec.ts#L205) |
| R05 | 通过。[缺失与冲突](../../server/src/ai/tutor/application-recovery.spec.ts#L246) 保持原目标。既有计算与安全校验、普通 Socratic、教学诊断、原答评分与发布版本隔离的相关后端回归通过。 |
| R06 | 通过。[日志字段](../../server/src/ai/application-assessment.service.ts#L657) 记录 matchSkipped、candidateEvidenceIds、evidenceIds、explanationMode、explanationIssue 与逐次失败原因。服务回放检查未写入原话和参考正文。 |
| R07 | 通过。首轮 6 组 206 项，返工后 8 组 223 项全过，前后有重叠，不累加。均为串行离线验证。 |

本次改动包括本文档、`tutor/application-explanation.ts`、`tutor/application-step-evidence.ts`、`tutor/application-dialogue.ts`、`application-assessment.service.ts`、`tutor/application-recovery.spec.ts`、`application-assessment.service.spec.ts`。上述文件路径相对于 `server/src/ai`。

<details>
<summary>本次最终复核命令（Backoffice-dev/server，逐条通过内存护栏运行）</summary>

```text
node node_modules/eslint/bin/eslint.js src/ai/tutor/application-explanation.ts src/ai/tutor/application-dialogue.ts src/ai/tutor/application-step-evidence.ts src/ai/tutor/application-recovery.spec.ts src/ai/application-assessment.service.ts src/ai/application-assessment.service.spec.ts
node node_modules/typescript/bin/tsc --noEmit --pretty false --module nodenext --moduleResolution nodenext --resolvePackageJsonExports --esModuleInterop --isolatedModules --emitDecoratorMetadata --experimentalDecorators --target ES2023 --skipLibCheck --strict --forceConsistentCasingInFileNames --noFallthroughCasesInSwitch src/types/word-extractor.d.ts src/ai/tutor/application-explanation.ts src/ai/tutor/application-dialogue.ts src/ai/tutor/application-step-evidence.ts src/ai/tutor/application-recovery.spec.ts src/ai/application-assessment.service.ts src/ai/application-assessment.service.spec.ts
node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --no-cache --silent --runTestsByPath src/ai/application-assessment.service.spec.ts src/ai/tutor/application-recovery.spec.ts src/ai/tutor/application-dialogue.spec.ts src/ai/tutor/application-teaching.spec.ts src/ai/tutor/assessment-socratic.spec.ts src/ai/tutor/socratic-dialogue.spec.ts src/ai/tutor/socratic-core.spec.ts src/ks/contract/application-plan.spec.ts
```

</details>

ESLint、定向 tsc 和 Jest 的护栏峰值分别为 1316.98、528.41 和 404.28 MiB。另按 tsconfig 的编译选项，以 4 个实现文件为入口执行 TypeScript 内存编译，含依赖共生成 59 个 JS 模块，0 诊断，未覆盖本地服务的 dist。

全量 `tsc --noEmit --incremental false --pretty false` 在本次设置的 Node 堆上限 1380 MiB 处内存不足退出（护栏峰值 1527.1 MiB，退出码 134）。已停止全量任务，未提限。本轮未重新完成全量类型检查和 Nest 构建。下文原实施记录属于修复前的基线。真实模型修复后多轮手测及 Figma 视觉对照仍待验，本文档整体验收未签署 100%。

## 12 月 16 日教学语言与原文保留 V2

仅改服务端教学逻辑、必要的会话传递与测试。页面、按钮、组件、样式、原题、报告、独立参考答案及历史记录的展示保持不变。教师维护内容、课程发布版本、原始批改和判题依据保持不变。学生通过现有对话框查看原文。

**问题基线**　英文课程的中文会话在 12:31 将平均适应度讲解与整张英文误解卡拼接，12:33 又直接输出该卡中偏移 82、长度 147 的判题片段，并重复已用提示。修复前见 `socratic-dialogue.ts:848,1002`、`assessment-socratic.ts:236`、`ai-chat.service.ts:511`。原输入「对手是老鹰，组成关系不知道」不足以证明学生认为必须知道绝对数量。分别验证真实输入与强制进入已确认卡片的历史路径。

**交付顺序**　先统一回复语言，再复用 `approved-translation.ts`，按内容来源处理同语原文、异语译文、原文查询、缓存与失败恢复。随后修正误解确认、单步教学与重复问题。最后回放两次评估、复核旧行为及页面差异。只呈现本轮已允许披露的内容。原文查询和语言操作保留待答题、提示次数、首次尝试、难度、返回路径、证据和版本。新状态可选，旧会话缺少来源时不猜测。若发生越权披露或判题偏移，停止使用新路径并回退服务端变更，保留原会话和评分。

| 编号 | 可验收条件 |
| --- | --- |
| L01 | 中文交流默认中文回复 |
| L02 | 英文交流默认英文回复 |
| L03 | 中文交流引用英文题干不切换语言 |
| L04 | 数字、公式、变量和链接不触发语言切换 |
| L05 | 明确语言要求优先并持续到再次切换 |
| L06 | 切换语言保留待答状态和进度 |
| L07 | 同语言教师内容保留原文和排版 |
| L08 | 英文误解答案可完整译为中文 |
| L09 | 中文误解答案可完整译为英文 |
| L10 | 教师问题翻译后仍绑定原题 ID |
| L11 | 教师答案达到披露条件后可翻译 |
| L12 | Parent 问答和返回过程支持翻译 |
| L13 | Definition 和教师练习内容支持翻译 |
| L14 | 纠正验证题仅翻译已披露的证据片段 |
| L15 | Assessment 教学引用的局部参考依据支持翻译 |
| L16 | 保护公式、变量、数字、单位、链接、图片及段落 |
| L17 | 忠实翻译，禁止删减、总结、扩写或扭转原意。结构自动检查，真实语义由用户手测 |
| L18 | 原文、题号和原始证据仍用于判题 |
| L19 | 对话中查看原文和重新翻译均定位到已展示内容 |
| L20 | 查询不消耗尝试或提示次数 |
| L21 | 不能通过查询提前获取答案或跨评估、跨版本读取 |
| L22 | 翻译失败用目标语言提示，不静默混入外语 |
| L23 | 翻译失败不推进目标、不记录掌握 |
| L24 | 缓存绑定课程、版本、原文、术语、语言与规则，只共享已发布内容 |
| L25 | 有效缓存不重复调用，同一来源并发合并，失败不缓存 |
| L26 | Assessment V2 每轮最多 6 次、旧版 2 次、总时限 60 秒，翻译共享预算 |
| L27 | 同一困难优先完整教师纠正，去掉重复的自动讲解 |
| L28 | 纠正验证要求应用或解释，不能直接复述已给答案 |
| L29 | 不知道和知识缺口不直接确诊 |
| L30 | 明确错误推理仍能命中 |
| L31 | 疑似误解优先追问验证，保存待验证上下文 |
| L32 | 纠正后返回未完成的原目标 |
| L33 | 已用无效提示不原样重复为新问题 |
| L34 | 回放 12:31 完整卡和 12:33 局部证据两处混排，支持查看原文 |
| L35 | 兼容 K01–K11、S01–S24、A01–A20、R01–R07，保留 11:55 原话回归 |
| L36 | 两端页面、组件、按钮、布局与样式无改动 |

本轮只运行单 worker 离线测试。真实模型和教学语义由用户手测，不把模拟回包记作实测。

### V2 逐项复审（2026-12-16，本地）

以下为本次新增范围。自动化使用固定回包和本地 HTTP，未向真实模型发送请求。表中“通过”指列明的本地检查。L17 的真实语义、真实模型多轮质量、实际耗时与费用留给用户手测。旧文档中的视觉核对没有在本轮重做。

[语言选择](../../server/src/ai/tutor/teaching-language.ts#L30) 与 [内容处理](../../server/src/ai/tutor/teaching-content.ts#L108) 同时用于 [普通 Socratic](../../server/src/ai/ai-chat.service.ts#L446) 和 [Assessment](../../server/src/ai/application-assessment.service.ts#L414)。[Portal 会话服务](../../../LearningGuidePortal-dev/services/applicationTutorService.ts#L106) 分别传递评价语言和界面语言。对话查询使用已有输入框。原题、报告和历史消息不重写。

下表用例可在 [教学语言与内容](../../server/src/ai/tutor/teaching-content.spec.ts#L69)、[Assessment 多轮](../../server/src/ai/tutor/assessment-socratic.spec.ts#L170)、[普通入口](../../server/src/ai/ai-chat.service.spec.ts#L209)、[鹰鸽回归](../../server/src/ai/tutor/application-recovery.spec.ts#L78) 和 [原答回放](../../server/src/ai/application-assessment.service.spec.ts#L112) 中按行号定位。

| 条款 | 本地结论 | 复核证据 |
| --- | --- | --- |
| L01 | 通过 | 教学语言与内容 69，中文推理使用中文。 |
| L02 | 通过 | 同一用例切换到完整英文作答，语言转为英文。 |
| L03 | 通过 | 引用英文题干和引号中的英文指令均不覆盖中文表达。 |
| L04 | 通过 | 50%、1-x、公式、链接和单个术语继承上轮语言。 |
| L05 | 通过 | 明确切换后保持语言，直至再次明确切换。 |
| L06 | 通过 | Assessment 多轮 170，切换和查询前后对比原 session。 |
| L07 | 通过 | 教学语言与内容 99，同语整卡逐字相等，普通入口 209 验证原题查询。 |
| L08 | 通过 | 教学语言与内容 99 和真实记录整卡固定译文回放。 |
| L09 | 通过 | 教学语言与内容 99，中文卡片文本反向译成英文，核对完整字符串。 |
| L10 | 通过 | Assessment 多轮 170，中文版提问仍持有原 questionId。 |
| L11 | 通过 | Assessment 多轮 244，答错后展示获准的 Professor Answer，询问未披露答案被拒绝。 |
| L12 | 通过 | Assessment 多轮 220、244，核对 Parent 题、原题返回状态、上一题答案各自的来源和语言。 |
| L13 | 通过 | 教学语言与内容 149、Assessment 多轮 400 及普通 Socratic 练习回归。发布定义、练习问答经过同一展示处理。 |
| L14 | 通过 | 12:33 只定位偏移 82、长度 147 的已披露片段，查询不扩大到全卡。 |
| L15 | 通过 | 教学语言与内容 149，参考答案只回读已披露句子，不附带其余结论。 |
| L16 | 通过 | 教学语言与内容 171、189 及 approved-translation.spec.ts。校验占位符、段落和公式，链接与图片地址在原文定位后解析。 |
| L17 | 自动检查通过，语义待手测 | 固定回包验证格式、遗漏公式、否定翻转和问号数量。无法仅靠这些检查判断所有译文的语义忠实度。 |
| L18 | 通过 | Assessment 多轮 170 检查判题请求中的原问题和教授答案。展示译文不回写课程、原评估和判题依据。 |
| L19 | 通过 | 教学语言与内容 99、189，原文查询和重新翻译使用已签名范围，重新翻译绕过已完成缓存。 |
| L20 | 通过 | Assessment 多轮 170，查询未发起判题，待答状态不变。Portal 的 presentationOnly 不新增本轮提示暴露。 |
| L21 | 通过 | 教学语言与内容 99，跨归属或版本校验失败，不凭问题获取未披露答案。旧记录缺少定位时不猜测。 |
| L22 | 通过 | Assessment 多轮 292，错误译文触发目标语言提示。V2 在验证后才发出可见内容，旧版仅提前发送同语安全前缀。 |
| L23 | 通过 | 同一用例验证首轮失败没有完成目标，重试后才进入纠正验证。续轮失败保留原待答状态。 |
| L24 | 通过 | teaching-content.ts 的 scope、rules、key 和 reusable 限制复用范围。仅共享绑定发布来源的译文，进程内上限 256 条，有效期一小时。 |
| L25 | 通过 | 教学语言与内容 171、189，缓存复用、变更版本、失败后重试、同一待处理请求合并。合并使用同一用例内的模拟流，未并行运行测试。 |
| L26 | 通过 | application-assessment.service.ts:292、357、414。结构化决策、对话与翻译共用本轮计数和截止信号。回归核对旧版预算耗尽时不透出外文。 |
| L27 | 通过 | application-dialogue.ts:978 及 Assessment 多轮 292。确认纠正后不先拼接原题讲解，教师纠正只出现一次。 |
| L28 | 通过 | 教学语言与内容 224，已给 1-x 时拒绝再次索取相同结果，退回解释或应用题。 |
| L29 | 通过 | 鹰鸽回归 78，学生仅表示不知道组成关系时不确诊。 |
| L30 | 通过 | 同一用例加入“必须知道各有多少只，否则无法列方程”的明确推理及受控匹配证据，进入对应卡。 |
| L31 | 通过 | 真实输入判为 suspected，同一目标继续澄清，保留首次尝试、提示与已问问题。 |
| L32 | 通过 | Assessment 多轮 325、343，保存 resumeGoal，原步骤不在计划顺序内也能返回，不提前结算。 |
| L33 | 通过 | Assessment 多轮 343，强制模型重复旧提示，回退到不同问题。 |
| L34 | 通过 | 本地只读读取 Modeling life_202612141824 的 24 张卡及两条历史输出。整卡范围 [0,266) 和片段 [82,229) 均无原英文句残留，回读逐字一致。 |
| L35 | 本轮相关回归通过 | 原答回放 112、鹰鸽回归 R01–R07、既有 K/S/A 服务端和 Portal 接口用例。Assessment 多轮 595 覆盖本地 HTTP 新请求回退与旧会话续接。历史 UI 验收不在本轮复跑范围。 |
| L36 | 通过 | 按排序后的路径和文件内容计算 SHA-256。以下三个目录的 TS、JS、样式和 JSON 文件共 758 个，改前改后摘要一致。 |

| 源码目录 | 文件数 | SHA-256 前 16 位 |
| --- | ---: | --- |
| Backoffice-dev/client/src | 272 | cbc501a844c17b3e |
| LearningGuidePortal-dev/components | 183 | 1cf0b2cf4742ccfb |
| LearningGuidePortal-dev/app | 303 | a68482ca17f23219 |

### V2 验证记录与交接

- 首轮服务端 365 项中 7 项失败。返工处理普通入口多余的结束标记、旧协议流式前缀、插问返回语言、已确认纠正被原题证据阻断。第二轮 367 项全部通过。逐项审查后补齐被打断的原步骤和 Parent 跨语言场景，末轮 12 组 369 项全部通过。各轮不累加。
- Portal 首次启动在沙箱中因 tsx 读取用户信息报 uv_os_get_passwd ENOMEM，退出码 1，峰值 51.49 MiB，未执行测试。保持 3 GiB 护栏，通过审批后缩小范围依次运行 15 项与 2 项，全部通过。
- Backoffice-dev/server 依次执行 `node node_modules/eslint/bin/eslint.js <下列18个文件>`、`node node_modules/typescript/bin/tsc --noEmit --pretty false --module nodenext --moduleResolution nodenext --resolvePackageJsonExports --esModuleInterop --isolatedModules --emitDecoratorMetadata --experimentalDecorators --target ES2023 --skipLibCheck --strict --forceConsistentCasingInFileNames --noFallthroughCasesInSwitch src/types/word-extractor.d.ts <下列18个文件>`、`node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --no-cache --silent --runTestsByPath <下列12个测试文件>`。末轮新增改动的 4 个文件重新检查 ESLint，全部 18 个文件重新定向检查类型。按 tsconfig 用 TypeScript createProgram 对 13 个实现文件及依赖内存编译，产出 77 个 JS 模块，0 诊断，无构建文件落盘。末轮类型检查、测试、编译峰值分别为 1075.41、471.13、570.33 MiB。
- 服务端测试文件相对 server 目录为 `src/ai/application-assessment.service.spec.ts`、`src/ai/tutor/application-recovery.spec.ts`、`src/ai/tutor/application-dialogue.spec.ts`、`src/ai/tutor/application-teaching.spec.ts`、`src/ai/tutor/assessment-socratic.spec.ts`、`src/ai/tutor/socratic-dialogue.spec.ts`、`src/ai/tutor/socratic-core.spec.ts`、`src/ks/contract/application-plan.spec.ts`、`src/ai/tutor/teaching-content.spec.ts`、`src/common/approved-translation.spec.ts`、`src/ai/ai-chat.service.spec.ts`、`src/ai/tutor/socratic-guidance.spec.ts`。
- LearningGuidePortal-dev 执行 ESLint 与 TypeScript createProgram 定向检查下列 3 个文件及依赖，1900 个源文件，0 诊断。依次执行 `node.exe --max-old-space-size=800 --import tsx --require ./scripts/register-tsconfig-paths.cjs --import ./app/api/ai-tutor/route.ts --import ./app/api/ai-tutor/feedback/route.ts --test --test-concurrency=1 tests/unit/application-assessment-api.test.ts tests/unit/ks-tutor-client.test.ts` 和 `node.exe --max-old-space-size=800 --import tsx --require ./scripts/register-tsconfig-paths.cjs --test --test-concurrency=1 tests/unit/application-assessment-worker.test.ts`。
- 手测请在本地新会话验证两种语言的教师答案是否忠实完整，并核对已披露的原文。在中文会话中输入“对手是老鹰，组成关系不知道”应先澄清。随后明确主张必须知道两种鸟的数量时，再观察真实模型选择的卡片和证据。进入 Professor QA 后依次试用“查看问题原文”“查看答案原文”“重新翻译”“请继续用英文”，核对未披露答案、提示次数和原题返回点。真实模型表现与耗时、Token 费用仍待记录。
- 未更改页面、数据库结构、配置、依赖或发布快照。旧会话没有可靠的原文范围时仅提示不可定位。普通入口签名状态过长时优先保留待答状态，舍弃可选原文范围。未部署，未覆盖正在使用的 dist。

### V2 本轮文件清单

- Backoffice-dev/docs/AI_tutor/Assessment_Socratic_Unification.md
- Backoffice-dev/server 下的 `src/ai/tutor/teaching-content.ts`、`src/ai/tutor/teaching-language.ts`、`src/ai/tutor/teaching-content.spec.ts`、`src/ai/tutor/assessment-socratic.ts`、`src/ai/tutor/application-explanation.ts`、`src/ai/tutor/application-dialogue.ts`、`src/ai/tutor/socratic-trace.ts`、`src/ai/tutor/socratic-guidance.ts`、`src/ai/tutor/socratic-correction.ts`、`src/ai/tutor/socratic-dialogue.ts`、`src/ai/application-assessment.service.ts`、`src/ai/dto/application-assessment.dto.ts`、`src/ai/ai-chat.service.ts`、`src/ai/ai-chat.service.spec.ts`、`src/ai/application-assessment.service.spec.ts`、`src/ai/tutor/application-recovery.spec.ts`、`src/ai/tutor/assessment-socratic.spec.ts`。
- LearningGuidePortal-dev 下的 `services/applicationTutorService.ts`、`services/ksTutorClient.ts`、`tests/unit/application-assessment-api.test.ts`。

## 12 月 16 日统一 Socratic 反馈与分步教学 V3

以共享教学周期为唯一动作规则。普通入口、教师题、练习、Assessment 原题和评后问答使用同一套判定、反馈、首次提示、二次讲解和证据推进机制。Assessment 只提供原评估、诊断、原题目标与受控依据、历史和版本、综合验证与完成记录。保留既有接口、旧记录和页面。

**基线**　15:04–15:05 本地 Modeling life_202612141824，24 张发布卡。开场“我不知道怎么回答，可以告诉我怎么一步一步的计算”诊断为 no_attempt。首次答错确实命中无教师题的 Shared gain counted twice，提示没有评价。改正后 task 被提前结算。生成下一问两次 invalid_question，降级到双方平均适应度，随后“我不知道”又降级到抽象提示。修改前见 question-cycle.ts:69、socratic-guidance.ts:224、socratic-dialogue.ts:995、application-dialogue.ts:918、1181。

| 阶段 | 实施及验证方式 |
| --- | --- |
| 1 共享对话 | 统一判断、反馈与披露。将当前回答质量、待答问题、已提示和已讲解分开记录。每次只问一个问题。核对 U01–U08。 |
| 2 目标证据 | 共享步骤状态和证据合并规则。课程内容给出可核验的步骤、提示和局部依据。通过原始对话和完整作答对照，核对 U09–U14。 |
| 3 接入和兼容 | 保留两端入口及 Assessment 业务边界，复用语言、原文、暂停恢复和判题记录。核对 U15–U18。 |
| 4 复审 | 依次运行定向检查，验证发布版本和本地记录，核对 U19–U20。若披露越界或进度不一致，返工并聚焦复测。未部署，回退时撤回本轮服务端修改，保留原始记录和兼容读取。 |

| 编号 | 验收要求 |
| --- | --- |
| U01 | 同一教学状态、证据和语言在普通与评后入口得到相同反馈、尝试次数和披露动作。统一 question-cycle，禁止新增 Assessment 专用提示次数或反馈策略。 |
| U02 | 学生实质作答后先回应再提问。正确时确认当前步骤，不声称已掌握整个目标。 |
| U03 | 部分正确指出已有进展和缺口，错误明确指出需要修正。不得把未核实的答案夸为接近正确。 |
| U04 | 不知道、提示请求、直接索答和含糊表达不当成确诊误解。无效模型判断不消耗机会。 |
| U05 | 首次未答对给一个针对同一步的提示，不泄露数值、教师答案或后续结论。待答题与首次尝试保留。 |
| U06 | 同题提示后再错或求助，讲解当前步骤及理由。无可靠依据则留在原处，不无限重复同一提示。 |
| U07 | 无待答问题时，确诊的纯误解卡可直接展示教师纠正并安排应用或解释验证。有待答问题先给一次提示。 |
| U08 | 有 Professor QA 时优先教师题，提示后仍错才披露对应答案。保留 Parent、返回和练习。 |
| U09 | 15:04 真实中文错误“每只鸽子的收益是2”命中 Shared gain counted twice，保留原话和 pendingMatch。提示明确区分总量与个体，不给正确数值。 |
| U10 | 随后“收益是1”清除挂起匹配并肯定分食规则。只记录鸽鸽为提示后答对，不重复整卡，不结算 task。 |
| U11 | 随后“我不知道”进入同一步具体提示，不判错、不猜测新误解，不直接要求平均适应度。 |
| U12 | 多步骤目标依据独立步骤证据推进。鹰鸽题先补齐鸽鸽、鸽鹰、鹰鸽、鹰鹰，检验期望计算，证据齐备再进入相遇概率。 |
| U13 | 允许一条完整回答证明多个步骤。缺依据、矛盾、缺项或误算不能越级。由导师讲解的步骤不记为独立掌握。 |
| U14 | 平均适应度从具体概率过渡到变量和加权。降级时只问当前缺口，不重放已失败的抽象问题。 |
| U15 | 反馈、提示、讲解、原文分开处理。中英文同步，保留教师原文、公式和授权范围，不额外插入外语。 |
| U16 | 暂停、查询、恢复、插问、改写和旧会话兼容，纠正后返回原目标及未完成步骤。 |
| U17 | 两入口使用统一判定词汇。决策日志可追溯判定、提示或讲解、匹配和当前步骤，不新增学生原话或教师正文日志。 |
| U18 | Assessment 原始评价、Criteria、诊断、历史、原答、受控参考依据、综合验证、报告与版本隔离继续生效。 |
| U19 | 固化 15:04 原始对话、双入口和失败边界回归。串行运行定向 lint、类型、离线测试和编译，少量真实检查与模拟结果分列。 |
| U20 | 页面零改动，比较两端源码目录改前改后指纹。无数据库结构、依赖、配置或发布数据变更。 |

### V3 逐条复审（2026-12-16）

复审范围为现有服务端和本地会话。以下链接的行号对应本轮源码。运行时两端继续保留各自的身份校验、上下文组装和数据存储。共享层决定如何回应、何时给提示、何时讲解以及如何合并步骤证据。Assessment 另外负责原题的评分、受控参考内容、教学起点、原始目标与收束。旧协议和已在途的旧步骤保留兼容读取能力。

| 编号 | 结果 | 证据和边界 |
| --- | --- | --- |
| U01 | 通过 | [共用判定](../../server/src/ai/tutor/question-cycle.ts#L183)、[共用反馈](../../server/src/ai/tutor/question-cycle.ts#L140)、[共用步骤](../../server/src/ai/tutor/socratic-steps.ts#L22) 在普通入口、教师题和评后路径复用。同一证据下比较两端的展示文本、当前问题与完成状态。 |
| U02 | 通过 | [普通引导](../../server/src/ai/tutor/socratic-guidance.ts#L257) 与 [评后原题](../../server/src/ai/tutor/application-dialogue.ts#L976) 的小步确认。非鹰鸽题也检查 [剩余问题](../../server/src/ai/tutor/socratic-steps.spec.ts#L63)，未完成目标时保留学生贡献。 |
| U03 | 通过 | [质量分档](../../server/src/ai/tutor/question-cycle.ts#L114) 配合针对当前缺口的问题。只使用已核实的具体反馈，其他场景用保守的分档措辞。 |
| U04 | 通过 | [求助和直接索答](../../server/src/ai/tutor/socratic-steps.spec.ts#L255) 与原有 L29–L31、S22。错误、部分正确、求助分开，未核实判定不记掌握。 |
| U05 | 通过 | [首次解释依据命中](../../server/src/ai/tutor/socratic-steps.spec.ts#L36) 先给一次提示，保留首次尝试和原问题。适用于 V2 题目与依据追问。 |
| U06 | 通过 | 同一步后续求助只说明当前情形及原因，再提一个问题。缺证据与冲突沿用 R05。 |
| U07 | 通过 | [无待答的纯误解](../../server/src/ai/tutor/socratic-dialogue.ts#L815) 先展示允许披露的教师纠正再验证。[普通双入口回归](../../server/src/ai/ai-chat.service.spec.ts#L420) 及 U05 确认已有待答时先提示。 |
| U08 | 通过 | [练习](../../server/src/ai/tutor/socratic-dialogue.ts#L962) 和 [教师题](../../server/src/ai/tutor/socratic-dialogue.ts#L1010) 共用反馈，原有 Professor、Parent、应用验证、题目耗尽和恢复回归通过。 |
| U09 | 通过 | [15:04 回放](../../server/src/ai/tutor/socratic-steps.spec.ts#L168) 的错误原话与本地已保存的命中证据一致。离线模拟返回当次匹配 ID，不宣称重新验证了真实模型召回率。 |
| U10 | 通过 | 改正后 dd 记为 prompted，pendingMatch 清除，尚未结算 task，下一问是鸽遇鹰。 |
| U11 | 通过 | “我不知道”保持 dh 并提示理解“不变”对应的变化量。再索答才给出 0 和原因，dh 记为 explained。 |
| U12 | 通过 | [课程步骤](../../server/src/ai/tutor/encounter-steps.ts#L266) 由题目和绑定参考资料共同核验。逐格的顺序为 dd、dh、hd、hh。具体题目有足够证据才使用专门步骤。其他课程通过普通引导的 resolved 或评后 [剩余问题](../../server/src/ai/tutor/application-dialogue.ts#L1250) 判断。 |
| U13 | 通过 | [完整矩阵与反例](../../server/src/ai/tutor/socratic-steps.spec.ts#L236) 核验相遇对象、数值和期望算式。缺项、矛盾、符号错误或只给期望结果不能跳过整个目标。[合并步骤](../../server/src/ai/tutor/question-cycle.ts#L157) 保留教师帮助的影响。 |
| U14 | 通过 | 矩阵齐备后先问 100 只鸟中的 30 只鹰，再过渡到变量、加权和两类平均适应度。示例数量不替换原题数据。 |
| U15 | 通过 | 共享语言与原文处理、L01–L28、双语 Parent 和带提示返回回归通过。教师原文保留在单独内容块。真实翻译质量未在本轮重新实测。 |
| U16 | 通过 | [插问与返回](../../server/src/ai/tutor/assessment-socratic.spec.ts#L377)、[改写和撤回](../../server/src/ai/tutor/assessment-socratic.spec.ts#L782)、旧记录和本地 HTTP 兼容回归。中断恢复不将整项记为已证明。 |
| U17 | 通过 | [判定和步骤](../../server/src/ai/application-assessment.service.ts#L754) 补充 verdict、step、outcome，普通路径复用 SocraticLog。没有新增教师或学生正文日志字段。 |
| U18 | 通过 | 既有原题评分、诊断、绑定、相邻题隔离和支持原题收束的 K/S/A/R/L 范围回归通过。未改原评估、报告、数据库结构或 Portal 代码。 |
| U19 | 本地通过，外部真实模型未完成 | 自动化、绑定版本只读回放、内存编译和差异检查通过。下文单列真实模型请求受阻的原因。 |
| U20 | 通过 | 全文件路径与内容的 SHA-256 前 16 位保持一致。Backoffice-dev/client/src 274 个文件 b509808f3985b4fb，LearningGuidePortal-dev/components 183 个文件 1cf0b2cf4742ccfb，LearningGuidePortal-dev/app 306 个文件 4c2128cebc7835dd。本轮包含目录下所有文件，计数范围比 V2 更广。 |

### V3 验证与返工

- 只读核对 15:04 的 4 条回复、4 条决策事件、教学诊断、发布卡和课程版本。离线服务回放采用测试身份，原诊断的归属校验拒绝了直接复用。随后使用原诊断内容、测试身份和现有 readTeaching 重新构建测试范围，保留原题、版本和参考绑定，未改真实记录。四轮结果依次为 dd 开场、dd 命中并提示、dh 新问题、dh 求助提示。匹配和判题使用固定回包。
- 首轮 13 组 372 项有 5 项未过。修复等价负项表达，更新首次提示和双语插问的受控回包与断言，增加其他学科追问。第二轮 ESLint 在启动前因系统物理或提交内存余量不足被护栏拒绝，无进程峰值。停止该批，核对资源恢复后缩小为返工的 8 个文件，ESLint、类型与 7 组 335 项通过，峰值分别为 1461.73、1059.20、464.39 MiB。余下 6 组 38 项通过。
- 复审发现 basis 第一次解释依据时可能直接进入纠正，改为共享提示周期。新增 1 项，复跑涉及的 8 组 197 项通过，按用例去重后 13 组 374 项全部通过。最终两文件 lint、定向类型、8 组回归、编译峰值分别为 1240.74、375.77、401.41、568.43 MiB。所有命令使用 3 GiB 内存护栏，Jest 单 worker 串行。未重启本地服务或覆盖 dist。
- 外部模型检查没有取得有效判题。沙箱内原案例的请求出现传输错误，任务退出码 1、峰值 271.17 MiB。自动审批拒绝向 OpenRouter 外发涉及真实学员与课程数据的提权请求，未继续使用该数据请求。另用独立编写的分糖果题，无课程、日志或学员数据，外部服务返回 HTTP 403，退出码 1、峰值 143.70 MiB。没有以模拟回包替代真实模型验收，也没有确认外部计费。
- 后端工作目录为 Backoffice-dev/server。先执行 `node node_modules/eslint/bin/eslint.js <本轮文件>`，再执行 `node node_modules/typescript/bin/tsc --noEmit --pretty false --module nodenext --moduleResolution nodenext --resolvePackageJsonExports --esModuleInterop --isolatedModules --emitDecoratorMetadata --experimentalDecorators --target ES2023 --skipLibCheck --strict --forceConsistentCasingInFileNames --noFallthroughCasesInSwitch src/types/word-extractor.d.ts <本轮文件>`。返工后依次缩小为 8 个、2 个变更文件及其依赖。测试命令为 `node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --no-cache --silent --runTestsByPath <测试文件>`。按仓库 tsconfig 用 TypeScript createProgram 对 10 个实现文件及依赖内存编译，78 个 JS 模块，0 诊断。未做全仓构建或页面视觉验收。
- 首轮测试文件为 `src/ai/application-assessment.service.spec.ts`、`src/ai/tutor/application-recovery.spec.ts`、`src/ai/tutor/application-dialogue.spec.ts`、`src/ai/tutor/application-teaching.spec.ts`、`src/ai/tutor/assessment-socratic.spec.ts`、`src/ai/tutor/socratic-dialogue.spec.ts`、`src/ai/tutor/socratic-core.spec.ts`、`src/ks/contract/application-plan.spec.ts`、`src/ai/tutor/teaching-content.spec.ts`、`src/common/approved-translation.spec.ts`、`src/ai/ai-chat.service.spec.ts`、`src/ai/tutor/socratic-guidance.spec.ts`、`src/ai/tutor/socratic-steps.spec.ts`。
- 最后一次聚焦回归为 `src/ai/application-assessment.service.spec.ts`、`src/ai/tutor/application-recovery.spec.ts`、`src/ai/tutor/application-dialogue.spec.ts`、`src/ai/tutor/application-teaching.spec.ts`、`src/ai/tutor/assessment-socratic.spec.ts`、`src/ai/tutor/socratic-core.spec.ts`、`src/ks/contract/application-plan.spec.ts`、`src/ai/tutor/socratic-steps.spec.ts`。

### V3 文件清单

- Backoffice-dev/docs/AI_tutor/Assessment_Socratic_Unification.md
- Backoffice-dev/server 下的 `src/ai/tutor/question-cycle.ts`、`src/ai/tutor/socratic-guidance.ts`、`src/ai/tutor/socratic-dialogue.ts`、`src/ai/tutor/socratic-steps.ts`、`src/ai/tutor/encounter-steps.ts`、`src/ai/tutor/application-explanation.ts`、`src/ai/tutor/application-dialogue.ts`、`src/ai/tutor/assessment-socratic.ts`、`src/ai/tutor/socratic-steps.spec.ts`、`src/ai/tutor/socratic-guidance.spec.ts`、`src/ai/tutor/socratic-dialogue.spec.ts`、`src/ai/tutor/assessment-socratic.spec.ts`、`src/ai/application-assessment.service.ts`、`src/ai/ai-chat.service.ts`、`src/ai/ai-chat.service.spec.ts`。

## 12 月 16 日统一三轮教学与自然反馈 V4

本节细化 S07–S16、U01–U08、U16。一次教学问题由导师发问开始，学生首次完整答对可直接结束。否则导师只协助一次。学生第二次回应后，导师须在第三次发言中给出本题答案、必要理由及下一问，整体目标达成时总结结束。下一问同时开启新周期。需要前置学习或验证时只问新的知识缺口。无待答问题的纯误解仍可直接纠正。教师题与练习独立计轮。

当前问题的求助、索答、请求条件和假设均计回应，不等于判错或误解证据。暂停、摘要、语言、原文、重生成、独立插问及技术失败不计，不重置已协助状态。缺少可靠答案时保留状态，重试原请求，不另要求第三次解题。讲解只覆盖当前步骤，按 independent、prompted、explained 分开记证据。

**基线**　16:42–17:01 本地鹰鸽实际会话，四小题均在规定次数内结束。七次回应出现三次相同提示前缀、两次“这题答错了”。询问让出比例的假设被确诊为收益归属颠倒，询问题目条件被判错。收益比较缺失数值，匹配服务不可用，不能推断没有误解卡。

| 顺序 | 工作与验证 |
| --- | --- |
| 1 | 先记录本轮标准及基线，保留旧版记录。 |
| 2 | 共享 question-cycle、分步、普通引导、教师题、练习和原题适配统一结束动作，检查 V01–V12。 |
| 3 | 分离求助、假设、学生证据与历史匹配，检查 V13–V15、V22–V28。 |
| 4 | 同次判题提供具体反馈，授权教师内容独立展示，检查 V16–V21。 |
| 5 | 补齐条件、阶段小结和下一步，检查 V29–V35。 |
| 6 | 两入口回放 15:04 和 16:42 实际输入，保留旧误解、翻译、故障用例。按 lint、类型、离线单测顺序串行验证，核对页面指纹及 V01–V38。发现偏差返工。 |

| 编号 | 验收标准 |
| --- | --- |
| V01 | 普通 Socratic、Assessment、Professor QA、Practice 共用教学周期 |
| V02 | 每个独立问题最多两次学生回应 |
| V03 | 同一问题最多一次协助 |
| V04 | 第一次完整答对，确认答案并推进 |
| V05 | 第一次未完整答对，反馈并协助，不泄露答案 |
| V06 | 第二次答对，必须明确正确答案，不能只说答对了 |
| V07 | 第二次答错，明确正确答案及必要理由 |
| V08 | 第二次求助、不理解、请求条件、索答或不知道，直接讲解 |
| V09 | 第三轮不得继续提示当前问题 |
| V10 | 同一回复结束本题并提出下一问，目标完成时收束 |
| V11 | 改写、澄清、切换误解卡不能重置同一问题的机会 |
| V12 | 技术故障不消耗机会，不编造答案，恢复后继续原周期 |
| V13 | 求助和困惑不能直接评价为答错 |
| V14 | 询问题目条件时，优先回应所缺条件 |
| V15 | 部分正确时指出具体进展和缺口 |
| V16 | 明确错误时解释具体差异，避免空泛判错 |
| V17 | 无依据不肯定 |
| V18 | 不连续重复相同通用判错模板 |
| V19 | 第二次回应后的反馈、讲解和下一问自然衔接 |
| V20 | 中英文遵循相同反馈原则 |
| V21 | 不新增独立模型润色调用 |
| V22 | 假设、引述、询问条件不能仅凭关键词确诊误解 |
| V23 | 确诊必须有真实学生认知证据 |
| V24 | 求助不能继承不可信的挂起误解 |
| V25 | 误解处理不能延长当前问题的三轮周期 |
| V26 | 无待答题时，纯误解允许直接纠正并进入验证 |
| V27 | Professor QA 保留授权、原文、翻译及披露条件 |
| V28 | Parent 和误解返回不得重复开启已结束问题 |
| V29 | 小题完成不等于整个教学目标完成 |
| V30 | 完整学生证据可以覆盖多个步骤 |
| V31 | 导师讲解的答案不计独立掌握 |
| V32 | 必要的阶段总结只包含已完成且有依据的内容 |
| V33 | 状态切换不得重问已完成问题 |
| V34 | 原批改、Prompt、Criteria、受控参考、诊断、原答、历史、动态目标、版本、报告与按需 Synthesis 独立保留 |
| V35 | 暂停、恢复、查询、翻译、撤回和重新生成保持周期一致 |
| V36 | 16:42 至 17:01 实际七次学生回应全部回归 |
| V37 | 原有有效回归及新增测试通过，真实模型和模拟验证分列 |
| V38 | 页面、数据库结构、配置、依赖和发布数据零改动 |

### V4 逐项复审（2026-12-16）

本地服务端验收范围为共享教学决策、受控模型输出、既有发布数据的只读回放与代码差异。以下“通过”仅针对该范围。自然语言的任意改写、真实模型每次的判断与实际交互体验仍有不确定性。

| 编号 | 结果 | 复审证据 |
| --- | --- | --- |
| V01 | 通过 | 共享 questionStep 决定动作，教师题、练习和两个分步入口都覆盖 [question-cycle.ts 第 228 行](../../server/src/ai/tutor/question-cycle.ts#L228) |
| V02 | 通过 | 七次输入经过四题，最多两次回应 [socratic-steps.spec.ts 第 353 行](../../server/src/ai/tutor/socratic-steps.spec.ts#L353) |
| V03 | 通过 | 同题一次提示，旧提示状态不再追加澄清 [application-recovery.spec.ts 第 78 行](../../server/src/ai/tutor/application-recovery.spec.ts#L78) |
| V04 | 通过 | 鸽鸽首次答对确认个体收益 1 并推进 [socratic-steps.spec.ts 第 178 行](../../server/src/ai/tutor/socratic-steps.spec.ts#L178) |
| V05 | 通过 | 首次错误只说明总量与个体的区别 [socratic-steps.spec.ts 第 178 行](../../server/src/ai/tutor/socratic-steps.spec.ts#L178) |
| V06 | 通过 | 提示后改正返回本题教师答案，保留 prompted [assessment-socratic.spec.ts 第 445 行](../../server/src/ai/tutor/assessment-socratic.spec.ts#L445) |
| V07 | 通过 | 鹰拿到 1 后解释独占收益 +2 [socratic-steps.spec.ts 第 353 行](../../server/src/ai/tutor/socratic-steps.spec.ts#L353) |
| V08 | 通过 | 复合求助和教师题索要条件直接收口 [assessment-socratic.spec.ts 第 462 行](../../server/src/ai/tutor/assessment-socratic.spec.ts#L462) |
| V09 | 通过 | 中英文求助覆盖两次回应上限 [socratic-steps.spec.ts 第 435 行](../../server/src/ai/tutor/socratic-steps.spec.ts#L435) |
| V10 | 通过 | 完成综合验证或最后一个平均适应度步骤后不再追问 [assessment-socratic.spec.ts 第 363 行](../../server/src/ai/tutor/assessment-socratic.spec.ts#L363) |
| V11 | 通过 | 拦截已问题及常见改写，误解验证只返回下一缺口 [socratic-guidance.spec.ts 第 153 行](../../server/src/ai/tutor/socratic-guidance.spec.ts#L153) |
| V12 | 通过 | 无效输出、缺依据、判题失败保留原进度 [socratic-dialogue.spec.ts 第 787 行](../../server/src/ai/tutor/socratic-dialogue.spec.ts#L787) |
| V13 | 通过 | 我不太理解归入求助，覆盖模型误判 [question-cycle.ts 第 82 行](../../server/src/ai/tutor/question-cycle.ts#L82) |
| V14 | 通过 | 先说明全部食物和生存率条件再解释零收益 [socratic-steps.spec.ts 第 353 行](../../server/src/ai/tutor/socratic-steps.spec.ts#L353) |
| V15 | 通过 | 认可鹰收益更高及除法正确，分别补数值、损失 [encounter-steps.ts 第 329 行](../../server/src/ai/tutor/encounter-steps.ts#L329) |
| V16 | 通过 | 通过具体条件或解释指出错误，去除直接判错前缀 [question-cycle.ts 第 151 行](../../server/src/ai/tutor/question-cycle.ts#L151) |
| V17 | 通过 | 仅使用核验过的局部事实和可定位的学生片段 [question-cycle.ts 第 135 行](../../server/src/ai/tutor/question-cycle.ts#L135) |
| V18 | 通过 | 七次输入未再出现两个重复判错模板 [socratic-steps.spec.ts 第 353 行](../../server/src/ai/tutor/socratic-steps.spec.ts#L353) |
| V19 | 通过 | 同一消息完成局部讲解、阶段衔接及唯一下一问 [socratic-steps.ts 第 24 行](../../server/src/ai/tutor/socratic-steps.ts#L24) |
| V20 | 通过 | 中英文比较、求助及最后一步收束 [socratic-steps.spec.ts 第 292 行](../../server/src/ai/tutor/socratic-steps.spec.ts#L292) |
| V21 | 通过 | 复用判题证据和本地反馈，不增加润色请求。普通误解切换时若须核实原题答案，可调用已有的课程依据判题 [socratic-dialogue.ts 第 833 行](../../server/src/ai/tutor/socratic-dialogue.ts#L833) |
| V22 | 通过 | 假设和求助从学生断言中排除 [socratic-core.ts 第 55 行](../../server/src/ai/tutor/socratic-core.ts#L55) |
| V23 | 通过 | 引用和真实个人推理分开验证 [application-teaching.spec.ts 第 289 行](../../server/src/ai/tutor/application-teaching.spec.ts#L289) |
| V24 | 通过 | 保存过的假设即使已有 pendingMatch 也不能复用 [socratic-steps.spec.ts 第 401 行](../../server/src/ai/tutor/socratic-steps.spec.ts#L401) |
| V25 | 通过 | 误解切换前结束本题，保留下一个未完成步骤 [socratic-dialogue.spec.ts 第 310 行](../../server/src/ai/tutor/socratic-dialogue.spec.ts#L310) |
| V26 | 通过 | 纯纠正先展示再进入独立应用题 [assessment-socratic.spec.ts 第 324 行](../../server/src/ai/tutor/assessment-socratic.spec.ts#L324) |
| V27 | 通过 | 教师原文授权、按语言展示与答案回查 [assessment-socratic.spec.ts 第 169 行](../../server/src/ai/tutor/assessment-socratic.spec.ts#L169) |
| V28 | 通过 | 多级前置问题返回，已关闭步骤不再重复结算 [assessment-socratic.spec.ts 第 716 行](../../server/src/ai/tutor/assessment-socratic.spec.ts#L716) |
| V29 | 通过 | 提示后答对一个单元不结算整体目标 [socratic-steps.spec.ts 第 178 行](../../server/src/ai/tutor/socratic-steps.spec.ts#L178) |
| V30 | 通过 | 完整证据可覆盖多个单元，负号与错误算式受检 [socratic-steps.spec.ts 第 246 行](../../server/src/ai/tutor/socratic-steps.spec.ts#L246) |
| V31 | 通过 | 导师讲解单元和整体 task 均保留 explained [socratic-steps.spec.ts 第 353 行](../../server/src/ai/tutor/socratic-steps.spec.ts#L353) |
| V32 | 通过 | 四种收益完成后一次展示矩阵，不提前泄露 [encounter-steps.ts 第 337 行](../../server/src/ai/tutor/encounter-steps.ts#L337) |
| V33 | 通过 | 原题完成后不重新开启 Synthesis，纠正返回只取下一问 [assessment-socratic.spec.ts 第 363 行](../../server/src/ai/tutor/assessment-socratic.spec.ts#L363) |
| V34 | 通过 | 原评价、题目范围、诊断及版本复用旧回归，保留受控综合验证 [application-teaching.spec.ts 第 97 行](../../server/src/ai/tutor/application-teaching.spec.ts#L97) |
| V35 | 通过 | 暂停、回顾、插问、语言、撤回和改写由原状态恢复 [assessment-socratic.spec.ts 第 815 行](../../server/src/ai/tutor/assessment-socratic.spec.ts#L815) |
| V36 | 通过 | 保存七条学生原话，另以绑定数据独立回放三条路径 [socratic-steps.spec.ts 第 353 行](../../server/src/ai/tutor/socratic-steps.spec.ts#L353) |
| V37 | 通过 | 串行定向回归、编译和历史数据回放结果见下表 |
| V38 | 通过 | 两端页面指纹一致，修改范围见下方清单 |

### V4 验证记录

- 本地已保存数据取自 16:42:14 启动的评估。核对八条导师日志与评估绑定的发布版本、课程版本，以及同一发布包中的 24 张已批准误解卡。只读加载原题、实际参考答案、原始回答、历史状态与判定。复用旧判定作为输入，分别执行 Assessment 连续回放、逐轮加载旧状态和普通引导，三条路径的七次文本一致，未向外部服务发送会话。最初回放脚本将记录数组当成单一对象，修正读取后通过，最终代码再次回放通过。
- 七次依次为独立答对、条件假设提示、请求条件后讲解、方向正确提示、收益纠正、除法部分正确提示、期望讲解。最后进入相遇概率。旧误解没有被继承。此前匹配服务不可用的历史轮次未据此推断真实语义召回率。
- 离线首轮 377/381，返工比例提示、分层返回、预期文案和测试夹具后 381/382。修正模拟讲解所在轮次后 382/382。逐项检查发现最后的综合验证和平均适应度仍可能多问，返工并新增两例。以下只列最终结果，不累加。
- 真实模型没有新增请求。离线结果不证明线上生成质量，不代表新版本已经部署。未启动常驻服务。

| 按顺序检查 | 结果 | 护栏峰值 MiB |
| --- | --- | ---: |
| ESLint 定向检查下列 14 个服务端文件 | 通过 | 1515.83 |
| tsc --noEmit 严格模式，定向根文件及依赖 | 通过 | 1056.31 |
| Jest --runInBand --no-cache --silent --runTestsByPath | 13 组 384 项全部通过 | 488.08 |
| 根据 tsconfig 内存编译 11 个实现入口 | 78 个 JS 模块，0 诊断 | 567.30 |

Jest 文件位于 Backoffice-dev/server。执行 `node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --no-cache --silent --runTestsByPath`，依次指定以下路径。

```text
src/ai/application-assessment.service.spec.ts
src/ai/tutor/application-recovery.spec.ts
src/ai/tutor/application-dialogue.spec.ts
src/ai/tutor/application-teaching.spec.ts
src/ai/tutor/assessment-socratic.spec.ts
src/ai/tutor/socratic-dialogue.spec.ts
src/ai/tutor/socratic-core.spec.ts
src/ks/contract/application-plan.spec.ts
src/ai/tutor/teaching-content.spec.ts
src/common/approved-translation.spec.ts
src/ai/ai-chat.service.spec.ts
src/ai/tutor/socratic-guidance.spec.ts
src/ai/tutor/socratic-steps.spec.ts
```

页面目录按相对路径及内容计算 SHA-256，记录前 16 位，实施前后完全一致。Admin client/src 共 273 个文件，指纹 `3a0017779b1d8c40`。Portal components 共 183 个文件，指纹 `1cf0b2cf4742ccfb`。Portal app 共 306 个文件，指纹 `4c2128cebc7835dd`。未改页面、数据库结构、配置、依赖或发布内容。

### V4 修改清单

本文件及 Backoffice-dev/server 下的以下文件。回退时仅撤回 V4 增量，保留已有工作与原始评估数据。

- `src/ai/tutor/question-cycle.ts`
- `src/ai/tutor/socratic-guidance.ts`
- `src/ai/tutor/socratic-dialogue.ts`
- `src/ai/tutor/socratic-steps.ts`
- `src/ai/tutor/encounter-steps.ts`
- `src/ai/tutor/application-dialogue.ts`
- `src/ai/tutor/assessment-socratic.ts`
- `src/ai/tutor/socratic-steps.spec.ts`
- `src/ai/tutor/socratic-dialogue.spec.ts`
- `src/ai/ai-chat.service.spec.ts`
- `src/ai/tutor/socratic-core.ts`
- `src/ai/tutor/application-recovery.spec.ts`
- `src/ai/tutor/socratic-guidance.spec.ts`
- `src/ai/tutor/assessment-socratic.spec.ts`

## 12 月 16 日统一语义判断、教学目标与可信讲解 V5

沿用 V4 三轮上限和一次协助。先扩展现有判题协议，再接入共享分步、证据核验和恢复。普通 Socratic、评后原题、教师题、练习及误解验证共用意图、证据、反馈和周期。Assessment 保留原始批改、Prompt、Criteria、诊断、受控参考、原答、历史错误、动态目标、绑定版本、报告隔离及按需 Synthesis。不改页面、数据结构表、配置或依赖。

**基线**　18:02–18:14 本地 19 次回应。第 5、9 次的表述不足以证明模型选中的特定误解，第 15 次明确颠倒扰动方向，第 17 次比例颠倒但没有推导，无法断定是解对变量后分错对象。第 18 次“我不会写”被判错，两次讲解均因 inconsistent_math 被拒绝，候选遗漏均衡推导与最终归属。日志未记录被拒正文，无法断定具体哪个算式触发。第 19 次故障反馈被重新判题。原流程还存在验证题返回丢步骤、汇总把目标当题号的问题。

| 阶段 | 改动与验收方法 |
| --- | --- |
| 1 语义与误解 | 在 question-cycle 定义共用语义协议，原有模型请求同时返回意图、有效片段及缺口等信息。程序校验证据、处理显式控制和保守回退。对照 W01–W08、W18，覆盖矛盾判定、混合意图和教师卡。 |
| 2 教学进度 | 用 socratic-steps、encounter-steps 维护子题，Assessment 仅调度目标、承接卡片和保存进度。核对前后状态与逐题结果，验证 W09–W11、W19。 |
| 3 可信讲解 | application-step-evidence 选取授权范围内完整推导。核实题干、收益、方程和解的一致性后才使用受控计算。缺依据保留待讲解状态，下一次继续讲解。检查 W12–W17 的正确及反例。 |
| 4 回放与复核 | 19 条输入逐字保留，按历史问题复核关键分支，并从开场连续回放修复后的路径。路径分歧时按新的待答题判断。另测中英文变体和无关课程。依次检查 lint、类型、串行 Jest、页面指纹，复查 W01–W20，未通过项返工。离线固定回包与真实模型效果分开记录。 |

新增状态为可选字段。旧记录保留已有完成证据，缺少逐题历史时不虚构题号。旧版请求兼容原判题协议。回退时撤回本节服务端变更，保留评估与作答记录。出现错误披露、题目重复或进度异常时先按保存状态回放对应分支。

| 编号 | 验收标准 |
| --- | --- |
| W01 | 两入口及教师题、练习复用同一语义与质量协议，兼容旧回包，不加独立分类或润色调用。 |
| W02 | 不依赖固定措辞，未列举的求助表达可由已有判题结果识别。 |
| W03 | 困惑、正确片段和错误主张可同时存在，只认可已核实的学生原话，指出缺口。 |
| W04 | “我不会写”“我不理解差值”“可以给详细点的信息吗”得到针对性协助或讲解，不作错误判断。 |
| W05 | “你怎么死机了”等技术反馈不判题、不计次、不确诊。 |
| W06 | 只有明确的本人推断可确诊。相关概念、数值、反向比例不能证明特定成因，拒绝第 5、9、17 次误判。 |
| W07 | 同一题的可信误解证据在随后求助时有效，第 15、16 次联测。纠正、假设及不可信旧证据不继承。 |
| W08 | 首答完整可结束，否则只协助一次，第二次回应给正确答案和理由并换题或结束。 |
| W09 | 卡片或验证题返回后恢复未完成子题，已结算的目标进入下一目标第一步。 |
| W10 | 1-X 不能独自证明双方平均适应度，分别完成权重、鹰和鸽子两式。 |
| W11 | 本题求得混合均衡后才进入稳定性教学，稳定性说明差值以及两侧方向。 |
| W12 | Synthesis 能获取实际参考中的完整均衡方程及最终归属，前置题不提前泄露。 |
| W13 | 有相应依据的 2.5、1.5 代数中间式通过核验。 |
| W14 | 鹰 1/3、鸽子 2/3 的错误归属不能通过最终核验。 |
| W15 | 对本题数字相同但变量、符号、归属错误的讲解予以拒绝。 |
| W16 | 已到披露时机且依据完整可信时优先使用受控讲解，冲突或缺失时不猜答案。 |
| W17 | 讲解失败不记完成，保留待讲解动作。恢复不要求第三次解题，不把普通判题失败当作待讲解。 |
| W18 | 不机械引用整句错误回答，不重复相同教师纠正，保留授权原文与翻译机制。 |
| W19 | 按实际结束的问题区分独立答对、提示后答对和教师讲解，验证题独立计入，旧记录不冒充逐题记录。 |
| W20 | 19 条实际输入全覆盖，双入口与中英文变体离线回归通过，旧回归可用，页面指纹不变。 |

### V5 本地逐项复审

以下结论针对本轮代码、固定回包和本地记录回放。实际课堂模型的召回、语言自然度、实时延迟和费用仍需另行观察。

| 编号 | 本地结果 | 验收证据 |
| --- | --- | --- |
| W01 | 通过 | [服务判题](../../server/src/ai/application-assessment.service.spec.ts#L454) 验证一请求接收 intent 和 insufficient。普通引导、教师验证、练习和原题使用 [共享判断](../../server/src/ai/tutor/question-cycle.ts#L273)。旧协议三种 verdict 的断言仍通过。 |
| W02 | 通过 | [中英文变体](../../server/src/ai/tutor/socratic-steps.spec.ts#L757) 提供未列举的自然表达和语义结果，两个入口都按求助处理。覆盖程序对模型意图的使用。 |
| W03 | 通过 | 第 13 条只确认“老鹰是x，鸽子是1-x”。混合正确和错误主张时，只显示学生回答中已核实的正确部分。 |
| W04 | 通过 | 第 3 条提示食物条件，第 16 条说明适应度差，第 18 条讲解原题。三条判定均为 insufficient。 |
| W05 | 通过 | 第 19 条及英文故障反馈保留状态，不新增成绩或误解。[教师题故障](../../server/src/ai/tutor/assessment-socratic.spec.ts#L243) 保留首次作答。 |
| W06 | 通过 | [证据约束](../../server/src/ai/tutor/socratic-core.ts#L81) 核对学生推断。第 5、9、17 条即使传入原卡和原话也不确诊。 |
| W07 | 通过 | [历史分支](../../server/src/ai/tutor/socratic-steps.spec.ts#L687) 第 15 条颠倒方向，第 16 条求助仍使用同一题证据。V22–25 的假设及撤销回归通过。 |
| W08 | 通过 | [完整回放](../../server/src/ai/tutor/socratic-steps.spec.ts#L562) 检查逐次待答状态和双入口文本。第二次回应后给当前答案及下一问。核实[数值和理由](../../server/src/ai/tutor/socratic-steps.spec.ts#L641)可跨两次回应合并。 |
| W09 | 通过 | [步骤恢复](../../server/src/ai/tutor/application-dialogue.ts#L1651) 从卡片回到 reasoning 的 chance 子题，保留原先未结束的步骤。已结束的验证题只计一次。 |
| W10 | 通过 | 旧状态仅有比例证据时补齐未验证的相遇概率，再到鹰和鸽子。完整路径中只答 1-X 未提前关闭 reasoning。 |
| W11 | 通过 | [共用方程及方向步骤](../../server/src/ai/tutor/encounter-steps.ts#L350) 先求出 x，再检查两侧差值和变化方向。原第 14 条进入 direction。 |
| W12 | 通过 | 实际原题 Synthesis 候选含 R28、R29、R33、R34、R35、R36。task 不提前提供解。 |
| W13 | 通过 | [纯公式证据](../../server/src/ai/tutor/application-step-evidence.ts#L182) 与原文和权重对应。对本地第 19 条原讲解及分别补入两个正确中间式的版本核验，三者均通过。 |
| W14 | 通过 | 同一份证据下，将原讲解改为鹰 1/3、鸽子 2/3，返回 inconsistent_math。 |
| W15 | 通过 | [数学反例](../../server/src/ai/tutor/socratic-steps.spec.ts#L799) 覆盖错变量、错符号、对调函数、英文倒装和错误物种。 |
| W16 | 通过 | [局部推导](../../server/src/ai/tutor/encounter-steps.ts#L268) 检查题干、收益、均衡解和最终归属。将参考中鹰的比例改为 ⅓ 后禁止该路径。本地第 18 条直接完成讲解，不重试生成。 |
| W17 | 通过 | [故障恢复](../../server/src/ai/tutor/socratic-steps.spec.ts#L872) 讲解不可核实时未记完成。下次直接讲解并总结，未请求判题。仅有旧 recovery 次数或普通判题失败不会被当作待讲解指令。 |
| W18 | 通过 | [验证题](../../server/src/ai/tutor/socratic-dialogue.spec.ts#L247) 不复述整句错误答案，拒绝“非常好！ [1]”并使用已授权依据。已有原文、翻译和披露时机用例通过。 |
| W19 | 通过 | [逐题总结](../../server/src/ai/tutor/application-coaching.ts#L126) 使用独立记录。新路径中前两问独立答对，补充两次求助收尾后第 3 至 11 问均由导师讲解。验证题单独覆盖提示后答对。无逐题历史的旧 V2 会话只列目标数量。 |
| W20 | 通过 | [19 条原话](../../server/src/ai/tutor/socratic-steps.spec.ts#L467) 与本地保存的同一次评估按序逐字比较，19/19 一致。普通及评后双入口、原有回归、中英文变体及页面检查均通过。 |

### V5 验证与返工

- 对照 18:02 开始的本地评估和绑定发布版本，核实原卡名、问题、状态和参考。固定原匹配候选及受控判题，单独回放第 3、5、9、12–19 条的历史分支。历史第 18 条可直接结题。历史第 19 条从旧故障状态独立验证，旧记录没有明确待讲解标志，保留进度。新故障记录按 W17 自动恢复。
- 连续回放在第 5 条拒绝误诊后与原路线分开。第 7 条起按新的问题判断，19 条结束时停在原题综合验证。为核对最终总结，测试额外提供两次合成求助，与 19 条原话分列。原第 7、11 条另按原验证题核对。测试不修改真实会话。
- 首轮 390 项有 5 项未过。保留旧协议摘要格式，更新与 W18 冲突的旧错答复述断言。补回无作答诊断，按缺失证据验证相遇概率，并为恢复用例提供相关参考。聚焦 7 组 174 项通过。实际记录复查发现纯算式缺少检索词，补充表达式对应关系和冲突反例。新增服务测试的回包缺少附加目标空字段，修正后该组 72 项通过。再补充第 7、11 条的数值和理由验收。
- 在 Backoffice-dev/server 中通过现有 3 GiB 内存护栏串行运行。最终 `node node_modules/eslint/bin/eslint.js <下列 15 个文件>`、`node node_modules/typescript/bin/tsc --noEmit --strict ... <下列 15 个文件>` 通过。类型检查使用 NodeNext、ES2023、装饰器元数据、isolatedModules、skipLibCheck 及 src/types/word-extractor.d.ts。峰值分别为 1464.05 和 544.12 MiB。
- 最终 `node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --no-cache --silent --runTestsByPath src/ai/application-assessment.service.spec.ts src/ai/tutor/application-recovery.spec.ts src/ai/tutor/application-dialogue.spec.ts src/ai/tutor/application-teaching.spec.ts src/ai/tutor/assessment-socratic.spec.ts src/ai/tutor/socratic-dialogue.spec.ts src/ai/tutor/socratic-core.spec.ts src/ks/contract/application-plan.spec.ts src/ai/tutor/teaching-content.spec.ts src/common/approved-translation.spec.ts src/ai/ai-chat.service.spec.ts src/ai/tutor/socratic-guidance.spec.ts src/ai/tutor/socratic-steps.spec.ts` 通过，13 组 392 项，峰值 490.29 MiB。包含本地 HTTP 的新旧协议及恢复检查。按 tsconfig 使用 TypeScript createProgram 对 11 个生产入口内存编译，输出 64 个 JS 模块、零错误，峰值 557.07 MiB。未覆盖 dist。
- 页面文件路径及内容 SHA-256 前 16 位前后一致。Backoffice-dev/client/src 273 个文件 11f515b6c513c9e9，LearningGuidePortal-dev/components 183 个文件 1cf0b2cf4742ccfb，LearningGuidePortal-dev/app 306 个文件 4c2128cebc7835dd。未修改页面、课程发布、原批改、评估记录、数据库结构、配置或依赖。未启动常驻服务。
- 本次没有请求外部模型，没有执行 Figma 对比、浏览器视觉验收或真实发布回退。真实模型由用户手测。上述 20 项为本地 V5 验收范围，旧文档中依赖外部证据的事项仍保留原状态。

### V5 文件清单

- Backoffice-dev/docs/AI_tutor/Assessment_Socratic_Unification.md
- Backoffice-dev/server 下的 `src/ai/tutor/question-cycle.ts`、`src/ai/tutor/socratic-guidance.ts`、`src/ai/tutor/socratic-dialogue.ts`、`src/ai/tutor/socratic-steps.ts`、`src/ai/tutor/encounter-steps.ts`、`src/ai/tutor/application-dialogue.ts`、`src/ai/tutor/assessment-socratic.ts`、`src/ai/tutor/socratic-steps.spec.ts`、`src/ai/tutor/socratic-core.ts`、`src/ai/tutor/assessment-socratic.spec.ts`、`src/ai/tutor/application-coaching.ts`、`src/ai/tutor/application-step-evidence.ts`、`src/ai/application-assessment.service.ts`、`src/ai/tutor/socratic-dialogue.spec.ts`、`src/ai/application-assessment.service.spec.ts`。

## 12 月 17 日统一学生语义理解与评估可靠性 V6

先固定实际故障，再让原有模型请求分析作答。AI 根据问题、学习目标、既有证据及课程知识理解学生意图。程序核验原话、来源、数学事实、披露时机和教学状态。Assessment 专属部分继续负责原始批改、Prompt、Criteria、受控参考、版本、诊断、原答和历史错误、动态目标、按需综合验证及报告隔离。普通对话、评后对话、教授题、前置知识、误解验证和练习共用教学判断。页面与教师维护流程保持原样。

**基线**　10:32:21–10:33:11 的原答为“通过计算，应该是1/3的鹰和2/3的鸽子”。四次生成均以 stop 结束，c1–c3 已保存，c4 的可见评语每次均触发 unsafeReason。旧 collectBatch 会舍弃整行，Worker 达到四次上限。日志未保存被拒评语，测试使用明确标为模拟的风险内容。V5 中的示例直接命中、特定卡名规则和纯结论正则可能先于语义分析决定教学动作，本节取代与 X01–X26 冲突的旧捷径。

| 阶段 | 实施与复核 |
| --- | --- |
| 1 共享分析 | 在 student-response-analysis 定义一次请求中的意图、作答形式、主张、推理及正确、错误、缺失和困惑片段。用原话校验区分学生陈述与实际展示。检查 X01–05。 |
| 2 原始批改 | 在 application-assessment.service、application-batch 和 application-teaching 分别核对各维度结果和过程的证据。前序错误不重复归因。检查 X06–09。 |
| 3 评价与展示 | 先核实评分，再决定展示原评语或按实际评分使用受控表达。私有分析和原始证据不进入公开反馈。检查 X13–14、X18。 |
| 4 分类恢复 | 评语可本地修复时直接处理，其他问题只补缺失或冲突的维度。沿用 Portal 已保存的 accepted、issues、绑定校验和四次调用上限。检查 X15、X21。 |
| 5 误解 | 卡名及原文用于召回。模型比较主张、推理与教师纠正，区分无关、相关、疑似和明确误解。仅在 ID 和原话可核实时确诊。检查 X10–12。 |
| 6 教学 | 共享语义结果与 question-cycle 对接。首答完整可结束，否则只协助一次，第二次回应给正确答案和理由并换题或结束。技术问题不计次。检查 X19–20、X22。 |
| 7 披露 | 在已有请求中标注评语直接或间接披露风险，程序继续限制输出。后续教学按原授权时机披露。检查 X16–17。 |
| 8 验证 | 依次执行 lint、类型、串行离线回归、内存编译、记录及页面指纹复核。对照 X01–26 返工。固定模型输出测试业务行为，真实模型理解、自然度、延迟和成本单列。检查 X23–26。 |

**兼容与回退**　保留原接口和历史会话，旧数据缺失新字段时沿用兼容处理，不补造学生证据。部署前如发现串题、越权披露或进度丢失，回退本次服务端逻辑，按原绑定回放。无需删除或重写原始作答。无数据库、依赖或页面迁移。

| 编号 | 验收标准 | 优先级 |
| --- | --- | --- |
| X01 | Assessment 与所有 Socratic 入口采用同一语义协议 | P0 |
| X02 | 同义改写得到一致判断 | P0 |
| X03 | 相同关键词下区分肯定、否定、假设与引述 | P0 |
| X04 | 区分声称计算与实际展示推理 | P0 |
| X05 | 区分无作答、只有结论、部分推理及完整推理 | P0 |
| X06 | 未展示的能力记为未知，不直接判错 | P0 |
| X07 | 结论正确不能证明过程正确 | P0 |
| X08 | 结论错误不能推断全部推理错误 | P0 |
| X09 | 区分前序错误传播和新的独立错误 | P0 |
| X10 | 确诊误解必须有该学生的有效认知证据 | P0 |
| X11 | 卡名、关键词及示例原文命中不能独立确诊 | P0 |
| X12 | 新增或改名的教师卡可参与判断，无需改代码 | P0 |
| X13 | 评语异常保留其他已核实维度 | P0 |
| X14 | 可恢复的评语问题不阻断报告 | P0 |
| X15 | 按错误原因修复，保留重试上限和版本隔离 | P0 |
| X16 | 区分引用学生原答与直接泄露参考答案 | P0 |
| X17 | 识别无数字的间接答案泄露 | P0 |
| X18 | 缺失、矛盾或不可核实的评分不得编造 | P0 |
| X19 | 技术故障不消耗学生作答机会 | P0 |
| X20 | 保留 V5 三轮、自然反馈、授权原文和翻译 | P0 |
| X21 | 回归 272ca1aa-aa87-484e-8bc4-f9e3a1cddaa6 的四次 c4.unsafeReason | P0 |
| X22 | 保留此前 19 条实答及其他有效回归 | P0 |
| X23 | 中文、英文及混合表述采用一致语义判断 | P1 |
| X24 | 跨课程、跨学科、不同方法和新教师资料可用 | P0 |
| X25 | 正常判题不新增独立语义分类请求 | P1 |
| X26 | 页面、原始评估、课程绑定及数据隔离保持不变 | P0 |

### V6 本地逐项复审（2026-12-17）

验收范围为本地实现、固定模型输出下的业务行为、现有课程记录只读回放与页面不变性。下表的“通过”仅指该范围。模型理解准确率、语言自然度、真实网络耗时和 Token 成本留给用户手测。没有调用外部模型或改写失败记录。

| 编号 | 本地复审 | 核对结果与证据 |
| --- | --- | --- |
| X01 | 通过 | 同一份 analysis 字段、意图归一及证据验证用于 v4 原答、Socratic 引导、教授题和评后判题。保留 v2/v3 旧评分接口。 [socratic-dialogue.ts](../../server/src/ai/tutor/socratic-dialogue.ts#L783) |
| X02 | 通过 | 同一求助语义配合多种表达，第一次提示，第二次讲解。固定语义输出验证动作一致性。 [student-response-analysis.spec.ts](../../server/src/ai/tutor/student-response-analysis.spec.ts#L16) |
| X03 | 通过 | 相同主张分别标为断言、引述、否认、假设、撤回或提问，即使模型另选 explicit 也不能越过证据检查。 [student-response-analysis.spec.ts](../../server/src/ai/tutor/student-response-analysis.spec.ts#L16) |
| X04 | 通过 | 原答声称计算但无推导，claimedCalculation 为真且 reasoning 为空，计算能力保持未知。 [application-semantic.spec.ts](../../server/src/ai/application-semantic.spec.ts#L77) |
| X05 | 通过 | 覆盖 no_attempt、conclusion_only、partial_reasoning、complete_reasoning 与混合回答，保留可核实的正确部分。 [student-response-analysis.ts](../../server/src/ai/tutor/student-response-analysis.ts#L104) |
| X06 | 通过 | 未见结果与未见过程分别降为 unknown，空白作答不触发误解卡。 [application-semantic.spec.ts](../../server/src/ai/application-semantic.spec.ts#L77) |
| X07 | 通过 | 结论有据但方法未展示的用例得到 correct / unknown。 [application-semantic.spec.ts](../../server/src/ai/application-semantic.spec.ts#L77) |
| X08 | 通过 | 结果有误但过程有依据的维度可得到 incorrect / correct。 [application-semantic.spec.ts](../../server/src/ai/application-semantic.spec.ts#L77) |
| X09 | 通过 | 已有前序错误导致的后续过程不重复判错，循环引用被拒绝。 [application-semantic.spec.ts](../../server/src/ai/application-semantic.spec.ts#L77) |
| X10 | 通过 | 候选 ID、当前学生的可核对原话、断言、推理和错误片段共同支持才确诊。独立的新误解不覆盖当前题的评分。 [assessment-socratic.spec.ts](../../server/src/ai/tutor/assessment-socratic.spec.ts#L813) |
| X11 | 通过 | 示例只影响候选顺序。原文相同但模型不可用时不披露纠正。已移除按特定卡名判断推理的分支。 [socratic-dialogue.spec.ts](../../server/src/ai/tutor/socratic-dialogue.spec.ts#L111) |
| X12 | 通过 | 动态载入教师卡的 ID、描述和纠正，使用新卡、不同语言及不依赖标题的证据用例。 [application-candidates.ts](../../server/src/ai/tutor/application-candidates.ts#L11) |
| X13 | 通过 | 仅 c4 不可靠时保留前三项，忽略重试中对已核实维度的改写。 [application-semantic.spec.ts](../../server/src/ai/application-semantic.spec.ts#L77) |
| X14 | 通过 | 可靠评分配上风险评语时本地重写，报告的证据与建议分别表述，不因修复文案增加模型调用。 [application-batch.ts](../../server/src/ai/application-batch.ts#L136) |
| X15 | 通过 | 只请求缺失维度并传入具体修复指令。保留 Worker 的四次上限、绑定校验、截断与过滤处理。 [application-assessment.service.spec.ts](../../server/src/ai/application-assessment.service.spec.ts#L1098) |
| X16 | 通过 | 分类记录 student_quote 与 direct，公开字段均不复述数值。误标为安全时仍检查答案及数值披露。 [application-semantic.spec.ts](../../server/src/ai/application-semantic.spec.ts#L77) |
| X17 | 通过 | 模拟不含数字的互换提示。含推导时按 indirect 拦截，不含推导时只使用受控反馈，摘要同样受限。 [application-semantic.spec.ts](../../server/src/ai/application-semantic.spec.ts#L77) |
| X18 | 通过 | 无效状态、伪造原话、重复审计、结论与原话标注冲突均不补造评分，问题未解决时不产出完整报告。 [application-semantic.spec.ts](../../server/src/ai/application-semantic.spec.ts#L77) |
| X19 | 通过 | 新表述的技术投诉以及首答、再答遇到判题服务失败均保留答题机会。 [application-recovery.spec.ts](../../server/src/ai/tutor/application-recovery.spec.ts#L324) |
| X20 | 通过 | 三轮时序、混合回答、求助不批错、教师原文与译文权限的旧用例通过。 [ai-chat.service.spec.ts](../../server/src/ai/ai-chat.service.spec.ts#L210) |
| X21 | 通过 | 复核四条 stop 与 c4.unsafeReason。模拟四种评语风险和最后一次补收。只读载入原题、原答、原绑定参考及四个维度，验证整批和补收都完成。 [application-assessment.service.spec.ts](../../server/src/ai/application-assessment.service.spec.ts#L1098) |
| X22 | 通过 | 19 条实答在新语义和旧响应下分别回放，每条核对两入口文案和步骤，技术投诉不推进。 [socratic-steps.spec.ts](../../server/src/ai/tutor/socratic-steps.spec.ts#L575) |
| X23 | 通过 | 中英文及混合求助都按统一协议判为求助，保留翻译及语言切换测试。 [student-response-analysis.spec.ts](../../server/src/ai/tutor/student-response-analysis.spec.ts#L16) |
| X24 | 通过 | 用文件编码、经济学、叙述者、数学建模及不同学科 Prompt 检查证据和路由，不绑定课程或卡名。 [student-response-analysis.spec.ts](../../server/src/ai/tutor/student-response-analysis.spec.ts#L16) |
| X25 | 通过 | v4 和 Worker 在原请求返回分析。评后当前题把候选误解合入判题，实测最后一项补收只请求一次。原文示例也需语义确认，原先零调用的捷径不再适用。 [application-dialogue.ts](../../server/src/ai/tutor/application-dialogue.ts#L198) |
| X26 | 通过 | 前后页面哈希相同。只读验证既有失败记录，未改历史评价、发布绑定或数据库。原始证据与私有分析不进公开反馈。 [application-teaching.spec.ts](../../server/src/ai/tutor/application-teaching.spec.ts#L335) |

#### 返工与验证

- 首次串行回归 402/419。修复旧评分 Schema 的兼容问题、候选召回范围和错误结论处理。更新仍假设原文直接确诊或判题零调用的用例，使其显式提供语义证据。原有 19 条学生原文未改。
- 第二轮 415/420。将同一条回答中与当前题无关的新误解单独处理，修正带自然反馈的提示衔接，补齐测试的结构化响应。
- 第三轮 421/421。复核时发现公开证据与评语重复，已分别表达并增加泄露和判题失败的回归。最终 16 套、425/425 通过。
- 在 Backoffice-dev/server 使用 3 GiB 内存护栏逐条执行。ESLint 检查本节 22 个文件，TypeScript 严格模式 `tsc --noEmit` 检查同一范围及依赖，均无错误。Jest 使用 `--runInBand --no-cache --silent --runTestsByPath`。按仓库 tsconfig 用 TypeScript API 对 12 个业务入口及依赖内存编译，输出 65 个 JS 模块，零诊断，未写入构建产物。
- 本地记录仍为 serviceUnavailable。Portal 会清空进度快照中的 evidence，无法据此复原模型原始回包。回放用原题、原答和实际绑定参考，按保存的维度名称构造计划，以模拟评分生成前三行再验证补收。c4 得到 incorrect / unknown。公开证据为“原答给出了结论，尚未展示可核对的推理。”评语为“你给出的结果不符合题目要求。没有展示计算过程，暂时无法判断原因。”
- 页面目录的文件计数和 SHA-256 前 16 位在实施前后相同。Backoffice client/src 为 273 个、`11f515b6c513c9e9`，Portal components 为 183 个、`1cf0b2cf4742ccfb`，Portal app 为 306 个、`4c2128cebc7835dd`。未启动开发服务、未改页面、未发布。

#### V6 服务端改动清单

- [src/ai/tutor/question-cycle.ts](../../server/src/ai/tutor/question-cycle.ts#L266)
- [src/ai/tutor/socratic-guidance.ts](../../server/src/ai/tutor/socratic-guidance.ts#L175)
- [src/ai/tutor/socratic-dialogue.ts](../../server/src/ai/tutor/socratic-dialogue.ts#L783)
- [src/ai/tutor/socratic-steps.ts](../../server/src/ai/tutor/socratic-steps.ts#L24)
- [src/ai/tutor/application-dialogue.ts](../../server/src/ai/tutor/application-dialogue.ts#L198)
- [src/ai/tutor/socratic-steps.spec.ts](../../server/src/ai/tutor/socratic-steps.spec.ts#L575)
- [src/ai/tutor/socratic-core.ts](../../server/src/ai/tutor/socratic-core.ts#L109)
- [src/ai/tutor/assessment-socratic.spec.ts](../../server/src/ai/tutor/assessment-socratic.spec.ts#L813)
- [src/ai/application-assessment.service.ts](../../server/src/ai/application-assessment.service.ts#L86)
- [src/ai/tutor/socratic-dialogue.spec.ts](../../server/src/ai/tutor/socratic-dialogue.spec.ts#L111)
- [src/ai/application-assessment.service.spec.ts](../../server/src/ai/application-assessment.service.spec.ts#L1098)
- [src/ai/application-batch.ts](../../server/src/ai/application-batch.ts#L136)
- [src/ai/application-semantic.spec.ts](../../server/src/ai/application-semantic.spec.ts#L77)
- [src/ai/ai-chat.service.spec.ts](../../server/src/ai/ai-chat.service.spec.ts#L210)
- [src/ai/tutor/student-response.fixture.ts](../../server/src/ai/tutor/student-response.fixture.ts#L2)
- [src/ai/tutor/student-response-analysis.ts](../../server/src/ai/tutor/student-response-analysis.ts#L104)
- [src/ai/tutor/student-response-analysis.spec.ts](../../server/src/ai/tutor/student-response-analysis.spec.ts#L16)
- [src/ai/tutor/application-candidates.ts](../../server/src/ai/tutor/application-candidates.ts#L11)
- [src/ai/tutor/application-teaching.ts](../../server/src/ai/tutor/application-teaching.ts#L101)
- [src/ai/tutor/application-teaching.spec.ts](../../server/src/ai/tutor/application-teaching.spec.ts#L335)
- [src/ai/tutor/application-evidence.ts](../../server/src/ai/tutor/application-evidence.ts#L63)
- [src/ai/tutor/application-recovery.spec.ts](../../server/src/ai/tutor/application-recovery.spec.ts#L324)

串行回归文件如下，路径相对 Backoffice-dev/server。

```text
src/ai/application-assessment.service.spec.ts
src/ai/tutor/application-recovery.spec.ts
src/ai/tutor/application-dialogue.spec.ts
src/ai/tutor/application-teaching.spec.ts
src/ai/tutor/assessment-socratic.spec.ts
src/ai/tutor/socratic-dialogue.spec.ts
src/ai/tutor/socratic-core.spec.ts
src/ks/contract/application-plan.spec.ts
src/ai/tutor/teaching-content.spec.ts
src/common/approved-translation.spec.ts
src/ai/ai-chat.service.spec.ts
src/ai/tutor/socratic-guidance.spec.ts
src/ai/tutor/socratic-steps.spec.ts
src/ai/application-batch.spec.ts
src/ai/application-semantic.spec.ts
src/ai/tutor/student-response-analysis.spec.ts
```

## 12 月 17 日 V6 后续待修复项

### RENDER-01　对话预渲染与最终显示中的公式源码外露

**状态**　已修复并通过 V6.1 本地回归，详见下方 B01–B12 复审记录。此项在 V6 本地复审后发现，未计入此前 26 项通过记录。

**实测样例**　用户提供的 11:41 鹰鸽题截图中，同一条 AI 回复的变量 `x` 已正确排版，两个含百分号的行内公式仍显示美元符号。保留以下原句作为回归输入。

```text
答对了。
随机选择时，每只鸟机会相同。鹰占 $30/100=30%$，所以遇到鹰的概率也是 $30%$。
如果鹰占整个种群的比例是 $x$，遇到鸽子的概率怎样表示？
```

**排查结果**　核对保存文本后复现了末尾转义单元无法闭合行内公式的问题。旧解析只识别第三个变量。另一个风险是数学段内未转义的百分号会被 TeX 作为注释处理。已覆盖两种输入并逐字符检查流式预览。原始网络分片时序无法从截图还原。

**验收标准**

- 原句的两个百分比表达式和变量均正确显示。保留百分号，不向学生显示公式定界符或转义源码。
- 流式输出在公式中间断开时，未闭合片段不闪现源码，完整文本不丢失、不重复、不吞掉后续提问。输出结束、刷新及历史重开后显示一致。
- 普通 Socratic 与 Assessment AI Tutor 均覆盖中英文、同段多公式、行内与独立公式、分数、上下标、已转义和未转义的百分号。普通文本中的百分比、货币金额和代码示例保持原意。
- 用真实渲染结果核验，保留截图或录屏。修复须覆盖同类输入，不针对鹰鸽题或特定数值做替换。

## 12 月 17 日 V6.1 教学开场与公式显示

在 V6 基线上先固定两条实测输入，按下列步骤串行实施。每次教学任务首次有效提问时，用同一条消息简短预告教学方向。沿用现有教学循环、页面和数据格式。公式修复覆盖 RENDER-01。

**现状与样例**　[教学计划](../../server/src/ai/tutor/application-dialogue.ts#L378) 会将已展示能力、诊断目标和原题综合验证合成路线。实际记录首问为“你是根据题目中的哪个条件确定这个比例的？”，起点 basis 在后续路线之外。预告需要兼顾这个起点。示例为“你已经给出了比例。我们先看看你的判断依据，再分析相遇收益和平均适应度，最后求出平衡比例并检验它是否稳定。”另一个实测样例见上方 RENDER-01。保存消息中的两个公式实际为 `$30/100=30\%$` 和 `$30\%$`，旧解析仅识别了第三个 `$x$`。

| 阶段 | 实施与验证 |
| --- | --- |
| 1 固定基线 | 核对已保存的原文、真实第一问及旧版 425 项回归。保持 V6 记录，新增验收单独记账。 |
| 2 共享开场 | 新增 socratic-opening，复用已有语义和计划。按可确认的学习目标合并为通常 2–4 个阶段，只有一项时不凑数。建议中文 50–120 字，英文 30–70 词，不含首问。 |
| 3 适配入口 | Assessment 提供诊断、实际起点和剩余目标。普通引导沿用当前主题、教学状态和已有模型判断。教授题与纠正场景沿用授权内容。禁止把卡名、参考答案或学生自由文本直接拼入预告。 |
| 4 状态与降级 | 预告不进入判题键、已完成进度、提示次数或原文定位。切换语言、重试及中途插问不重发。技术失败或完成时不强行预告。缺失目标时只预告已知方向或保留首问。 |
| 5 公式识别 | 仅在数学片段规范百分号，允许末尾转义，保护代码和货币。保留原始 Markdown 与历史数据。 |
| 6 流式预览 | 对累积的临时消息仅渲染安全前缀，完整分片交给正式解析器。两端使用同一组实测和边界样例，避免公式源码闪现。 |
| 7 验证 | 内存护栏下依次执行 lint、类型检查、单进程回归、构建与浏览器渲染。核对中英文、历史重开及页面结构。模型自然度由真实对话另验。 |
| 8 复审 | 逐条复核 A01–C08，失败返工后再验并说明范围。本次本地交付不发布。若预告影响判题或渲染损坏正文，可分别撤回展示逻辑，不迁移记录。 |

| 编号 | 验收标准 |
| --- | --- |
| A01 | 新任务首次开场展示教学方向 |
| A02 | 预告对应实际起点和剩余计划 |
| A03 | 承接学生作答证据或求助语义 |
| A04 | 不再规划已经完成的阶段 |
| A05 | 不提前泄露答案、数值或内部字段 |
| A06 | 不在预告中披露误解纠正 |
| A07 | 只提一道教学问题 |
| A08 | 不额外消耗学生作答次数 |
| A09 | 保留单次协助和三轮结束 |
| A10 | 允许根据后续表现调整路线 |
| A11 | 恢复、重试、切换语言不重复开场 |
| A12 | 普通与 Assessment 共用开场逻辑 |
| A13 | 支持中英文和不同学科 |
| A14 | 预告无法生成时保留首问 |
| A15 | 已掌握可以直接结束 |
| A16 | 保留教师原文和翻译权限 |
| B01 | 复现并修复截图中的三个公式 |
| B02 | 支持转义字符结尾的公式 |
| B03 | 数学百分号只转义一次 |
| B04 | 同段多个公式不串联 |
| B05 | 支持分数、上下标和复杂表达式 |
| B06 | 流式预览暂存未闭合公式 |
| B07 | 跨分片拼接不丢字、不重复 |
| B08 | 完整预览与正式显示一致 |
| B09 | 刷新与历史回放显示正常 |
| B10 | 金额、普通百分比和代码保持原意 |
| B11 | Portal 和 Backoffice 同类入口表现一致 |
| B12 | 用浏览器实际渲染并检查截图 |
| C01 | 保留 V6 的 425 项回归，开场文案断言可按新要求更新 |
| C02 | 保留此前 19 条实答回放 |
| C03 | 保留 272ca1aa 评分故障回归 |
| C04 | 保留语义分析及误解证据规则 |
| C05 | 保留 Assessment 独有能力 |
| C06 | 不改页面布局和视觉设计 |
| C07 | 不改写历史答题、评价和课程绑定 |
| C08 | 不新增独立预告模型请求 |

### V6.1 本地逐项复审

| 编号 | 结果 | 证据及边界 |
| --- | --- | --- |
| A01 | 通过 | [共享开场](../../server/src/ai/tutor/socratic-opening.ts#L16) 将预告和首问合并为一条回复。 |
| A02 | 通过 | [实际首问回归](../../server/src/ai/application-assessment.service.spec.ts#L185) 中，判断依据排在相遇、适应度、平衡和稳定之前。 |
| A03 | 通过 | 复用 answerCondition、answerForm 和 demonstrated，区分只有结论、未尝试和部分推理。未尝试时不判错。 |
| A04 | 通过 | 过滤已展示的后续目标。只剩稳定性时不重讲前面的相遇和计算。 |
| A05 | 通过 | 阶段来自受控文案。测试注入的数值、内部键和非法自由文本未出现在预告中。 |
| A06 | 通过 | 卡片预告只说明澄清与检验方向，纠正内容和教授答案仍由原披露策略控制。 |
| A07 | 通过 | 实测开场仅有一个问号，预告不产生第二道问题。 |
| A08 | 通过 | state.question 保持原题，prompted 为 false，recap 不含预告。 |
| A09 | 通过 | 原有首答、一次协助、次答后讲解及转题的服务测试继续通过。 |
| A10 | 通过 | 只读取路线，不锁定题数或改写计划、判定、后续转题逻辑。测试核对路线输入未变。 |
| A11 | 通过 | 恢复时读取已有状态。重生成、提示、翻译请求、插问不增加预告。首次翻译失败保留原重试路径。 |
| A12 | 通过 | 普通引导、教师卡片、Assessment 首问及完成后新话题复用同一函数。 |
| A13 | 通过 | 中文科学题、英文历史材料、通用推理与教师卡片已覆盖。语言按交付目标选择。 |
| A14 | 通过 | 未知焦点使用通用描述，超长或空回复保留原文。 |
| A15 | 通过 | 初次已完成和技术失败分支不强加教学计划。完成后另开普通话题仍可获得预告。 |
| A16 | 通过 | 教师内容继续按权限提供。核对教师原文段落、授权翻译和翻译失败处理。 |
| B01 | 通过 | 两端按 11:41 保存原文回放，两个百分比与 x 共生成三个 KaTeX 节点。 |
| B02 | 通过 | 行内定界符识别完整转义单元，末尾的 `\%` 可以紧接闭合符。 |
| B03 | 通过 | 只处理数学段内未转义的百分号。已转义的百分号保持单次转义。 |
| B04 | 通过 | 同段及相邻公式分开输出，不合并为双美元公式。 |
| B05 | 通过 | 分数、平方、下标、矩阵和独立公式样例通过。 |
| B06 | 通过 | 逐个前缀检查行内、独立及反斜线定界公式，包含小数中途断开。 |
| B07 | 通过 | 回放原文全部 86 个非空前缀。原始消息累积完整，末尾问题保留。 |
| B08 | 通过 | 两端完整预览与最终消息生成的答案 HTML 一致。 |
| B09 | 通过 | 序列化保存文本后刷新 Chromium 页面，重新挂载正式组件读取该文本，HTML 与首次一致。 |
| B10 | 通过 | 金额、普通百分比、行内代码、围栏代码与纯文本复制测试通过。 |
| B11 | 通过 | Portal 课程、Assessment 和学习小组接入共享预览。Backoffice 聊天和回放共用数学解析。 |
| B12 | 通过 | Chromium 分别在两端验证 702 px 中文界面和 375 px 英文界面。已查看截图，未见定界符外露或水平溢出。 |
| C01 | 通过 | 原 16 个套件保留，新增 1 个开场套件 6 项，共 431 项通过。 |
| C02 | 通过 | [19 条原始作答](../../server/src/ai/tutor/socratic-steps.spec.ts#L575) 按顺序在两种判定输入下回放。 |
| C03 | 通过 | [原评分故障](../../server/src/ai/application-semantic.spec.ts#L4) 和对应服务回归通过。 |
| C04 | 通过 | 复用语义判定和证据要求。openingFocus 仅控制预告用语，不参与评分、答题意图或确诊。 |
| C05 | 通过 | 原题评价、诊断、维度、受控参考答案、补充历史、综合验证和课程版本绑定继续走原有服务。 |
| C06 | 通过 | 本次仅修改消息内容和解析，未改组件层级、样式、布局或视觉设计。 |
| C07 | 通过 | 原始 Markdown、评估报告和历史记录不回写。没有数据迁移。 |
| C08 | 通过 | 复用现有决策响应或计划，实测首问检查 completeStructured 调用数为零。 |

#### 返工和验证范围

- [普通对话](../../server/src/ai/ai-chat.service.ts#L2417) 和 [Assessment](../../server/src/ai/application-assessment.service.ts#L806) 在交付时加入开场，见 [开场测试](../../server/src/ai/tutor/socratic-opening.spec.ts#L6)。旧会话沿用已有版本绑定，未迁移历史。
- 首次服务端回归 426/431。5 个断言仍要求开场只有首问。更新为同时验证预告与原问题，保留状态及调用次数检查。补齐 Assessment 完成后重新开启话题的处理。
- Portal 有 2 个测试仍在 TutorChat 直接查找渲染与复制逻辑。改为沿 TutorMessage 核验，并检查 Assessment 和学习小组的流式入口。增加小数未闭合时的保护。
- [Portal 回归](../../../LearningGuidePortal-dev/tests/unit/tutor-answer-edges.test.ts#L147) 与 [Backoffice 回归](../../client/tests/ai-test-answer-parity.test.ts#L228) 使用相同保存文本。单独的美元符号与金额开头在流式时可能暂缓显示，最终按完整文本解析。
- 本机 Playwright 使用两端真实组件逐字符回放并重新挂载。另有 Portal 模拟 HTTP 对话测试。截图保留在本次任务的本地可视化目录，文件为 `portal-702.png`、`portal-375.png`、`backoffice-702.png`、`backoffice-375.png`。中英文指界面语言，实测原文始终为中文。
- 使用 3 GiB 内存护栏串行运行。服务端和 Portal 跑 ESLint，Backoffice 客户端跑 oxlint --threads=1。改动范围按各自项目配置执行 TypeScript 检查，均为零诊断。Jest --runInBand 17 套件 431 项。Node --test --test-concurrency=1 通过 Portal 5 文件 43 项和 Backoffice 2 文件 32 项，总计 506 项。
- 服务端 TypeScript 内存编译通过，Backoffice Vite 独立目录构建通过。Portal 单条 npm run build 完成编译后遇到 Node 1250 MiB 堆上限，命令峰值 2399.62 MiB。保持限制，依次执行 npm run build -- --experimental-build-mode compile 和 generate，通过并生成 195 个静态页面。独立核验学习路由的 30 个脚本和 Backoffice 工作区、反馈模块。Portal 生产代码范围单独类型检查退出码为 0，未完成全仓一次性检查。
- 本次 36 项均通过本地功能复审。未调用真实模型、未做 Figma 逐像素比对、已登录环境端到端实测或发布回退演练。线上质量、耗时和 Token 成本未测。本记录不替代发布验收。

## 12 月 17 日 V6.2 上线前稳定性微调

保留 V6.1 教学、页面、评分及存储结构。新增阈值只在业务代码中定义一次。保留现有学习小组及管理员环境变量兼容。暂缓全局模型调度、分布式租约、Worker 扩容和对话存储迁移。现有 Worker 每进程并发 3、每次扫描 6 个、间隔 2 秒，评分及准备最多 4 和 3 次，租约 90 秒，有效期 6 分钟。

### 实施顺序与实测基线

1. 固定真实评估 `2cbd969c-f87a-4161-ba35-5954917ebd25`。北京时间 13:16:56 重新生成，13:17:01、09、13、17、22、26、29、34、38 依次提示和讲解。13:17:42 下一次回答被拒绝。离线回放这 11 次操作，结合后续 13:20:01、11、16 恢复至完成的记录。保留 19 条实答、272ca1aa 评分故障、开场、11:41 公式回归。
2. 复用滑动窗口，用户每课程普通 Socratic、Assessment Tutor、Lecture 分别 30、30、15 次/分钟，个人实时教学跨课程 50 次，重新生成另限每课程 6 次。多层检查只在全部通过时计数。新评分提交每用户每课程 5 次，修复不重复扣减。学习小组每人每场 5 次、整场默认 30 次。管理员每人每课程默认 30 次，批量测试保持每课程 20 次。
3. 复用 eventId、会话版本、重复写入保护。透传 429、剩余毫秒和 Retry-After，区分上游故障。复用现有提示位置。失败不判题，不自动重发学生答案。
4. 在原 GET 上扩展轻量状态模式。验证用户、权限、课程、课节、语言、评估和版本。无进展返回必要状态，有变化返回完整有效进度，按内容识别同数量修正。初次打开、重新进入、最终报告沿用完整读取。最终读取失败只重读，不重评。严禁提前总结、诊断或启动 Tutor。
5. 首次 2 秒，前 10 秒快速查询，之后 3 秒，持续 30 秒无新增结果后 5 秒。有效维度变化重置快查，单纯任务版本不重置。少量抖动不超过正常 5 秒上限。隐藏暂停、可见立即查、请求不重叠、结束停止、服务端指定等待优先。
6. 只增加必要的无正文日志。按 lint、类型、离线串行回归、构建和逐项复审执行。没有实际压力测试或生产容量结论。异常时可独立回退轻量轮询到完整 GET，不迁移数据。

| 编号 | 验收标准 |
| --- | --- |
| A01 | 普通 Socratic 支持每分钟 30 次 |
| A02 | Assessment Tutor 独立支持每分钟 30 次 |
| A03 | Lecture 采用独立额度 |
| A04 | Assessment 原题评分采用独立提交额度 |
| A05 | 不同学生个人额度独立 |
| A06 | 用户总额度及重新生成额度正确生效 |
| A07 | 不同学习小组 Session 额度独立 |
| A08 | 不同管理员手动测试额度独立 |
| A09 | 系统内部语义判断、翻译和修复不额外扣减教学额度 |
| A10 | 本次实际 429 对话完整回归通过 |
| B01 | 首次查询保留 2 秒 |
| B02 | 前 10 秒保留快速查询 |
| B03 | 持续无新增结果后调整为 3 秒 |
| B04 | 正常自动轮询最长等待控制在 5 秒 |
| B05 | 新增有效评分结果后恢复 2 秒快速查询 |
| B06 | 页面后台暂停，恢复可见时立即查询 |
| B07 | 不产生重叠的自动轮询 |
| B08 | 没有新增进展时仅返回轻量状态 |
| B09 | 评分进度变化时按需更新有效结果 |
| B10 | 最终完成或明确失败后停止普通轮询 |
| C01 | 保留当前部分评分结果展示能力 |
| C02 | 新增维度时已完成的维度不丢失 |
| C03 | 评分修复期间已有评价保持可见 |
| C04 | 评分失败后保留有效进度及恢复信息 |
| C05 | 重新打开页面读取完整有效记录 |
| C06 | 不提前生成综合总结 |
| C07 | 不提前生成最终 Teaching Diagnosis |
| C08 | 全部完成后获取正式完整报告 |
| C09 | AI Tutor 启动条件保持原样 |
| C10 | 不改变原题、评价标准、参考答案与课程版本绑定 |
| D01 | 个人 429 正确传递并提供实际剩余等待时间 |
| D02 | 限流和网络异常不消耗教学轮次 |
| D03 | 已完成的重复请求不重复推进教学 |
| D04 | 所有 Socratic 继续共用原有教学逻辑 |
| D05 | AI 语义分析和误解识别保持有效 |
| D06 | 一次协助、三轮结束及知识点推进保持有效 |
| D07 | V6.1 开场和公式回归持续通过 |
| D08 | 不新增配置文件、配置中心和非必要环境变量 |
| D09 | 不修改页面布局及视觉设计，不修改 Helpdesk |
| D10 | 不进行大规模数据迁移，不修改现有数据库 Schema，不引入新依赖 |

### V6.2 本地逐项复审

2026-12-17，40 项本地功能标准逐项复审通过。这里的通过范围为代码核对、模拟时钟、隔离存储、模拟上游的串行回归和构建。没有进行压力测试、真实模型调用、生产 PostgreSQL 多实例验证、线上部署、回退演练或 Figma 像素对比。不能据此推算线上最大并发。

| 编号 | 本地结果 | 核对依据 |
| --- | --- | --- |
| A01 | 通过 | RateLimitService 滑动窗口测试覆盖 Socratic 的第 30、31 次和到期恢复。 |
| A02 | 通过 | 独立 assessment-tutor 窗口覆盖第 30、31 次，R01 对实际 Tutor 入口的用户、课程及渠道做断言。 |
| A03 | 通过 | Lecture 窗口第 16 次受限，普通 Tutor 入口传入登录身份和重新生成标记。 |
| A04 | 通过 | 每用户每课程 5 次，API 第六次返回 429，原版本不变。窗口结束后允许再次提交。 |
| A05 | 通过 | 个人限流和新评分用例均验证同课另一用户仍可使用。 |
| A06 | 通过 | 50 次跨课程总量、6 次跨模式重新生成以及拒绝请求不占用其他窗口均有回归。 |
| A07 | 通过 | 使用服务端 Session ID。独立房间限额测试及原有每人每场 5 次检查。 |
| A08 | 通过 | 从 req.employee 取身份，手动测试按管理员分开，批量测试独立 20 次。 |
| A09 | 通过 | 仅在外层教学请求扣减。评分准备、语义分析、翻译、选择性修复和重复提交复用现有流程。 |
| A10 | 通过 | 2cbd969c 的 11 次操作及后续 3 次恢复按原时间离线回放。13:17:42 可通过，未重发聊天正文。 |
| B01 | 通过 | 模拟时钟验证第 1999 毫秒无请求，第 2000 毫秒发起首次查询。 |
| B02 | 通过 | 0 至 9999 毫秒仍为 2 秒。 |
| B03 | 通过 | 10 秒起基准 3 秒，抖动范围为 2.7 至 3.3 秒。 |
| B04 | 通过 | 30 秒无变化时基准 5 秒，向上封顶。网络错误和服务端指定的等待时间单独处理。 |
| B05 | 通过 | 增加第二个有效维度后实测下一次定时器为 2 秒，同数量修正可被识别，内部版本变化不会重置。 |
| B06 | 通过 | 模拟隐藏 31 秒无请求，恢复可见立即读取。 |
| B07 | 通过 | 单次请求完成后才安排下次，同时触发手动查询和恢复可见仍只有一条在途请求。 |
| B08 | 通过 | GET 状态接口分别用相同版本和相同 progressToken 验证均省略评分正文。 |
| B09 | 通过 | 变更时返回有效快照。接口测试拒绝错误评估 ID，合并测试拒绝旧版本、错 ID 和缺行结果。 |
| B10 | 通过 | 终态切换完整读取，失败只重读。收到完整失败记录后模拟经过 60 秒无新请求，正式报告关闭轮询。 |
| C01 | 通过 | Worker 在正式报告前返回 1 条评价，状态接口只返回可展示内容。 |
| C02 | 通过 | 快照新增第二个维度保留首行，拒绝缺行快照。 |
| C03 | 通过 | repairing 阶段只更新阶段，保留有效评价。选择性修复沿用已有结果。 |
| C04 | 通过 | 失败或断网保留有效行，恢复后获取失败原因。原有 unavailable 及历史恢复用例通过。 |
| C05 | 通过 | 首次进入仍调用完整 GET。双语页面用例和持久化重读覆盖恢复流程。 |
| C06 | 通过 | 部分评分无 result 或 latestResult，轻量接口不返回综合总结。 |
| C07 | 通过 | 未完成时无公开诊断、私有教学数据和任务，未增加模型调用。 |
| C08 | 通过 | Worker 完成后读取完整持久记录，已有报告渲染和恢复用例通过。 |
| C09 | 通过 | 准备中和只有部分结果时启动 Tutor 均返回 409，最终报告后开场可恢复。 |
| C10 | 通过 | 原课节、语言、原题及 Release 绑定回归通过。未修改判分、参考答案选择及目标生成逻辑。 |
| D01 | 通过 | 验证 Nest 错误信封、两个 Tutor 路由和提交接口的毫秒等待与 Retry-After 向上取整，以及中英文提示。 |
| D02 | 通过 | 被拒绝、断流不替换原对话。Assessment 被拒后仍可从原版本启动。 |
| D03 | 通过 | 普通 Tutor 重放相同事件复用原回复 ID，Assessment 保留事件散列和版本校验。 |
| D04 | 通过 | 延用原 Socratic 引擎，未新增对话实现。两条对话路径回归通过。 |
| D05 | 通过 | 语义请求、误解、引用题干、求助、19 条实答和 272ca1aa 评分故障离线回归通过。 |
| D06 | 通过 | 教学步骤和一次协助后收口的既有回归通过。 |
| D07 | 通过 | V6.1 开场、百分号与公式预览、历史公式转义和双语页面回归通过。 |
| D08 | 通过 | 阈值在业务代码中定义，沿用既有管理员及小组配置。没有新增配置文件或环境变量。 |
| D09 | 通过 | 复用既有等待和错误位置，无样式、布局、Helpdesk 变更。 |
| D10 | 通过 | 复用现有表和 JSON 字段。无 Schema、依赖、锁文件或数据迁移。 |

### V6.2 验证与返工记录

- 变更范围 ESLint 和 TypeScript 通过。先修正服务端 5 处格式问题，补齐普通 Tutor 重新生成在断流后沿用事件编号的处理，再检查受影响文件。
- 服务端 Jest 以 `--runInBand --no-cache --silent --runTestsByPath` 运行 21 个套件，463 项通过。Backoffice 客户端以 `node --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1` 运行答案一致性和公式展示两组，32 项通过。
- Portal 以 `node --import tsx --require ./scripts/register-tsconfig-paths.cjs --test --test-concurrency=1` 运行 11 个文件。首轮 59/61。原 API 用例在同一分钟第六次新提交触发预期限流，增加了拒绝响应、版本不变和模拟跨窗口恢复断言。轮询用例修正清理顺序，先注销事件监听再释放模拟页面。两个文件重新检查 lint、类型和 6 项测试均通过，合并未受影响的 55 项，共 61 项通过。包括 Chromium 中两种语言的 Assessment 页面测试。
- 服务端按 tsconfig.build.json 内存编译 416 个 JS 输出，Portal 生产代码范围 823 个根文件类型检查通过。沿用独立输出目录，依次执行 `npm run build -- --experimental-build-mode compile` 和 `npm run build -- --experimental-build-mode generate`，195 个静态页面生成成功。未对正在开发的 .next 目录执行构建。
- 受限执行器的跨会话锁曾阻止两次 lint 启动，均未开始执行，未产生峰值。待释放后缩小检查范围串行完成。Portal 编译和生成峰值分别为 2675.93、1141.24 MiB，均在 3072 MiB 护栏内。
- 原 10 次每课程窗口只留给没有用户身份的兼容请求。已登录个人请求仍受每人每分钟 50 次的跨课程总额约束。模型供应商、数据库和现有评分 Worker 的资源仍会共享。正常间隔以一次请求结束为起点，网络耗时和服务端明确的等待时间另计。状态 GET 仍需鉴权和读取本人的对应评估记录，减少的是重复传输、全课程评估查询和无变化时的请求次数。

### V6.2 本次涉及文件

文件路径分别相对于两个仓库，含已有工作区文件上的局部修改。

**Backoffice-dev**

- `server/src/ai/rate-limit.service.ts`
- `server/src/ai/rate-limit.service.spec.ts`
- `server/src/ai/ai-chat.service.ts`
- `server/src/ai/ai-chat.service.spec.ts`
- `server/src/ai/application-assessment.service.ts`
- `server/src/ai/application-assessment.service.spec.ts`
- `server/src/ai/dto/learner-chat-stream.dto.ts`
- `server/src/common/filters/all-exceptions.filter.ts`
- `server/src/common/filters/all-exceptions.filter.spec.ts`
- `docs/AI_tutor/Assessment_Socratic_Unification.md`

**LearningGuidePortal-dev**

- `contracts/lesson-assessment.ts`
- `contracts/product.ts`
- `services/lessonAssessmentService.ts`
- `repositories/lessonAssessmentRepository.ts`
- `services/ksTutorClient.ts`
- `modules/group-study/service.ts`
- `modules/group-study/runtime.ts`
- `components/portal/tutorChatError.ts`
- `components/portal/ApplicationTutor.tsx`
- `components/portal/TutorChat.tsx`
- `components/portal/PersistedAssessmentDialog.tsx`
- `lib/assessmentPolling.ts`
- `app/api/ai-tutor/route.ts`
- `tests/unit/application-assessment-worker.test.ts`
- `tests/unit/assessment-polling.test.ts`
- `app/api/courses/[courseId]/lessons/[lessonId]/assessments/[kind]/route.ts`
- `app/api/courses/[courseId]/lessons/[lessonId]/assessments/application/evaluate/route.ts`
- `app/api/courses/[courseId]/lessons/[lessonId]/assessments/application/tutor/route.ts`
- `tests/unit/ai-tutor-new-chat.test.ts`
- `tests/unit/application-assessment-api.test.ts`
- `docs/phase1/api-contracts.md`

离线回归文件范围如下，测试进程串行执行。

- 服务端相对 `server/src` 的测试文件为 `ai/application-assessment.service.spec.ts`、`ai/tutor/application-recovery.spec.ts`、`ai/tutor/application-dialogue.spec.ts`、`ai/tutor/application-teaching.spec.ts`、`ai/tutor/assessment-socratic.spec.ts`、`ai/tutor/socratic-dialogue.spec.ts`、`ai/tutor/socratic-core.spec.ts`、`ks/contract/application-plan.spec.ts`、`ai/tutor/teaching-content.spec.ts`、`common/approved-translation.spec.ts`、`ai/ai-chat.service.spec.ts`、`ai/tutor/socratic-guidance.spec.ts`、`ai/tutor/socratic-steps.spec.ts`、`ai/application-batch.spec.ts`、`ai/application-semantic.spec.ts`、`ai/tutor/student-response-analysis.spec.ts`、`ai/tutor/socratic-opening.spec.ts`、`ai/rate-limit.service.spec.ts`、`ai/learner-tutor-scope.spec.ts`、`common/filters/all-exceptions.filter.spec.ts`、`ai/sse-stream.spec.ts`。
- Backoffice 客户端相对 `client/tests` 的测试文件为 `ai-test-answer-parity.test.ts`、`ai-tutor-answer-parts.test.ts`。
- Portal 相对 `tests/unit` 的测试文件为 `assessment-polling.test.ts`、`application-assessment-worker.test.ts`、`application-assessment-api.test.ts`、`application-assessment-page.test.ts`、`ai-tutor-new-chat.test.ts`、`tutor-chat-error.test.ts`、`tutor-answer-edges.test.ts`、`tutor-answer-layer.test.ts`、`tutor-answer-overescaped.test.ts`、`tutor-chat-markdown.test.ts`、`study-group-tutor-answer.test.ts`。

## 验收记录要求

按 lint、类型检查、相关单测、构建和集成检查顺序串行验证。记录每项对应的用例、实测结果、失败与返工。另列真实课程和模型多轮质量、耗时、Token 成本对照，Figma 与浏览器中英文桌面和移动端核对、目标环境冒烟及回退演练。离线夹具不能替代线上或视觉验收。没有证据的项目保留待验，全部满足后才可报告 100%。

## 实施与复审记录（2026-12-16，本地）

本次目标环境按用户最新指定为本地。真实模型多轮质量、实测耗时与 Token 成本由用户手测。本地回归使用受控模型回包，不发起付费推理。测试数据和截图中出现的问答均为夹具。未执行远端发布、数据库迁移或真实学员写入。

### 实际运行方式

- [ApplicationAssessmentService](../../server/src/ai/application-assessment.service.ts#L347) 先核验课程、发布版本、题目和诊断。新版会话使用 `socratic.v2`。对话使用 MAIN 和 SOCRATIC，ASSESSMENT 仅在原答评价和诊断流程生效。维持单轮 60 秒总时限，新协议至多 6 次模型调用，旧协议至多 2 次，单个 Socratic JSON 请求至多 8 秒。次数为上限，非每轮固定成本。
- [Assessment 对话适配](../../server/src/ai/tutor/assessment-socratic.ts#L79) 调用同一个 `runSocraticTurn`，普通插问用 `guidanceRules` 和 `guidedReply`。课程检索排除评估页与旧版含答案的 Q/A 块。定义优先使用已核验的课程 Definition。缺少单独知识库时，原题完成前仅在题内按步骤使用已核验参考依据，完成后可用该次绑定的已发布题目和参考内容继续讨论。
- [原题教学](../../server/src/ai/tutor/application-dialogue.ts#L741) 保留学科、分步证据与数学核验。候选本身不计入掌握。只有有效的当前回答可以调整目标或跳过步骤。模型给出的附加目标须在本题可跳过目标集合内，且有不同于当前步骤证据的学生原话。完整作答可直接收束，其余回到 Synthesis。旧会话仍需原协议，未删除兼容路径。
- [Portal 会话](../../../LearningGuidePortal-dev/services/applicationTutorService.ts#L36) 把原题完成、暂停和继续讨论分开。按用户、课程、课时和 evaluationId 存储，复用 eventId 和 version。Undo 不删除暴露记录，Regenerate 保留教师原题和判定依据，允许安全改写提示。课件仅使用当前可用且与绑定版本一致的已发布资源。学员可选中课件提问，操作快照在当前界面保留，刷新后不保证恢复未提交的操作。
- [Admin 的 AI 测试](../../client/src/pages/AITutor.tsx)和反馈中心保留。应用题评估与评后辅导由 [Portal 学员接口](../../server/src/ai/application-assessment.controller.ts)提供。
- 本地回退演练通过 HTTP 对新请求省略 `dialogueVersion` 来验证 v1，同时对已有 v2 记录继续提交版本与状态。实际回退时保留双协议服务，仅停止给新会话传 v2。禁止把已有 v2 的卡片、提示和返回点当成 v1 状态。演练覆盖协议切换，未替换运行中的服务进程。

### 按条款复核

下表均为本地自动化通过项。共享策略由普通入口测试、Assessment 适配测试与部分双入口同输入对照共同覆盖。不能将其解释为 44 组真实模型逐轮输出已一致。下列后端测试路径相对于 `Backoffice-dev/server/src/ai`，Portal 测试路径相对于 `LearningGuidePortal-dev/tests/unit`。

| 条款 | 已核对内容 | 用例定位 |
| --- | --- | --- |
| K01、K02、K03、K04 | 原答评价与教学分开，解析维度、评分 Prompt、唯一参考来源和邻题隔离 | `application-assessment.service.spec.ts:998,1080,1154,1177,1228` |
| K05、A01、A02、A03、A04、A05、A06、A08 | 诊断起点、无作答、裸结果、根因、跳过已证明内容、全对、复核、完整解答后结束 | `tutor/application-teaching.spec.ts:97` 与 `tutor/application-dialogue.spec.ts:449` |
| K06、K10、A10、A11、A12 | 原答不被覆盖，完成后继续，报告不变，重新提交独立记录 | `application-assessment-api.test.ts:140`、`application-assessment-page.test.ts:232`、`understanding-overview-page.test.ts` |
| K07、A14 | 历史错误不能使本次裸结果确诊，旧记录保留提示进度 | `tutor/assessment-socratic.spec.ts:297,434` |
| K08、K09 | 学生原话可提前完成另一个目标，伪造引用不生效，必要时综合验证 | `tutor/assessment-socratic.spec.ts:399`、`tutor/application-teaching.spec.ts:97` |
| K11、A13、A15、A16 | 绑定原版本、发布后仍取旧依据、无 KS、参考缺失和错误归属 | `application-assessment.service.spec.ts:194,279,1539,1671`、`tutor/assessment-socratic.spec.ts:583` |
| S01、S02、S03、S04、S05 | 唯一示例、转述、否认、跨语种证据、三个难度 | `tutor/assessment-socratic.spec.ts:170,476,490`、`tutor/application-dialogue.spec.ts:149,169` |
| S06、S07、S08、S09、S10、A18 | 无教师题的纠正验证、两次答错或求助、教师独立 Answer | `tutor/assessment-socratic.spec.ts:170,194,338,519` |
| S11、S12、A09、A20 | 两次贡献、矛盾判定、提示与讲解暴露、撤销和重生成后的归因 | `tutor/assessment-socratic.spec.ts:267,282,519,618`、`application-assessment-api.test.ts:164` |
| S13、S14、S15、S16 | Low 错误进入 Parent、优先教师题、两层回溯并返回、先判当前再处理新误解 | `tutor/assessment-socratic.spec.ts:170,519,555`、`tutor/socratic-dialogue.spec.ts:474` |
| S17、S18、S19、S22、A17 | 总结、暂停、恢复、判定不可用、插问定义后回到原题和提示 | `tutor/assessment-socratic.spec.ts:212,225,248,338` |
| S20、S21、S23、S24 | 无卡独立练习、阻止重复和无据练习、耗尽后回到原任务 | `tutor/assessment-socratic.spec.ts:352`、`tutor/socratic-dialogue.spec.ts:581` |
| A07、A19 | 防止泄露后续答案，数值冲突时不输出未经验证的计算 | `tutor/assessment-socratic.spec.ts:325`、`tutor/application-recovery.spec.ts:689,819,861` |
| Admin 与反馈 | AI 测试入口、反馈权限、场景筛选 | `ai-chat.service.spec.ts`、`feedback.controller.spec.ts`、`route-access.spec.ts`、`ai-tutor-feedback.test.tsx` |
| 页面与课件 | 双语浏览器、九组视口、公式、长对话、课件协议、伪造实例拒绝、真实本地队列和用户隔离 | `application-assessment-page.test.ts`、`courseware-tutor.test.ts`、`courseware-card-browser.test.ts`、`understanding-overview-page.test.ts` |

### 返工与复测

1. 首次后端回归 317 项通过、1 项失败。无法判定时的重试文案被存成待答题。改为保留待答题、尝试和原状态，重测暂停、恢复与总结。
2. 补充跨层回溯时发现测试根卡误用了与起点相同的示例，触发多卡歧义。为根卡提供独立示例，保留唯一命中的规则。另修正插问后的提示恢复、跨层讲解归因、旧 Q/A 页隔离和无卡练习核验。
3. Windows 临时目录被测试进程占用，改为在测试切换目录前预加载两个 Tutor Route Handler。播放器 lint 缺少本机已锁定的依赖，从离线 npm 缓存按 lockfile 完整性恢复 cssesc 3.0.0 与 postcss-selector-parser 7.1.7，未改变依赖清单和锁文件。
4. Understanding 浏览器测试仍等待同步批改的错误弹窗。更新测试以接入实际排队、准备、批改、失败保留原答、重新提交、Tutor 流式响应与刷新恢复。双语回归通过，外部模型响应仍为受控夹具。

### 自动验收命令与结果

以下命令均在 Windows 现有 3 GiB 内存护栏内串行执行，省略护栏前缀。Server 和 Client 在各自子目录运行，Portal 构建在工作区根目录运行。复测同一用例只计一次，共 458 项通过。

| 范围 | 检查 | 结果 |
| --- | --- | --- |
| Server | ESLint 涉及的 TypeScript 文件，tsc --noEmit，Jest --runInBand，Nest build 与 write-build-info | 16 组、401 项通过，构建通过 |
| Admin Client | oxlint --threads=1，tsc -b，Node 单线程测试，Vite build | 5 个文件、24 项通过，构建通过，有大分块警告 |
| Portal | 涉及文件 ESLint、全项目 ESLint、lint-player-styles、tsc --noEmit、Node 单线程与 Chromium | 31 项服务与组件测试、2 项双语浏览器集成测试通过。全项目 ESLint 有 15 条警告、0 错误 |
| Portal 构建 | 现有 portal-build-local.cjs 分阶段 compile、类型检查及 generate。最终复核单独使用 .next-ui-check | 构建通过，已生成 BUILD_ID 与 build-identity.json。portal-design.css 有两处 Autoprefixer 兼容性警告 |

<details>
<summary>复现命令（按目录执行，每行单独使用内存护栏）</summary>

```text
Backoffice-dev/server
node node_modules/eslint/bin/eslint.js src/ai/tutor/assessment-socratic.ts src/ai/tutor/application-dialogue.ts src/ai/tutor/question-cycle.ts src/ai/tutor/socratic-dialogue.ts src/ai/application-assessment.service.ts src/ai/dto/application-assessment.dto.ts src/ai/ai.module.ts src/ai/feedback.controller.ts src/backoffice/nest/route-access.ts src/ks/contract/knowledge-client.ts src/ks/prisma-knowledge.client.ts src/ai/tutor/assessment-socratic.spec.ts src/ai/tutor/socratic-core.ts src/ai/feedback.controller.spec.ts src/ai/tutor/application-teaching.spec.ts src/backoffice/tests/route-access.spec.ts
node node_modules/typescript/bin/tsc --noEmit --incremental false --pretty false
node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --no-cache --silent --runTestsByPath src/ai/tutor/assessment-socratic.spec.ts src/ai/tutor/socratic-core.spec.ts src/ai/tutor/socratic-dialogue.spec.ts src/ai/tutor/socratic-guidance.spec.ts src/ai/tutor/application-dialogue.spec.ts src/ai/tutor/application-teaching.spec.ts src/ai/tutor/application-recovery.spec.ts src/ai/application-assessment.service.spec.ts src/ai/ai-chat.service.spec.ts src/ai/feedback.controller.spec.ts src/backoffice/tests/route-access.spec.ts src/ai/tutor/definition-request.spec.ts src/ai/tutor/lecture-teaching.spec.ts src/ai/tutor/course-context.spec.ts src/ks/contract/application-plan.spec.ts src/ks/contract/socratic-package.spec.ts
node node_modules/@nestjs/cli/bin/nest.js build
node scripts/write-build-info.cjs

Backoffice-dev/client
node node_modules/oxlint/bin/oxlint --threads=1 src/pages/AITutor.tsx src/pages/AITutorFeedback.tsx src/api/feedback.ts tests/ai-evaluation.test.tsx tests/ai-tutor-feedback.test.tsx
node node_modules/typescript/bin/tsc -b --pretty false
node --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1 tests/ai-evaluation.test.tsx tests/ai-comparison.test.tsx tests/ai-tutor-feedback.test.tsx tests/i18n-guard.test.ts tests/ai-tutor-undo.test.tsx
node node_modules/vite/bin/vite.js build

LearningGuidePortal-dev
node node_modules/eslint/bin/eslint.js components/portal/ApplicationTutor.tsx components/portal/ApplicationTestDialog.tsx components/portal/PersistedAssessmentDialog.tsx services/ksTutorClient.ts services/applicationTutorService.ts modules/tutor-feedback/service.ts tests/unit/application-assessment-api.test.ts tests/unit/application-assessment-page.test.ts tests/unit/understanding-overview-page.test.ts
node node_modules/typescript/bin/tsc --noEmit --incremental false --pretty false
node scripts/lint-player-styles.mjs
node --import tsx --require ./scripts/register-tsconfig-paths.cjs --import ./app/api/ai-tutor/route.ts --import ./app/api/ai-tutor/feedback/route.ts --test --test-concurrency=1 tests/unit/application-assessment-api.test.ts tests/unit/application-assessment-worker.test.ts tests/unit/ai-tutor-new-chat.test.ts tests/unit/modeling-life-lesson2-assessment-api.test.ts tests/unit/ks-tutor-client.test.ts tests/unit/ai-tutor-feedback.test.ts tests/unit/courseware-tutor.test.ts tests/unit/courseware-card-browser.test.ts
node --import tsx --require ./scripts/register-tsconfig-paths.cjs --test --test-concurrency=1 tests/unit/application-assessment-page.test.ts
node --import tsx --require ./scripts/register-tsconfig-paths.cjs --test --test-concurrency=1 tests/unit/understanding-overview-page.test.ts

Project_LearningGuide
pwsh.exe -NoProfile -Command '$env:NEXT_DIST_DIR=".next-ui-check"; & node.exe --max-old-space-size=768 portal-build-local.cjs; exit $LASTEXITCODE'
```

</details>

浏览器截图位于 Portal 下的 `test-results/application-assessment/` 和 `test-results/understanding-real/`，不提交生成物。

### 本地操作与手测记录

1. 在 Admin 的 AI Tutor 页选择课程与测试版本，打开「AI 测试」，核对普通问答。记录课程、版本和模型。
2. 在 Portal 提交应用题原答，查看维度评价并进入评后辅导。建议分轮输入「不知道」「总结一下」「暂停」「继续」「不知道」。检查中间三次操作不消耗第二次机会。再输入当前教师问题的正确理由，检查 Parent 返回和原题 Synthesis。
3. 分别提交无实质答案、只给结果、部分有理据、完整作答、引用别人说法、否定错误观点和跨语言同义表达的样本。记录实际命中卡和证据，检查只完成一个子步骤时不会提前结束，已完成的原题不会重复追问。练习应有独立依据且不重复。
4. 在 Portal 以新提交进入结果页，记录原答和维度评价。插问定义、反馈、撤销、重新生成、刷新、完成后再提问并请求练习。若有可用课件，操作后选择提问。复查原报告、单独参考答案和第二次提交的隔离性。旧会话继续原协议，验证新版请用新评估。
5. 每个实测样本记录课程版本、知识 Release、原题、脱敏输入、教学动作、证据出处、返回点、耗时、重试和 Token。分开记录原答批改和辅导耗时，计费以实际供应商用量为准。标注不符合的条款后补回归并重测。

| 独立验收项 | 状态 | 说明 |
| --- | --- | --- |
| 真实课程与模型对照 | 用户手测待记录 | 语义判断、不同学科教学质量、真实调用成本与延迟不以夹具推算 |
| Figma 节点与浏览器视觉对照 | 待核对 | 双语浏览器截图已生成，抽查中文桌面、英文移动端和中文 Understanding 结果页。可见本地缓存为 KS+AI Tutor UIFinal，未找到 Portal 的 235:222 节点原稿，无法签署视觉一致性 |
| 本地服务 | 健康检查通过 | 3014 和 3038 的 /api/health 均返回 HTTP 200。模拟测试服务器按用例关闭，开发服务保留 |

### 文件清单

以下为此次实施涉及的文件，未把工作区原有的其他修改计入。未执行提交或推送。

#### Backoffice-dev

- `server/src/ai/tutor/assessment-socratic.ts`
- `server/src/ai/tutor/application-dialogue.ts`
- `server/src/ai/tutor/question-cycle.ts`
- `server/src/ai/tutor/socratic-dialogue.ts`
- `server/src/ai/application-assessment.service.ts`
- `server/src/ai/dto/application-assessment.dto.ts`
- `server/src/ai/ai.module.ts`
- `server/src/ai/feedback.controller.ts`
- `server/src/backoffice/nest/route-access.ts`
- `server/src/ks/contract/knowledge-client.ts`
- `server/src/ks/prisma-knowledge.client.ts`
- `server/src/ai/tutor/assessment-socratic.spec.ts`
- `server/src/ai/tutor/socratic-core.ts`
- `server/src/ai/feedback.controller.spec.ts`
- `server/src/ai/tutor/application-teaching.spec.ts`
- `server/src/backoffice/tests/route-access.spec.ts`
- `client/src/pages/AITutor.tsx`
- `client/src/pages/AITutorFeedback.tsx`
- `client/src/api/feedback.ts`
- `client/tests/ai-tutor-feedback.test.tsx`
- `client/src/backoffice/messages/en-GB.json`
- `client/src/backoffice/messages/zh-CN.json`
- `docs/AI_tutor/Assessment_Socratic_Unification.md`

#### LearningGuidePortal-dev

- `components/portal/ApplicationTutor.tsx`
- `components/portal/ApplicationTestDialog.tsx`
- `components/portal/PersistedAssessmentDialog.tsx`
- `services/ksTutorClient.ts`
- `services/applicationTutorService.ts`
- `modules/tutor-feedback/service.ts`
- `tests/unit/application-assessment-api.test.ts`
- `tests/unit/application-assessment-page.test.ts`
- `tests/unit/understanding-overview-page.test.ts`
- `docs/phase1/api-contracts.md`
- `docs/phase1/requirements-map.md`
