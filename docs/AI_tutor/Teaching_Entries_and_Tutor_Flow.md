# 教学条目的保存、检索与 AI Tutor 流程

Backoffice「Knowledge → 教学条目」新建时可选择定义、误解、教授问答、引用对象。新条目和本地修改显示「未保存」，保存成功后显示「已保存」。已有旧类型可按原类型保存，也可改为适用的现行类型。

## 1. 保存与发布

四种类型共用 PostgreSQL 的 `TutorTeachingCard` 表。单条保存与批量导入都会校验并更新同一个修订，同时写入 `draft` 和 Release 使用的 `approved`。原有 `reviewerId` 字段记录保存人，`approvedRevision` 对应此次保存的 `revision`。历史上尚未通过的修改可重新保存，再纳入下一次 Release。 [数据库模型](../../server/prisma/schema.prisma#L57) · [保存服务](../../server/src/releases/teaching-cards.service.ts)

```mermaid
flowchart TD
    Edit["在 Backoffice 编辑条目或导入引用对象"] --> Save["保存即通过<br/>同一次写入更新修订并记录保存人"]
    Save --> Publish["创建 Release"]
    Pages["当前 Wiki 页面 Markdown<br/>以及已有的导入教学包或本次导入"] --> Publish
    Publish --> Check["合并课程教学包和可发布的条目修订<br/>校验证据摘录、条目链接与引用对象"]
    Check -->|"通过"| Snapshot["写入 Release.snapshotData<br/>包括 Wiki 快照、教学包和条目修订记录"]
    Check -->|"失败"| Correct["修正内容后重新创建 Release"]
    Snapshot -.-> Index["后台为 Wiki 正文建立分块索引"]
    Snapshot -.-> QAIndex["登记持久化任务，分批构建教学条目的文本和向量索引"]
    Snapshot --> Test["选为 Backoffice 测试版本"]
    Snapshot --> Live["设为 Live，供 Online 课程的学员使用"]
```

定义可以只填写概念名称和定义正文。如果填写教材摘录，发布时会在同次 Wiki 快照中核验并生成来源锚点。旧版误区需要摘录，误解、教授问答和引用对象可以没有摘录。编译后的教学包保存在 `Release.snapshotData.teachingPackage`，与原始编辑记录分开。已发布版本可独立读取，课程可以分别指向编辑、测试和 Live 版本。 [Release 创建和上线](../../server/src/releases/releases.service.ts) · [教学包编译](../../server/src/ai/tutor/teaching-package-publication.ts)

## 2. 四种类型如何存储和匹配

下表记录教学条目的保存与匹配方式。

| 类型 | Backoffice 保存的主要内容 | Lecture 运行时的匹配方式 |
| --- | --- | --- |
| **定义** `concept` | 概念名称、定义正文、可选原文摘录。 | 在所选 Release 内匹配名称和已有词表别名。精确命中用于定义问法，正文索引可召回未点名概念的问法。选中的定义和已有课文锚点进入 Prompt。 |
| **误解** `misunderstanding` | 误解名称与正确回答必填，可关联定义、各深度的教授问答及一条前置误解。 | Release 生成 Socratic Package，应用题按页面已保存的关联使用误解。随误解新建的追问可仅用于苏格拉底教学。 |
| **旧版误区** `misreading` | 与定义共用表单和 JSON 结构。触发词描述学生常见的错误说法，核心知识和解释记录如何纠正，原文摘录提供依据。 | 在概念理解或解释应用类输入中，按触发词、适用条件、排除条件和主题筛选。系统识别为提问时会排除误区条目，避免把提问当成错误断言。误区用于提供纠正线索，单独命中时还需要定义等主条目才能走教学包生成路径。 |
| **教授问答** `professor_qa` | 学生主问题、教授答复 Markdown、可选引用。主问题参与精确匹配。 | 唯一且适用的精确问法优先。启用语义检索的 Lecture 在同版索引内并行查全文和生成查询向量，按主问题和答复段的名次融合候选。完整覆盖时根据教授答案生成，部分覆盖时采用已核实的原文片段，并用课程材料补充。无可用候选时继续原有课程材料路径。[手测与启用](Professor_QA_Retrieval_Implementation_Plan.md#手动试跑与运行配置) |
| **引用对象** `ref_obj` | 图片和公式使用课程内编号、名称及解释，手工编辑时预览「编号 · 名称」。书籍使用书名、作者、推荐理由和可选来源，支持自动编号。对象 ID 与条目 ID 相同，旧编号继续作为系统映射。 | 可通过 `[标题](refobj:对象ID)` 按 ID 引用。图式可按课程编号、名称或上下文匹配。Tutor 推荐书目时，从当前 Release 返回书名、作者、完整推荐理由及已有来源链接。 |

Teaching Entries 的批量上传、下载、模板和示例使用同一份 Excel 工作簿。第一步可选 `Definitions`、`Misunderstandings`、`Professor Q&A`、`Image References`、`Formula References` 和 `Reading List`。上传解析选中的业务工作表，下载将选中的业务工作表放入同一份文件。

### 误解工作表

`Misunderstandings` 每行一条。可按表头调换列顺序，支持中英文表头。更新时省略选填列会保留原值，保留表头但清空单元格会清除该列的内容或关联。删除整行不会删除课程条目。

| 表头 | 中文表头 | 填写方式 |
| --- | --- | --- |
| Misunderstanding name | 误解名称 | 必填，最多 200 字符 |
| Common misunderstanding | 常见误解描述 | 最多 4000 字符 |
| Correction | 正确回答 | 必填，最多 12000 字符，可写 `{{ref:L3-F01}}` |
| Related definitions | 关联定义 | 每行一个定义名称，最多 30 个 |
| Low depth questions | 低深度追问 | 每行一个学生主问题 |
| Medium depth questions | 中深度追问 | 每行一个学生主问题 |
| High depth questions | 高深度追问 | 三列合计最多 30 道，同一问题只能出现一次 |
| Parent misunderstanding | 前置误解 | 填一条误解名称，不能形成循环。后置关系自动反查 |

下载时勾选「同时导出关联的教学条目」会带出前置误解、关联定义、教授问答和所需引用对象。确认页分别列出手选及自动带出的数量。旧版误区不会自动转为误解。导出文件中的隐藏列用于识别原有条目及版本，排序时请选择整行，避免单独排序某一列。

在同一课程回导时，改名可保留条目 ID 及页面上的应用题关联。若版本已过期，请重新下载。跨课导入时请选择依赖的工作表，按目标课程内的名称或主问题匹配，重名时在预览中选择。应用题关联仍在目标课程的知识页面维护。含误解的工作簿中，教授问答的 `Socratic only` 列使用 `Yes` 或 `No`，原有问答的用途不能通过导入切换。

预览会列出依赖关系和拟解除的关联。只导入选中的有效行，确认前请核对关联目标。低深度追问少于两道或缺少中、高深度时会提示补充，仍可保存。导入保存到当前编辑区，已有 Live 版本维持原样。

### 定义、教授问答及引用对象

`Definitions` 使用 `Definition name` 和 `Definition`。旧文件的 `Textbook excerpt` 列会跳过，已有来源可在编辑器维护。教授问答的 `Similar Questions` 为选填，在同一单元格中每行填写一个问题。更新时省略该列会保留旧问法，在该列留空会清除旧问法。导入按表头文本匹配字段，支持调整列顺序、大小写、加粗和填色。

图片和公式使用 `Course reference number`、`Name`、`Explanation`，最后一列分别为 `Image` 或 `Formula`。公式列填写源码并保留换行。图片请在 Excel 中选择「置于单元格中」。每份工作簿最多 100 MB，每张图片最多 8 MB。选择大文件后，页面显示分块上传和读取进度。预览确认只提交选中行。

`Reading List` 使用 `Course reference number`、`Book title`、`Author`、`Recommendation reason` 和 `Source URL`。书名、作者和推荐理由必填，推荐理由的段落写在同一个单元格。编号留空时自动分配，填已有编号时更新对应书籍。更新时，省略 `Source URL` 列会保留已有链接，在该列留空则清空。同一份工作簿中的定义或教授问答可用 `{{ref:BK-01}}` 引用具有该编号的书籍。

预览显示工作表、单元格及行的问题。有误的行不能保存，其他有效行仍可选择。定义或问答引用同一份工作簿中新建或更新的对象时，需要把该对象也勾选。Word 和 Markdown 文件可用于其他适用的知识页面流程，教学条目的批量入口接受 Excel 工作簿。

先部署支持新旧结构的 Server，再切换客户端。新客户端保存引用时写入单值字段，Release 教学包和 ZIP 保留现有传输格式。既有工作区可按课程预检。在 Server 目录运行 `npx --no-install ts-node scripts/migrate-reference-content.ts <course-id>` 查看候选和冲突，确认后加 `--apply` 转换该课程的现有条目。

后台搜索按课程加载条目后，在浏览器对草稿的名称、编号、主问题和引用别名做文本过滤。学员端的教学条目匹配在服务端对已发布教学包执行。Wiki 正文另有一条检索路径，长正文的向量和关键词检索针对 `KnowledgeChunk`，教学条目则按上表的规则匹配。 [编辑器与列表搜索](../../client/src/components/knowledge/TeachingCardsPanel.tsx) · [教学条目匹配](../../server/src/ai/tutor/lecture-teaching.ts) · [引用匹配](../../server/src/ai/tutor/lecture-exhibits.ts) · [图片存储](../../server/src/files/files.service.ts)

## 3. 从输入到回答

```mermaid
flowchart TD
    Input["学员在 Portal 输入，或员工在 Backoffice 试跑"] --> Entry{"入口"}
    Entry -->|"Portal"| Portal["校验登录和课程权限<br/>读取同一课程、课节和模式的对话历史"]
    Entry -->|"Backoffice"| Admin["读取后台提交的问题、模式和历史"]
    Portal --> Learner["用课程外部 ID 定位课程<br/>检查 Online 并确定本轮 Live Release"]
    Admin --> Test["读取测试所选 Release<br/>未选时读 Live Release"]
    Learner --> Load["限流，读取并校验同课程的 Release"]
    Test --> Load
    Load --> Mode{"Lecture 且启用知识<br/>并且 Release 有教学包？"}
    Mode -->|"是"| Match["校验教学包和来源锚点<br/>判断语言、输入类别、主题和图式需求"]
    Mode -->|"否"| Fork["并行准备生成所需信息"]
    Match --> Route{"匹配结果"}
    Route -->|"符合条件的主题不确定"| Classify["模型在已有主题候选中辅助判断<br/>有有效主题时重新匹配"]
    Classify --> Resolve{"重新判断结果"}
    Resolve -->|"有适用材料"| Cards["选择已发布的主条目、证据和允许的图式"]
    Resolve -->|"仍无法定位"| Direct["服务端返回现成文本<br/>必要时渲染允许的图式"]
    Route -->|"编号展示或澄清"| Direct
    Route -->|"适用的定义或改写问答等"| Cards
    Route -->|"可走 Wiki 的分支"| Fork
    Fork --> Wiki["构建 Wiki 上下文<br/>后台关闭知识时使用空知识"]
    Fork --> Config["读取模型与模式 Prompt 配置"]
    Cards --> Config
    Config --> Prompt["等待该分支所需信息齐备<br/>组装 Prompt、知识、历史和当前输入"]
    Wiki --> Prompt
    Prompt --> Model["调用配置的模型并逐段处理输出<br/>按本轮允许的引用渲染图式"]
    Model --> SSE["Tutor 服务通过 SSE 返回"]
    Direct --> SSE
    SSE --> Finish["调用方展示回答<br/>Portal 在完成后保存本轮问题和答复"]
```

Portal 调用 `/api/ai-tutor`，服务端再请求 `/api/user/ai/chat-stream`。Backoffice 的普通试跑走 `/api/ai/chat-stream`。目前两个入口都绑定到 `AiChatService`。Socratic 走 Wiki 和对应模式的 Prompt。教学包分支的服务端直出包括满足条件的编号展示及澄清文本，主题分类只在满足候选、输入长度等条件时辅助匹配。运行日志可按 `requestId` 核对 Release、模型、选中条目、证据和输出对象。 [Tutor 路由绑定](../../server/src/ai/ai.module.ts#L96) · [对话实现](../../server/src/ai/ai-chat.service.ts)

## 4. Wiki 正文如何检索

```mermaid
flowchart TD
    Pages["读取本轮 Release 的 Wiki Markdown"] --> Size{"正文估算超过 6000 token？"}
    Size -->|"否"| Full["直接传入完整 Wiki 快照"]
    Size -->|"是"| Query["准备检索查询与向量<br/>部分课程问法会扩展查询"]
    Query --> Parallel["并行发起同一 Release 的两路查询"]
    Parallel --> Vector["向量相似度检索"]
    Parallel --> Lexical["正文和标题的关键词匹配"]
    Vector --> Merge["合并两路排名、去重和筛选"]
    Lexical --> Merge
    Merge --> Budget["按正文预算选取段落，并附上来源"]
    Full --> Prompt["进入 Tutor Prompt"]
    Budget --> Prompt
```

进入 Wiki 分支时，按正文长度决定读取完整快照或检索分块。混合问题针对尚未获得证据的子问题补查。 [上下文组装](../../server/src/ai/tutor/course-context.ts) · [向量与关键词检索](../../server/src/ks/prisma-knowledge.client.ts#L146) · [发布索引](../../server/src/knowledge/indexing.service.ts)

### 定义问法和追问的证据规则

- 「什么是 trajectory（轨迹）？」唯一命中已发布定义时，由定义主答。先给出核心含义，有材料时补一句直观解释。
- 「能从轨迹的形状判断速度吗？」可以由适用的教授问答主答。混合问法保留整句的前提和条件，按独立子问选证据。有序路径直接展示已核实的定义和教授原文。只为未覆盖的部分补查，向生成步骤传入完整需求和已答范围，不要求重写已发布的答案。
- 「可以解释一下吗？」和「举个例子」沿用最近一轮明确问题的概念、具体问法和仍适用的条件。比如「为什么状态变量要有数值和单位？」后的举例，应说明数值和单位的作用。要求换例子时检查是否重复，修改单位时以新条件核验证据。当前点名新概念时以当前问题为准，上一问出现多个可能指向时请学员确认。
- 对解释性追问，在同一 Release 和允许的教学用途内，结合本轮问题与历史定位目标。先前命中的教授问答只占一个候选位置，允许改用更能说明本轮关系的新条目。历史对话不作为课程依据。明确换题不继承旧条件，要求追溯来源或逐字引用时保留原出处。题号、图片和公式等明确指向继续由各自的路径处理。
- 在同一候选范围内，可用多张卡分别支撑同一问题的不同环节。按原文位置合并重叠摘录并保留条件及来源。缺少因果过程、比较维度、应用条件或必要例证时，按缺口补查课程内容。查不到依据就说明边界。
- 适合独立展示的部分答案先按原文交付。只能证明一个环节的摘录作为讲解依据，保留题名和限定，不把它当作已回答的问题。补答可看到本题已展示的必要摘录，独立答完的子问不再送入生成。遇到「刚才的解释」等省略表达，结合当前整问、适用的上问和获准题名检索。前一轮对话只用于定位。
- 用 `teaching.orderedLecture.decisions` 区分候选、模型判定、校验及超时。核对 `removedDuringPreparation`、`omittedEvidenceIds`、`supportingEvidenceIds` 可分别定位整理时移除、因长度省略及送入补答的卡片。`finalCoverage` 记录补查前的材料覆盖程度，学生最终是否理解需另行评审。
- 学员要求讲稿原话时使用核验过的关联原文或本轮找到的讲稿片段。找不到实际原文时说明情况。定义正文仍可作为课程解释。

用 `teaching.definitionRouting` 核对定义意图和主条目，用 `followUpRouting` 核对其它追问的意图、上一问的摘要哈希、QA 和补查结果。回归检查实际选中的条目、送入模型的证据、讲稿是否按需要调用，以及编号是否对应本轮提供的来源。 [追问目标](../../server/src/ai/tutor/lecture-follow-up.ts) · [Lecture 路由回归](../../server/src/ai/ai-chat.service.spec.ts)

## 5. 一轮请求中的并行与串行

| 环节 | 实际执行顺序 |
| --- | --- |
| 打开 Portal Tutor | 会话历史和欢迎语并行读取。这发生在打开对话时。 |
| 提交问题 | Portal 依次校验权限、读对话和检查可用性。Tutor 确定 Release、限流并加载快照后，才进行教学包匹配。 |
| Wiki 生成分支 | 模型及 Prompt 配置与 Wiki 上下文并行准备，两者齐备后组装 Prompt。若给了多个正文查询，主查询和补充主题查询可并行。 |
| 长正文的单次查询 | 先生成查询向量，再并行发起向量 SQL 和关键词 SQL，最后合并结果。个别主题的补充查询仍按代码顺序调用。 |
| 教学包与生成 | 教学包先匹配，再决定采用教授依据、澄清、进入 Wiki，或生成。主题匹配不确定且满足条件时，先等待主题分类模型的结果，再决定是否需要生成回答。 |
| 旁路任务 | Tutor 日志异步写入。Release 创建后的 Wiki 索引也异步构建，创建响应可以先返回。 |

[Portal 对话入口](../../../LearningGuidePortal-dev/app/api/ai-tutor/route.ts) · [Tutor 配置与上下文并行](../../server/src/ai/ai-chat.service.ts#L430) · [Wiki 多查询](../../server/src/ai/tutor/course-context.ts#L134) · [Wiki 两路 SQL](../../server/src/ks/prisma-knowledge.client.ts#L146)
