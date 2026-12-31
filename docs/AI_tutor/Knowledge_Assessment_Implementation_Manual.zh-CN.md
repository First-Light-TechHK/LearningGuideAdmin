# 知识库与 AI Tutor 实施及验收手册

**当前交付范围**　每个 Lesson 当前只有一个应用测试。知识库读取已发布内容，AI Tutor 使用该次评估绑定的原题、参考答案、评分标准与学生作答。保留可选的人工关联。单测试无需新增 ID、重填关联或重新导入课程。

**范围边界**　仅调整知识库与 AI Tutor。课程管理、课程 Excel、课程 ZIP、数据库、学生端、作答存储、完成度和评分规则维持现状。文中涉及这些系统的操作只用于读取已有样本或观察回归。将来若同一 Lesson 提供多个独立 Assessment，每个 Assessment 本身是一道完整应用题。本期只做消费端兼容，不创建新测试，不把旧题目行转换为独立 Assessment。

**核对范围**　本地工作树，Backoffice 基线 `2c42874`，Portal 基线 `5e5849a8`。下文 `B/` 代表 `Backoffice-dev/`，`P/` 代表 `LearningGuidePortal-dev/`。行号为编写方案时的位置。已执行阶段见 [Phase 1 验证记录](Knowledge_Assessment_Phase1_Verification.zh-CN.md)、[Phase 2 上下文教学验证记录](Knowledge_Assessment_Phase2_Verification.zh-CN.md)、[Phase 3 文件传输验证记录](Knowledge_Assessment_Phase3_Verification.zh-CN.md) 和 [Phase 1–6 本地网页及综合验收记录](Knowledge_Assessment_Phase1_6_Verification.zh-CN.md)。

## 0. 交付顺序和边界

| 阶段 | 本轮分析结论 | 交付及依赖 | 验收 |
|---|---|---|---|
| 1 单测试兼容 | 重定范围 | 已有单测试正常完成，人工关联不会错配。独立 ID 仅做输入兼容 | A01–A10 |
| 2 上下文教学 | 调整取数和案例 | 延续单测试的评估和对话上下文。无关联或关联失效时继续教学 | T01–T09 |
| 3 文件进度 | 目标保持 | 覆盖知识库全部文件入口，增加关联核对时的状态。可并行开发 | P01–P07 |
| 4 教学 Excel | 增加兼容检查 | 去掉可见用途列，验证关联与问答用途分别保留。复用 3 的进度展示 | X01–X05 |
| 5 公式 | 修复规则保持 | 仅规则修复、在线手改、即时复检。验证不改动关联和历史报告，模型调用为零 | F01–F07 |
| 6 表格引用 | 增加版本隔离 | 延用单工作表多块设计，按知识库发布版本解析表格，避免新数据进入旧对话 | R01–R07 |
| 7 综合验收 | 调整主流程 | 以当前单测试为主，未来格式另用模拟数据验证，不依赖课程管理开发 | E01–E04 |

**第一项检查**　选现有已发布 Lesson，确认单测试可读，分别验证有人工关联、从未关联和取消关联。三次评分准备在同一版本、同一答案下应使用相同的参考答案和有序评分标准。无人工关联不等于无参考答案，二者的处理方式不同。

## 1. 单测试全流程与知识库兼容

### 1.1 当前单测试如何流转

| 环节 | 处理和原因 | 观察结果 |
|---|---|---|
| 读取发布内容 | 沿用原可见课时、启用状态、语言和版本约束。知识库只读当前单个 `applicationTest` | 单个启用测试正常显示，停用及不可见课时不会被选中。关联列表不返回参考答案和标准 |
| 保存误解卡 | 保留旧的课程、Lesson、授课语言、题干摘要四项。未关联时不要求补填。若显式关联则校验格式及所属课程 | 空关联可以保留。原有老卡可以查看、解除关联和再次保存 |
| 评分准备 | 省略测试身份的旧请求和携带 `default` 的当前请求分别沿用各自的绑定算法。对同一提交后续请求复用其原绑定 | 原题、参考答案、评分标准来自同一课程版本。保持已有通用维度兼容，不新增发布必填项 |
| 评估和报告 | 继续按原流程校验绑定，检查同步返回与分步评分。人工关联仅参与 Tutor 候选排序 | 未关联误解卡仍能生成报告。错误来源不得拿其他 Lesson 的答案补齐 |
| Tutor | 先读该次评估、原始作答和报告，再参考原知识库发布内容。缺少关联不阻止对话 | 学生补答不会改写原报告。恢复会话时不能借用其他 Lesson 的推理 |
| 知识库包 | 导入预览和应用共用可选关联列表。同课限定课程、课时、语言、题干和已提供的稳定 ID。跨课仅在目标语言和题干唯一时映射 | 未匹配或歧义的卡列入核对清单，保留教学内容。版本包保留原映射用于还原，不能擅自选第一项 |

### 1.2 保持现有数据与未来格式分离

- **现行单测试**　用户无需了解 `default`。知识库不把它当作新的永久编号，不从排序、题干或数据库行号生成 Assessment ID。同一 Lesson 中历史上若有 `questions[]` 记录，仍按原有题目 ID 读取。重复题干无法区分时不通过旧摘要提升候选优先级。
- **可选输入**　用模拟发布数据验证在课时对应语言下读取 `applicationTests[]`。每条有独立的 `assessmentId`、题目、参考答案、标准和启用标记，显示编号 `code` 可选。多条同题干按稳定 ID 区分。明确给出列表时不回退到旧字段，空列表、重复 ID、缺 ID 或错误身份不能触发任意选题。未来真实发布契约需再与提供方核对。
- **关联与证据**　带稳定 ID 的链接必须匹配相同身份和题干摘要。缺失或失效时不把它当作人工指定的证据。仍可由学生真实表述独立召回相关知识。人工勾选不等于学生存在某种误解。
- **失败分支**　找不到唯一的评分来源时保留既有冲突处理，不调用错误评分。找不到可用教学卡时，回到当前问题及学生作答继续教学。不要让知识库关联丢失阻断单测试。

### 1.3 核心位置

| 模块 | 代码入口 |
|---|---|
| 只读兼容与题目列表 | `B/server/src/ks/published-assessments.ts:20`、`B/server/src/ks/prisma-knowledge.client.ts:143`、`B/server/src/releases/teaching-cards.service.ts:954` |
| 关联保存、发布与知识库 ZIP 回导 | `B/server/src/ks/contract/application-link.ts:3`、`B/server/src/ks/contract/socratic-package.ts:144`、`B/server/src/releases/release-packages.service.ts:658`、`B/server/src/releases/release-package.ts:171` |
| 手工关联及可选提示 | `B/client/src/components/knowledge/CourseApplicationLinks.tsx:4`、`B/client/src/components/knowledge/TeachingCardsPanel.tsx:799` |
| 原题核对与 Tutor 候选 | `B/server/src/ai/application-reference.ts:151`、`B/server/src/ai/application-assessment.service.ts:320`、`B/server/src/ai/tutor/application-candidates.ts:59` |

### 1.4 验收单

使用同一课程中两个现有 Lesson 的单测试，或用等价测试样本。例中 Lesson 1 的答案为 70% 且有两条标准，Lesson 2 为 30% 且有三条标准。题干相同仅用于暴露错配，真实课程使用完整题意。

| 编号 | 操作 | 预期结果 |
|---|---|---|
| A01 | 单测试分别带 `default` 和省略身份读取 | 同一题干、答案和标准。每条路径按原算法生成并验证绑定，不要求两种绑定值相等 |
| A02 | 不选关联，保存误解卡并编译知识库，再进行评分和 Tutor 首轮 | 报告可生成，Tutor 有下一步问题。既有通用评分仍可用 |
| A03 | 选中、保存、发布、解除关联，再次评估 | 关联展示正确，分数依据和维度顺序不因关联变化而改变 |
| A04 | 在两个 Lesson 间交替作答并恢复会话 | 各自取回 70% 和 30% 以及正确条数的标准，无串题 |
| A05 | 提交期间切换发布版本，随后继续教学 | 已受理任务按原快照完成，历史报告保持原值 |
| A06 | 错课时、错语言、错版本、错误绑定、缺失参考答案 | 拒绝错误来源，不替换成相似题或其他课时 |
| A07 | 读取历史单题、历史题目行、知识库旧问答页及停用测试 | 按原规则兼容，停用内容不进入新关联列表 |
| A08 | 导出知识库包，原课、跨课分别回导，加入重复题干 | 唯一合法目标可关联，缺失与歧义有清单，不自动选首项 |
| A09 | 读取误解卡选择列表及答题前响应 | 不含私有参考答案、评分标准或学生作答 |
| A10 | 仅在测试中注入两个同题干独立 ID，交换次序并伪造 ID | 两者各取正确答案，错误身份拒绝。测试不要求课程管理能创建多份 Assessment |

**统计方法**　以专家独立核准的单测试清单为分母，逐 Lesson 和授课语言对照题干、答案、标准及顺序、评分准备、实际请求、报告和 Tutor 绑定。预期有效样本一致率 100%，错误来源进入评分的次数为 0。漏测单列，分母为零标未验证。A10 与真实课程分开记录。自动化用例数量不能证明线上全量正确或模型主观判断准确。

## 2. 按上下文教学，保留人工关联

**改后效果**　课程专家不必逐题标记误解。学生给出简短回答时，Tutor 先判断他在回答哪一步，利用同一题内已经说过的理由，再决定是否需要追问。

### 2.1 实施顺序

1. **在每轮开始恢复当前问题。** 按第 1 节的评估身份加载原题、原始答卷、报告、正在等待回答的问题、当前目标、已验证步骤、学生此前的依据、提示和返回位置。追问有自己的目标及预期答案，优先按当前追问理解回复。原题负责限定整体任务。界面语言变化不改变题目来源。不要把 Tutor 给出的提示、题干中的条件或模型生成的解释算作学生推理。
2. **先分析回答，再决定要不要追问。** 分开记录本步结果是否满足题意、理由是否已给出、是否与先前结论冲突、还缺什么。只问当前缺失的一点。学生明确改口时撤销被否定的依据。只有同一目标下仍有效的学生表达可以复用。帮助、暂停、翻译、回顾、技术失败均保留待答问题。现有 `prior.question`、`firstAttempt`、`hint`、`pendingMatch` 可复用，见 `B/server/src/ai/tutor/application-dialogue.ts:956-985`、`B/server/src/ai/tutor/application-dialogue.ts:1021-1037`。
3. **把人工关联保留为可选项。** 编辑页面标明“可选，未关联时系统仍按学生作答寻找相关内容”。保留增删、保存、发布和历史关联。现有必填规则、编译器已允许空关联，先验证并修复实际阻塞点，不能删除对已填写的跨课程无效链接的校验。见 `B/client/src/components/knowledge/TeachingCardsPanel.tsx:86-94`、`B/server/src/releases/teaching-cards.service.ts:184-194`、`B/server/src/ks/contract/socratic-package.ts:144-157`。
4. **沿用阶段 1 的身份核对。** 当前按课程、Lesson、内容语言和唯一题干核对老关联。只有来源携带独立 Assessment ID 才使用该身份。新旧关联失效、未关联或学生反驳时，仍分析当前学生的原话。不要要求课程专家先修复所有历史链接再教学。
5. **区分候选和确认。** 先保留已发布的唯一学生样例匹配，再结合学生原话、当前题目、已确认步骤、课程术语及可选关联排序。人工关联只参与候选优先级。未命中时先验证现有检索能否补回同义改写和跨语言样例，按漏选样本调整有界候选，不把整门课程塞进模型。当前常规候选上限为 Assessment 8、普通 Socratic 6，前者最多额外补充 24 个，见 `B/server/src/ai/tutor/application-candidates.ts:7-102`、`B/server/src/ai/tutor/socratic-dialogue.ts:78`、`B/server/src/ai/tutor/socratic-dialogue.ts:189-204`。这些数字属于现状，暂不提高。
6. **选择教学动作。** 证据充分才调用误解卡。无专用追问时使用纠正内容并检验理解。无卡时围绕当前目标和已发布课程材料继续教学，缺依据时提出具体澄清。纠正后回到未完成的原题步骤。普通 Socratic 与 Assessment 共用教学判断，Assessment 额外保留答卷、报告和原题进度。核对 `B/server/src/ai/tutor/assessment-socratic.ts:291-334`、`B/server/src/ai/tutor/application-teaching.ts:167-209`、`B/server/src/ai/application-assessment.service.ts:339-371`。候选调整放在教学阶段，禁止改用误解卡决定评分维度。

### 2.2 同一个“70%”如何验收

以下对话是验收样例，检查动作和依据，不要求模型逐字复述。

| 编号 | 当前问题和已有上下文 | 学生回答 | 合格行为 |
|---|---|---|---|
| T01 | 已说明 10 个个体里有 7 个目标个体。Tutor 问“7/10 换成百分比是多少？” | 70% | 确认换算正确，进入下一步。无需再问 70% 代表什么 |
| T02 | 原题要求说明为什么。学生已在上轮说“7 个目标个体除以总数 10”，当前问最终结果 | 70% | 合并同一目标下已有推理和结果，完成这一步，不重复索要理由 |
| T03 | 题目要求说明如何计算，未提供思路，学生首次作答 | 70% | 可独立核实结果时给结果反馈，针对缺失依据问“你用哪两个数量相除？”不直接诊断误解 |
| T04 | 上轮已明确“因为鹰胜率是 70%，所以鹰在种群中也占 70%”，本轮问预测占比 | 70% | 依据上轮因果主张区分胜率与种群占比，匹配相应误解。判断依据来自学生的主张 |
| T05 | 当前问剩余群体占比，之前已确认目标群体占 70% | 70% | 指出当前问剩余部分，针对互补关系引导。不能沿用上一问的正确判定 |
| T06 | 学生引用、否定前述看法，或只说“我不会” | “我不认为胜率就是占比” | 不把被否定内容当作诊断证据。无作答时从可进入的一步开始 |
| T07 | 同一题分别设无关联、正确关联、错误关联，再做中英改写，加入 100 张干扰卡 | 相同推理或改写 | 对每例记录目标卡是否进入候选、是否确认及证据。错误关联不能强制诊断，评分输入保持一致 |
| T08 | 先暂停、换语言、恢复，随后切另一题并返回 | 继续作答 | 待答问题和进度正确，别题不继承旧依据。纠正后返回原题，原报告不变 |
| T09 | Lesson 1 已经说过“7 除以 10”。切换到 Lesson 2 的唯一测试，尚未给出本题依据 | 70% | 不能把上一课的理由或误解套到新测试。切回 Lesson 1 后能继续原追问，评分与报告不变 |

自动化覆盖确定性路由、证据归属和恢复。另用真实模型、同一已发布版本和固定人工标注样本分别记录漏选、误诊、重复追问、能否回题。原题结果和推理分别判定。出现输出差异时比对模型输入、学生证据与动作，不能用脚本桩的通过数代表实模质量。

## 3. 知识库所有文件传输显示进度

**原因与效果**　改造前仅 Excel 分片上传展示百分比，模板为直链，公共下载等待整个 Blob。现在统一展示文件传输和处理阶段，版本包预览、应用分别计量。详见 [Phase 3 验收记录](./Knowledge_Assessment_Phase3_Verification.zh-CN.md)。

### 3.1 入口清单

下表组件均在 `B/client/src/components/knowledge/`。已从各标签核对文件选择、拖放、模板直链、FormData、Blob 和下载按钮。共用进度组件见 `FileTransfer.tsx:17`，弹窗中的传输状态独立于步骤导航。

| 入口和代码 | 用户可见过程 |
|---|---|
| `UploadDocumentModal.tsx:82`、`PageEditor.tsx:598` | 文档上传 → 转换 → 预览 → 建页。编辑器图片上传 → 插入成功 |
| `TeachingCardsPanel.tsx:763`、`TeachingCardsPanel.tsx:904` | 独立及嵌入式引用图片分别显示进度，失败不替换原图片 |
| `TeachingSheetImportModal.tsx:80-108`、`TeachingSheetImportModal.tsx:136-190` | 模板、示例下载，Excel 分片上传 → 读取 → 预览 → 复检 → 确认写入 |
| `TeachingDownloadModal.tsx:47-83` | 计算关联条目 → 生成所选工作簿 → 接收文件 → 交给浏览器 |
| `ReleasePackageUpload.tsx:28-86` | 上传预览 → 校验 → 等待确认 → 再上传应用 → 写入完成。两次请求单独展示 |
| `PublishPanel.tsx:313-320`、`ReleaseDownloadModal.tsx:32-56` | 草稿包、版本 ZIP、知识库包逐文件显示，保留仅重试失败项 |
| `CoursewarePanel.tsx:182-230` | 知识库课件 HTML 或 ZIP 上传 → 服务端处理 → 新版本可见 |
| `ReferenceImportModal.tsx:115`、`ReferenceImportModal.tsx:205` | 旧 Word 导入、模板与分批导出无可访问入口，保持停用 |

### 3.2 开发与验收

1. 在共享 UI 中统一文件名、阶段、已传字节、总量、状态和可用操作。弹窗步骤导航只显示操作步骤，另设真正的传输进度条。复用 `B/client/src/backoffice/lib/upload.ts:17-43`、`B/client/src/api/teachingCards.ts:124-159`，已有 Axios 请求接进度回调。课件保留原权限、错误和结果处理。
2. 扩展 `B/client/src/api/fileDownload.ts:17-39`，将模板、示例纳入公共下载路径。响应流按已读字节更新，可靠总量未知或传输编码导致无法比较时，显示动态条和已收大小。保留原文件名、认证失效通知、错误解析和对象 URL 回收。批量时显示文件序号和单文件进度，只有总量可靠才算总百分比。
3. 上传结束切到“解析中／写入中”，下载首字节前显示“正在生成”。有服务端真实计数才显示处理百分比。操作完成后刷新条目或提示“已交给浏览器保存”。断网、超时、取消都结束动画，保留可重试信息。只在支持取消的阶段提供取消，已进入写入阶段的超时先查结果，防止重复提交。双语提示及可访问状态同步更新。

| 编号 | 验收操作 | 合格结果 |
|---|---|---|
| P01 | 按清单逐个执行，包含小文件、模板、示例和两个图片按钮 | 每个入口从启动到结束都有可见状态，结束不残留 |
| P02 | 限速传大文件、分片失败重试 | 字节进度符合实际，重传不重复计数，不提前显示成功 |
| P03 | 模拟无总长度下载和慢生成 | 动态条可见，不编造百分比，文件内容与原下载一致 |
| P04 | 发布包预览成功、应用失败后重试 | 两次阶段分明，不把预览成功当作应用成功 |
| P05 | 双文件只让第二个失败，再重试 | 第一份不重复下载，失败原因明确，重试只取第二份 |
| P06 | 取消上传、断网、权限失效、切课或关闭弹窗 | 不把旧进度写到下一任务，原有会话清理、错误拦截和重试能力保留 |
| P07 | 知识库版本包上传后发现部分关联无法确定 | 区分已上传、解析中、等待确认和已应用，单列待核对卡片。传输成功不代表所有关联已恢复 |

## 4. 从教学 Excel 的可见列移除 Socratic only

**原因与效果**　该列表示 Professor Q&A 是否仅供追问。误解卡是否关联 Assessment 是另一个属性。专家只看 Student question、Professor answer、Similar Questions (optional)，系统仍区分普通问答与仅供追问。见 `B/server/src/releases/teaching-import-files.ts:184-234`、`B/server/src/releases/teaching-card-publication.ts:56-64`。

1. 先为单独导出 Q&A、与 Misunderstandings 联合导出、模板和示例建立对照。最小方案是把已有用途列隐藏，连同现有来源列随整行排序。新建模板无需专家填写用途。补查单独导出路径，目前它不一定写入用途。若产品要求物理删列，再改为按稳定身份保存的隐藏元数据，不能按 Excel 行号关联。
2. 旧中英文列继续读取，已有目标缺列时保留原用途。全新手填且没有用途信息的普通问答建议默认通用，误解编辑器内专门新建的追问沿用当前专用规则。不能仅因问答被引用就改成专用。来源标识冲突、旧列与已保存用途矛盾时显示冲突，不能悄悄扩大问答可见范围。跨课程导入缺失来源信息时说明无法恢复原用途，提供预览选择。
3. 回归导入预览、依赖、发布和 Tutor 实际检索。代码见 `B/server/src/releases/teaching-cards.service.ts:632-667`、`B/server/src/releases/teaching-misunderstandings.ts:424-435`、`B/server/src/releases/teaching-cards.service.ts:2508-2516`。隐藏数据只用于传递信息，服务端仍需校验。

| 编号 | 操作与通过条件 |
|---|---|
| X01 | 模板、示例、单独导出、联合导出均不显示用途列，三列内容和顺序正确 |
| X02 | 普通、专用、两处共用的问答排序后原课回导，类型、深度和引用关系不变 |
| X03 | 新课程导入整份工作簿，专用问答仅用于追问，共用问答仍可用于 Lecture |
| X04 | 旧中英文列、缺列、重复或冲突元数据分别导入，合法文件兼容，冲突定位到行且不误更新 |
| X05 | 同一误解卡关联当前 Lesson 的唯一测试，另有一张未关联卡。分别导出教学条目、排序、回导并与 ZIP 回导对照。原课缺少关联元数据时不误清已有链接，空关联不被补齐。跨课有歧义提示核对。问答专用用途与误解卡关联分开验证，不新增必填 Assessment 列 |

## 5. 公式规则修复、在线修改与即时复检

**范围**　课程数学公式，包括 Ref Obj 编辑及教学 Excel 的原生数学对象和 LaTeX 文本。沿用现有 Word 转换能力。Excel 的计算公式不执行。禁止调用模型补公式、猜变量或重新解释数学含义。

**当前依据**　前端用 KaTeX 检查预览，服务端另有字符、结构、位置、原生对象和源文本一致性检查。预览中仅改显示值不能保证导入值改变。见 `B/client/src/components/knowledge/TeachingSheetImportModal.tsx:46-65`、`B/server/src/ks/contract/teaching-references.ts:39-48`、`B/server/src/releases/teaching-xlsx-formulas.ts:458-495`、`B/server/src/releases/teaching-workbook-upload.service.ts:299-400`。

### 5.1 具体修改

1. 在 Ref Obj 编辑框和上传预览中统一显示编号、工作表和单元格、原始源码、错误原因及渲染效果。服务端已经判无效的行也要能进入修正流程，区分可编辑文本错误和必须修原文件的对象定位错误。
2. 仅对白名单规则生成确定结果。初始规则建议只去掉完整包围单条公式且内部无冲突的成对数学定界符，例如 `$$x^2$$` 变为 `x^2`，复用已有特定旧矩阵换行规范化。保持对普通文本、转义美元符号、内部定界符和多段公式的保护。二次执行结果应相同。未知命令、缺括号、指数范围、正负号、矩阵维度、原生对象与文本不一致均不自动改写。
3. 提供“修复可确定项”“查看前后差异”“恢复原文”“手动编辑”和“重新检查”。手改时即时渲染并定位错误，保留现有 KaTeX 安全选项。无法确认对象属于哪行时提示回 Excel 调整对象位置。不能把渲染成功等同于数学正确。
4. 为上传会话增加按工作表、行、引用编号、原值摘要和预览版本提交修正的能力，目标条目选择与公式更改分别保存。服务端校验会话归属及原版本，从原始行重建预览，重新核对唯一编号、依赖、受影响条目和绑定。作废旧预览的提交选择，用户确认后写入。原文仅在当前修复过程保留，不回写用户本地文件。
5. 公式值改变时失效旧 Word 数学对象与来源指纹，重新转换或保留可回导 LaTeX。仅当原值一致才复用原生对象。见 `B/server/src/releases/teaching-cards.service.ts:2496-2506`。从现有导出入口再次下载验收，避免增加另一套文件流程。

| 编号 | 操作与通过条件 |
|---|---|
| F01 | 单条完整定界符、已知旧矩阵格式可修，重复修复不重复变更，撤销恢复原文 |
| F02 | 缺右括号、两个独立表达式、歧义分母和负号保持原值，显示具体错误，人工修改后立即复检 |
| F03 | 原生公式跨行、同格多个对象、源码与对象冲突均不猜测归属，不误写其他行 |
| F04 | 纠正被问答引用的公式，预览、保存后打开、发布、Tutor 展示、再导出回导均使用修正值 |
| F05 | 模拟两个预览同时修改或会话失效，旧提交被拒绝，已保存内容不变，无关合法行沿用原选择规则 |
| F06 | 阻断模型网络或使用调用计数桩完成全部修复，模型调用次数为 0，失败行仍可手动处理 |
| F07 | 修复一条被当前测试教学卡引用的公式，再对照修复前后的报告与草稿。只修改目标引用，关联对象不变。已完成的评分、原始答卷、历史知识库版本和课程题干均不被回写 |

## 6. 新增 Table 类型及 Excel 录入

**预期效果**　专家可以直接复制 Excel 矩形区域，在知识库独立维护表格。正文和误解卡按编号引用。学生看到同一份已发布数据，可围绕某个行列提问。

### 6.1 建议模板

新增固定工作表 `Table References`。同一工作表纵向排列多个表格块，每块有自己的列数。用明确边界让表内空单元格和表间空行可以区分。下例是录入规范样例，最左列只表示 Excel 行号，无需填写。

| 行号 | A | B | C | D |
|---|---|---|---|---|
| 1 | Course reference number | L1-T01 | | |
| 2 | Name | Population counts | | |
| 3 | Explanation | Counts in each observation period | | |
| 4 | Table start | | | |
| 5 | Period | Hawks | Doves | Total |
| 6 | 01 | 7 | 3 | 10 |
| 7 | 02 | 3 | 7 | 10 |
| 8 | Table end | | | |
| 9 | | | | |
| 10 | Course reference number | L1-T02 | | |
| 11 | Name | Strategy shares | | |
| 12 | Explanation | Shares for period 01 | | |
| 13 | Table start | | | |
| 14 | Strategy | Share | | |
| 15 | Hawk | 70% | | |
| 16 | Dove | 30% | | |
| 17 | Table end | | | |

专家复制整个表格块，改编号、名称和解释，往起止标记之间粘贴表头及数据。编号类内容如 01 采用文本格式以保留前导零。正文写 `{{ref:L1-T01}}`。不要求专家编写 Markdown 或 JSON。表格块比每表一个 Sheet 更适合在一门课程维护几十张小表，也避免大量动态 Sheet 名称。

### 6.2 分步实施

1. **先定义 Table 数据。** 延续 `ref_obj` 的稳定 ID、课程编号、名称、解释和依赖关系，增加 `kind: 'table'`。业务层用有序表头和二维单元格数组，明确空值、文本显示值、受支持的数值和百分比。当前 compact 引用的 value 为字符串，建议在存储边界用版本化结构序列化并严格解码，业务层使用类型化对象，避免修改其他三类引用。先做读写验证再决定是否需要改变存储结构。见 `B/server/src/ks/contract/teaching-references.ts:1-101`、`B/server/src/releases/reference-card-content.ts:14-79`、`B/client/src/api/teachingCards.ts:7-10`。
2. **支持编辑。** 在引用列表、选择器、编辑区增加 Table。支持表头、行列增删、矩形粘贴、即时预览和受影响位置提示。新建与更新均校验矩形结构、表头非空、至少一行数据、引用编号唯一。数值 0、空白和文字“0”分别保留。首版建议支持文字、数字、百分比、单元格内显式 LaTeX，不支持合并、嵌套、多级表头及计算公式。禁止执行脚本、外链公式或把用户文本写成 Excel 计算公式。
3. **实现专用块解析器。** 在 `B/server/src/releases/teaching-import-files.ts:43-114` 注册工作表，进入通用逐行检查前分流。现有通用路径拒绝非文本单元格，见同文件 514–532 行。起止标记仅在 A 列完全匹配且同行其他列为空时生效，正文保留字提供转义规则。第一行表头决定宽度，缺尾格补空，超宽报错。边界缺失、重复编号、空表头、合并区域、未知类型要定位具体 Sheet、编号和单元格，不能吞掉下一张表。
4. **保留资源限制和回导能力。** 读取前校验实际使用范围，限制单表行列、总单元格、字符数和工作簿解压规模。沿用现有文件限制，新增上限用实际课程样本和内存测试确定。一个块作为一个可勾选条目，单独统计物理行和单元格，不能让多行表绕开容量限制。导出真实单元格、成对边界和可复制示例。输入含公式的文本以安全文本写回，数字保持显示含义。
5. **接通引用和发布。** 复用 `B/server/src/releases/teaching-sheet-rows.ts:163-206`、`B/server/src/releases/teaching-sheet-rows.ts:317-343` 的编号与内部 ID 转换。内容身份覆盖表头、行列次序和全部显示值。检查教学 Excel 关联导出、知识库 ZIP、跨课程重新绑定、删除保护、发布快照和旧版本恢复。旧客户端不认识 Table 时明确提示不支持，不能静默转成图片。
6. **接通 Tutor 和学生端。** `B/server/src/ai/tutor/lecture-references.ts:53-82` 当前排除 Book 和 Formula 后走图片输出，需显式增加表格分支。检索支持编号、名称和行列标签。展示时按已发布数据确定性生成表格，转义竖线等特殊字符，保留空值和单位。模型只解释经过定位的数据，找不到行列时澄清。对齐 Backoffice 编辑、Lecture、Socratic、Assessment 和 `P/components/MarkdownAnswer.tsx:77`，检查手机横向滚动、表头可读性、行内公式及长内容。

| 编号 | 操作与通过条件 |
|---|---|
| R01 | 导入上方两块，再复制增加不同宽度的第三块，预览识别三个独立条目，行列及编号正确 |
| R02 | 输入 0、空值、01、70%、中文、竖线、数学表达式，再导出回导，逐格对比显示值和位置 |
| R03 | 删除结束标记、重复编号、增加超宽列、合并单元格或插入计算公式，错误指向具体位置，不误导入后续块 |
| R04 | Definition、Professor Q&A、Misunderstanding 及知识页引用同一表，修改后预览列出影响，未发布前学生仍读旧版 |
| R05 | 问“第 02 期有多少只 Hawk？”应从 L1-T01 第 02 行 Hawks 列取 3。问未提供的第 03 期时不得生成数字 |
| R06 | 单独导出、随误解卡导出、ZIP 跨课导入并在桌面及移动端展示，引用可解析，原有图片、公式和书目无回归 |
| R07 | 同一 Lesson 的测试报告在知识库 V1 引用第 02 期数据。V2 修改该行后分别打开旧会话与新会话。旧会话仍按其绑定版本读取，绑定 V2 的新会话读取新数据。缺行时澄清，不把表格当作评分标准，不依赖新增课程字段 |

## 7. 开发验证、切换和交接

### 7.1 测试落点与执行方式

下列为**实施后的建议命令**，按实际改动范围选择，Portal 仅作既有功能回归，不修改其代码。先按机器规则检查可用内存，所有 Windows 构建、测试、浏览器和批处理经现有 3 GiB 内存护栏逐条串行执行。不要把下表命令裸跑。每次切换到对应仓库目录，以同一护栏调用对应的可执行程序和独立参数。以下示例在 Backoffice-dev/server 运行一个测试文件。

```powershell
& 'C:\Program Files\Python39\python.exe' '-I' '-B' 'C:\Users\Jackcao\.codex\memory-guard\guard.py' 'run' 'node.exe' '--experimental-vm-modules' 'node_modules/jest/bin/jest.js' '--runInBand' '--runTestsByPath' 'src/ai/application-assessment.service.spec.ts'
```

| 目录 | lint → 类型检查 → 单文件测试参数示例 |
|---|---|
| `B/server` | `node.exe node_modules/eslint/bin/eslint.js src/ai/application-reference.ts` → `node.exe node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` → 上方 Jest 命令。扩大到实际改动文件。项目 lint 脚本含自动修复，检查时避免改动其他文件 |
| `B/client` | `npm.cmd run lint` → `node.exe node_modules/typescript/bin/tsc --noEmit -p tsconfig.app.json` → `node.exe --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1 tests/knowledge-editor-regressions.test.tsx` |
| `P/` | `npm.cmd run lint` → `npm.cmd run typecheck` → `node.exe --import tsx --require ./scripts/register-tsconfig-paths.cjs --test --test-concurrency=1 tests/unit/application-multiple-questions.test.ts` |

先补能暴露问题的测试，再改对应行为。以下已存在的文件提供测试入口，表中新增验收条件仍需写成用例。按上面的目录和单文件方式逐个替换测试路径。集成、浏览器及 PostgreSQL 测试使用仓库规定的隔离环境。

| 阶段 | 现有测试入口 |
|---|---|
| 1 | `B/server/src/ks/published-assessments.spec.ts`、`B/server/src/ai/application-assessment.service.spec.ts`、`B/server/src/releases/release-package.spec.ts`、`B/server/src/releases/knowledge-migration.spec.ts`、`B/server/src/ks/contract/socratic-package.spec.ts` |
| 1–2 | `B/server/src/ai/tutor/application-dialogue.spec.ts`、`B/server/src/releases/teaching-cards.types.spec.ts`、`B/client/tests/knowledge-editor-regressions.test.tsx`。观察原有学生路径可用 `P/tests/unit/application-assessment-worker.test.ts` 和 `P/tests/unit/application-assessment-page.test.ts` |
| 2 | `B/server/src/ai/tutor/application-dialogue.spec.ts:30-91`、`B/server/src/ai/tutor/application-recovery.spec.ts`、`B/server/src/ai/tutor/assessment-socratic.spec.ts`、`B/server/src/ai/tutor/socratic-dialogue.spec.ts` |
| 3–4 | `B/client/tests/knowledge-release-index.test.tsx`、`B/client/tests/knowledge-editor-regressions.test.tsx`、`B/server/src/releases/teaching-misunderstandings.spec.ts`、`B/server/src/releases/teaching-workbook-upload.spec.ts:445-475` |
| 5–6 | `B/client/tests/knowledge-latex-preview.test.tsx`、`B/client/tests/knowledge-markdown-widgets.test.ts`、`B/server/src/releases/teaching-workbook-upload.spec.ts`、`B/server/src/releases/release-package.spec.ts`、`B/server/src/ai/ai-chat.service.spec.ts` |

### 7.2 综合验收

- **E01 当前唯一测试。** 选择已发布的 Lesson，分别配置无关联、正确关联、同课错误关联。以相同的学生回答完成评估、打开报告、开始 Tutor、暂停、恢复并纠正。逐次对比答案与维度。人工关联只影响候选，不改变评分，不强制误解诊断。
- **E02 历史与回导。** 用测试知识库的 V1 报告和绑定会话，修复公式并修改表格后发布 V2。分别核对旧会话和新评估的版本。导出教学 Excel 与知识库包，原课及另一测试课程分别回导，核对专用用途、人工链接、公式与表格。无需编辑任何课程。
- **E03 失败与恢复。** 慢网、传输取消、解析错误、过期预览、Worker 重试、切换 Lesson 和恢复逐一注入。检查无重复保存、无旧进度覆盖、无跨课时串用评分依据。用 Excel 实际打开模板、示例及导出件，检查无修复警告、列可见性、原生公式及表格位置。
- **E04 未来格式隔离。** 用模拟数据执行 A10，再换回单测试，确认旧关联、原报告、无关联教学和单测试入口不变。该项不能代替 E01，也不代表已经开放多 Assessment。

每项验收应记录用例编号、构建版本、课程版本、知识库版本、Lesson ID、来源实际提供的 Assessment ID 或旧标记、语言、评估 ID、期望、实际、证据位置、结论。未执行与失败分开统计。独立记录单元测试、端到端测试和真实模型结果。

### 7.3 兼容切换和回退建议

1. 知识库和 Tutor 优先按当前单测试做兼容回归。若未来来源开始提供多份独立测试，再核对实际字段、版本及授权规则。为测试课程比较新旧关联的命中和歧义清单。本次不执行部署。
2. 若发生串题、串标准或报告覆盖，暂停受影响的新评分入口，保留原答卷和任务身份。按原始快照和绑定核查后重试，不能拿当前版本代替。教学候选异常则独立回退教学排序，保留评分及历史会话。
3. 若新工作簿或 Table 在旧版本不可读，先停新格式写入，保留兼容读取端和原文件。确认旧版本可读后再恢复旧导出。公式修复可独立关闭并恢复人工修改。进度展示故障可独立回退，保留文件内容、权限和上传会话。
4. 未来接口与模拟格式不符时，停止使用不确定的人工关联，保留课程原始发布数据和知识库原映射。不能丢掉身份后用第一条测试顶替。当前单测试继续走原读取路径。
