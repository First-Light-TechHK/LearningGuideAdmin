# Admin 教学条目 · 误解 Excel 导入导出实施方案

2026-12-14 · 已实施，见[改动文件与验证结果](#实施记录)。下文保留开发前的方案与行号，实施记录列出当前入口。

## 交付范围与第一步

在「Knowledge → 教学条目」已有的导入和下载窗口中加入第六种类型「误解」。教研人员可以只用名称、正确回答两列新建误解，也可以一次导入定义、教授问答、误解和引用对象。下载时可选择带出关联内容，回导时先预览改动，再更新原条目。

**第一步**在 [teaching-workbook.spec.ts:140](../../server/src/releases/teaching-workbook.spec.ts#L140) 和 [teaching-workbook-upload.spec.ts:276](../../server/src/releases/teaching-workbook-upload.spec.ts#L276) 增加两列最小模板、混合工作簿和原样回导用例。以现有五类工作表的测试作为兼容基线，在接通写入前先验证解析结果和关联目标。

本次只改 Backoffice 的教学条目工作簿流程。沿用 `TutorTeachingCard`、现有权限、上传会话和发布流程。预计无需新依赖、数据库迁移、Portal 改动或 AI Prompt 调整。导入更新编辑区，Live 继续使用原版本。

- **保留**已有误解的历史摘录、来源页面、应用题绑定，保留追问用途和同一深度内的顺序。
- **不批量改写**知识页面的应用题绑定，不自动迁移旧版 `misreading`，不因 Excel 缺行而删除条目。
- **建议的交互默认值**为按已选条目下载，勾选「同时导出关联的教学条目」后才扩大范围。导入预选可新增的有效行，更新、改名、清空关联均需显式勾选。下文的接口扩展和工作簿格式为拟议设计。

## 现状与改动依据

| 已核实的现状 | 对实现的影响 |
| --- | --- |
| [TeachingCardsPanel.tsx:48](../../client/src/components/knowledge/TeachingCardsPanel.tsx#L48) 将旧 `misreading` 放在误解分组，[同文件:588](../../client/src/components/knowledge/TeachingCardsPanel.tsx#L588) 单独筛选下载条目 | 下载按保存的 `draft.type === 'misunderstanding'` 筛选。旧条目只提示数量，不混入新模板 |
| [teaching-import-files.ts:31](../../server/src/releases/teaching-import-files.ts#L31) 定义五类 Sheet。[teaching-cards.service.ts:947](../../server/src/releases/teaching-cards.service.ts#L947) 和 [TeachingSheetImportModal.tsx:162](../../client/src/components/knowledge/TeachingSheetImportModal.tsx#L162) 都将其他类型按引用对象处理 | 显式区分定义与问答、误解、引用对象。保留旧单表入口和三列解析代码的适用范围 |
| [teaching-cards.service.ts:157](../../server/src/releases/teaching-cards.service.ts#L157) 规范字段，[同文件:2090](../../server/src/releases/teaching-cards.service.ts#L2090) 按课程校验目标类型及前置链 | 复用单条约束，批量预览额外校验待写入的最终关系。避免每条误解重复查询全课程 |
| [TeachingCardsPanel.tsx:303](../../client/src/components/knowledge/TeachingCardsPanel.tsx#L303) 将应用题绑定写到 `Page.sectionTags`，[application-plan.ts:301](../../server/src/ks/contract/application-plan.ts#L301) 发布时按 ID 读取 | 同课更新必须保留误解 ID。工作簿不写页面，跨课导入后由目标课程自行绑定应用题 |
| [teaching-cards.service.ts:1787](../../server/src/releases/teaching-cards.service.ts#L1787) 为随误解新建的问答设置 `socraticOnly`，[teaching-card-publication.ts:57](../../server/src/releases/teaching-card-publication.ts#L57) 据此决定是否进入 Lecture | 保留问答用途。普通问答即使被用作追问，也不能自动变成追问专用 |

## 阶段一 · 确定模板与兼容规则

**交付**　扩展 [teaching-import-files.ts:397](../../server/src/releases/teaching-import-files.ts#L397) 的表头匹配、读写和示例生成，在 `workbookDefinitions` 中注册 `Misunderstandings`。英文表头导出，中文和英文表头均可导入，按表头识别列，允许调换顺序。误解单选示例只含自足的数据，混合示例只引用一同生成的工作表。

| 列 | 英文表头 | 中文表头 | 规则 |
| --- | --- | --- | --- |
| A | Misunderstanding name | 误解名称 | 必填，最多 200 字符 |
| B | Common misunderstanding | 常见误解描述 | 选填，最多 4000 字符 |
| C | Correction | 正确回答 | 必填，最多 12000 字符，支持 Markdown 和课程引用编号 |
| D | Related definitions | 关联定义 | 选填，每行一个定义名称，最多 30 个 |
| E | Low depth questions | 低深度追问 | 每行一个教授问答主问题，对应 `low` |
| F | Medium depth questions | 中深度追问 | 同上，对应 `medium` |
| G | High depth questions | 高深度追问 | 同上，对应 `high`，三列合计最多 30 道 |
| H | Parent misunderstanding | 前置误解 | 选填，最多一条。后置误解从前置关系反查 |

**读写规则**

1. 新建时缺失选填列视为空。更新时缺列保留原值，存在列且留空只清除此列。先合并再校验，避免只更新低深度时误删中、高深度。缺失两列必填表头之一报告工作表错误，单行必填值为空只拦截该行。
2. 定义和主问题按原有 [cellKey:30](../../server/src/releases/teaching-sheet-rows.ts#L30) 规则匹配。单个名称或主问题内部的换行在列表中折叠为空格，不改目标正文。匹配后使用条目 ID，禁止同一问答在一条误解里重复出现。保留各深度内原顺序，三列未修改时保留原始 `followUps` 数组，避免原样回导产生新修订。
3. 正确回答复用 [teaching-sheet-rows.ts:192](../../server/src/releases/teaching-sheet-rows.ts#L192) 的编号解析和 [同文件:280](../../server/src/releases/teaching-sheet-rows.ts#L280) 的可移植引用转换，明确处理 C 列，保护代码块及自定义链接文字。无法转换的引用标注原条目，禁止静默丢失。
4. 普通五类模板保持原样。包含误解和教授问答的工作簿在 `Professor Q&A` 末尾提供选填 `Socratic only`（`Yes` / `No`）。新问答缺省按普通问答创建，原有问答保留其用途。已有用途与文件冲突时提示核对，避免批量改变 Lecture 可见范围。
5. 沿用 [teaching-import-files.ts:74](../../server/src/releases/teaching-import-files.ts#L74) 的限制，误解每表 500 行，图片每表 300 行，工作簿合计 1800 行、100 MB。展开关联后重新检查，超限提示拆分，禁止截断。

**通过条件**　两列和八列文件均能读回。中文乱序表头、缺列、空列、单元格换行、重复追问、公式单元格和超长文本分别有测试。原五类文件表头和旧单表解析测试继续通过。

## 阶段二 · 下载误解及关联内容

**交付**　在 [TeachingDownloadModal.tsx:48](../../client/src/components/knowledge/TeachingDownloadModal.tsx#L48) 的条目选择页增加关联导出选项。确认页按类型列出“手选”和“自动带出”数量。只下载误解仍保留关联名称、问题和引用编号，方便在原课程修改后回导。

**服务端处理**

1. 扩展 [downloadTeachingWorkbook:542](../../server/src/releases/teaching-cards.service.ts#L542)。当前导出只取选中 ID 并提取 draft，需同时保留 `id / revision / courseId`，读取同课程未删除的关联目标。只使用已保存内容，浏览器内未保存的修改不参与导出。
2. 勾选后从已选误解沿前置链向上查找，收集每条误解的定义、追问及相关正文中的图片、公式、书籍。按 ID 去重，手选优先计数。避免沿后置关系带出整门课，不包含应用题页面。缺失、跨课程或循环依赖列出来源条目。
3. 复用 `POST .../teaching-cards/export/workbook`。建议增加可选 `includeRelated` 和 `previewOnly`，仅开启关联导出时先请求清单及其摘要。确认下载时重算选中内容、关联 ID 和修订，摘要变化则刷新清单。原有仅传 `sheets` 的调用仍返回 Excel。
4. 含误解的导出文件为误解、定义、问答行附带隐藏的来源课程、条目 ID、版本和原名称，按行保存，避免按 Excel 行号锁定目标。读写端同时登记这些内部列，过滤工作表和校验表头时保留已有 `_TeachingReferences` 与公式元数据。必要时附带原关联 ID 与显示值，用于区分同名项和跟随本批改名。只把这些字段作为匹配线索，服务端核对课程、类型、版本和访问权限。模板不要求人工填写。

**通过条件**　选择两条共享一个定义、一条共用追问的误解。关闭关联导出时只有两条误解，开启后共享条目各出现一次。手动同时选中共享条目，数量不重复。下载确认期间有人改动目标时，提示重新核对。

## 阶段三 · 预览、匹配和选择

**交付**　沿用「选择类型 → 上传文件 → 预览并导入」。在 [teachingCards.ts:62](../../client/src/api/teachingCards.ts#L62) 注册类型，在 [TeachingTransferModal.tsx:10](../../client/src/components/knowledge/TeachingTransferModal.tsx#L10) 复用现有多选入口，补齐 `zh-CN.json`、`en-GB.json` 的搜索、帮助和错误文案。补充 [teachingCards.ts:78](../../client/src/api/teachingCards.ts#L78) 的预览字段和中英文提示。每条误解显示新增或更新、定义数、各深度追问数、前置误解及将解除的关联。错误定位到工作表、单元格和具体名称。保留其他有效行的选择能力。

**处理顺序**　[previewTeachingWorkbook:937](../../server/src/releases/teaching-cards.service.ts#L937) 在同一份课程快照内先解析引用对象，再准备定义、问答和误解的候选目标。为本批新增行分配会话内稳定 ID，待所有目标可查后解析关联。行号只用于定位本次文件和显示错误，不能用作库内标识。

| 情况 | 建议的预览结果 |
| --- | --- |
| 同课导出，ID、类型、修订一致 | 优先绑定原条目。改名显示旧名与新名，需手动勾选确认。原样回导标记“无变化” |
| 来源与目标课程不同 | 来源 ID 只用于识别工作簿内互相引用的行，不能直接写成目标课程的关联 ID。在目标课程按类型和名称或主问题重新匹配，新增时使用目标课程的新 ID |
| 新模板无隐藏信息 | 唯一同名提示更新，无匹配提示新增。回答相同但名称不同只提示可能改名 |
| 同课来源已删除、修订过期、重复 ID，或排序使名称明显指向另一条记录 | 展示冲突和差异，禁止静默改写。重新导出、修正文件或明确重选合适目标 |
| 关联名称有多个候选 | 显示名称、内容摘要及版本，手选后重新校验。不能依赖列表顺序自动选择 |
| 关联目标在本文件中新增或更新 | 复用 `requires` 标出依赖行。未勾选、校验失败或缺少所需权限时，说明原因，阻止提交依赖它的行 |
| 关联目标在目标课已有且无变化 | 直接引用，不要求勾选“无变化”行。不存在且未随文件提供时定位到具体单元格 |
| 深度不全或低深度少于两道 | 给出与 [socratic-package.ts:160](../../server/src/ks/contract/socratic-package.ts#L160) 一致的覆盖提示，允许保存 |

**选择变更**　扩展 [TeachingSheetImportModal.tsx:53](../../client/src/components/knowledge/TeachingSheetImportModal.tsx#L53) 对依赖的检查，覆盖“误解 → 问答 → 图片”等多层情况。沿用现有行选择和 `binding`。为解决重名及部分勾选导致的关系变化，建议新增 `PATCH .../transfer/:token/review`，只在上传会话内根据所选目标、关联和勾选行重算预览，不重传文件或写库。限定原课程、原员工及可编辑会话，过期响应不能覆盖最新选择。提交前以最新预览为准。

**通过条件**　子误解排在前置误解之前也能解析。重复问题、同名歧义、自关联、跨多层循环、缺失引用和未勾选依赖均能定位。调整目标后，新增、更新和解除关联的计数同步刷新。

## 阶段四 · 原子保存和发布回归

**交付**　在 [teaching-workbook-upload.service.ts:299](../../server/src/releases/teaching-workbook-upload.service.ts#L299) 和 [applyTransferWorkbook:1300](../../server/src/releases/teaching-cards.service.ts#L1300) 接入误解保存。沿用原有 `PATCH` 仅更新、`POST` 可含新增的分工。[route-access.ts:79](../../server/src/backoffice/nest/route-access.ts#L79) 的下载查看权限和预览编辑权限保持不变。

1. 校验会话、选择和依赖。锁定课程后复核工作区时间戳、每个更新目标及所依赖条目的版本、类型和内容摘要。以服务端保存的文件行重新解析，失效时拒绝写入并要求刷新。
2. 将本次实际选中行覆盖到课程原有关系上，未选中的行保留库中状态。批量构建 ID 索引，检验最终前置关系无环。允许合法的父子调换，避免按 Excel 顺序逐行验证造成临时环。
3. 同一事务内依次保存引用对象、定义及问答、前置误解、其余误解。让 [saveTeachingSheet:1486](../../server/src/releases/teaching-cards.service.ts#L1486) 使用预留 ID 或返回行与真实 ID 的映射，避免关联指向临时编号。复用 `draftOf` 和 `saveEntry` 的规范化、修订和保存人逻辑。同课更新保留 `evidence`、`sourcePageId` 及其他未由模板维护的字段。
4. 任一选中行写入失败则整批回滚，沿用现有上传会话的暂存资源清理和相同请求重试机制。成功后刷新条目列表，保留未保存的本地草稿及冲突提示。仅修改明确选中的内容，不写 `Page.sectionTags`，不创建或切换 Live。
5. 在测试课程手动创建 Release。核对 [releases.service.ts:207](../../server/src/releases/releases.service.ts#L207) 编译的 `socraticPackage`、追问顺序、引用及应用题绑定，检查普通问答与追问专用问答的 Lecture 可见范围。

**通过条件**　原样回导新增 0、更新 0，修订不变。改名更新后 ID 不变、修订只增加一次。预览后篡改目标、并发编辑、权限不足、最后一条写入失败都不能造成部分写入。重复提交同一成功请求不增加修订。

## 贯穿验收的样例

准备测试课 A 和空白课 B。在 A 中建立前置误解“按单词计数”、子误解“一个英文单词一定等于一个 Token”、定义“Token”、低深度专用追问“什么是 Token？”和图片 `L1-I01`。让子误解引用该图，并在应用题页面绑定子误解。

| 操作 | 可核对的结果 |
| --- | --- |
| 只选子误解，勾选关联导出 | 共 5 条，含两条误解、一个定义、一道问答和一张图片。应用题不随文件导出 |
| 在 Excel 中整行排序，将子误解改名并回导 A | 只更新子误解，原 ID、应用题绑定、前置关系和追问深度不变 |
| 删除低深度列回导，再单独测试保留该列并清空 | 第一次保留追问，第二次预览明确解除一条关联。原问答仍存在 |
| 将原始文件的四类工作表全部选中导入 B | 新增 5 条，只引用 B 的条目。专用追问仍限苏格拉底使用，不自动绑定 B 的应用题 |
| 在另一目标课预置两条同名定义再导入 | 预览要求选定关联目标。确认后只指向所选条目 |
| 取消新图片或新问答，或使两条误解互为前置 | 受影响行不可提交并展示原因。无关有效行仍可导入 |

## 开发顺序与验证安排

阶段一确定列名、示例与预览数据结构后，阶段二下载与阶段三导入可分别开发。阶段四依赖阶段三的目标映射，完整往返验收需要阶段二和阶段四均完成。同步更新 [Teaching_Entries_and_Tutor_Flow.md:39](Teaching_Entries_and_Tutor_Flow.md#L39) 的类型、模板及旧版误区说明。

## 实施记录

2026-12-14 已接入「Knowledge → 教学条目 → 导入 / 下载」。下载默认只含手选条目，可勾选关联内容。导入默认只勾选有效新增行。重选重名目标时，服务端重算预览。改变勾选时，客户端即时检查依赖，提交时服务端在事务内复核选中行、版本和最终前置关系。不会创建 Release 或切换 Live。

| 范围 | 改动文件与入口 |
| --- | --- |
| 工作簿、引用与误解关系 | [teaching-import-files.ts:49](../../server/src/releases/teaching-import-files.ts#L49)、[teaching-sheet-rows.ts:153](../../server/src/releases/teaching-sheet-rows.ts#L153)、[teaching-misunderstandings.ts:91](../../server/src/releases/teaching-misunderstandings.ts#L91) |
| 下载、预览与保存 | [teaching-cards.service.ts:557](../../server/src/releases/teaching-cards.service.ts#L557)、[releases.controller.ts:260](../../server/src/releases/releases.controller.ts#L260)、[teaching-workbook-upload.service.ts:299](../../server/src/releases/teaching-workbook-upload.service.ts#L299) |
| Admin 入口与接口 | [teachingCards.ts:62](../../client/src/api/teachingCards.ts#L62)、[TeachingCardsPanel.tsx:588](../../client/src/components/knowledge/TeachingCardsPanel.tsx#L588)、[TeachingTransferModal.tsx:17](../../client/src/components/knowledge/TeachingTransferModal.tsx#L17) |
| 下载和导入交互 | [TeachingDownloadModal.tsx:40](../../client/src/components/knowledge/TeachingDownloadModal.tsx#L40)、[TeachingSheetImportModal.tsx:107](../../client/src/components/knowledge/TeachingSheetImportModal.tsx#L107) |
| 中英文提示 | [zh-CN.json:1617](../../client/src/backoffice/messages/zh-CN.json#L1617)、[en-GB.json:1617](../../client/src/backoffice/messages/en-GB.json#L1617) |
| 服务端回归 | [teaching-workbook.spec.ts:22](../../server/src/releases/teaching-workbook.spec.ts#L22)、[teaching-workbook-upload.spec.ts:376](../../server/src/releases/teaching-workbook-upload.spec.ts#L376)、[teaching-misunderstandings.spec.ts:96](../../server/src/releases/teaching-misunderstandings.spec.ts#L96) |
| 客户端与浏览器回归 | [knowledge-teaching-cards.test.tsx:200](../../client/tests/knowledge-teaching-cards.test.tsx#L200)、[knowledge-editor.e2e.test.mjs:440](../../client/e2e/knowledge-editor.e2e.test.mjs#L440) |
| 使用说明与本方案 | [Teaching_Entries_and_Tutor_Flow.md:39](Teaching_Entries_and_Tutor_Flow.md#L39)、[Misunderstanding_Excel_Implementation_Plan.md:1](Misunderstanding_Excel_Implementation_Plan.md#L1) |

### 验证结果

以下记录相关检查，按工作目录列出主要命令。Windows 上使用 3 GiB 内存护栏分批串行执行。测试合计 **115 项通过，2 项跳过**。

| 目录 | 命令 | 结果 |
| --- | --- | --- |
| server | `node.exe node_modules/eslint/bin/eslint.js` 加上述 9 个服务端文件 | 通过 |
| server | `node.exe node_modules/typescript/bin/tsc -p tsconfig.build.json --noEmit --incremental false` | 生产代码通过 |
| server | `node.exe node_modules/typescript/bin/tsc -p tsconfig.json --noEmit --incremental false` | 未通过。[course-readings.e2e-spec.ts:410](../../server/test/course-readings.e2e-spec.ts#L410) 有 1 处 TS2339，读取 `SuccessResponse<ImportResult>` 上不存在的 `data`，本次未修改该文件 |
| server | `node.exe --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --runTestsByPath` 加上述 3 个工作簿及误解测试文件 | 27 项通过，含真实 .xlsx 往返、保持 ID 的改名、过期下载清单、关联与回滚重试 |
| server | 同一 Jest 命令加 `src/releases/teaching-cards.types.spec.ts src/ks/contract/socratic-package.spec.ts src/ks/contract/application-plan.spec.ts` | 45 项通过 |
| server | 同一 Jest 命令加 `src/releases/teaching-transfer.pg.spec.ts src/releases/teaching-batch.pg.spec.ts` | 3 项通过，2 项跳过。缺少隔离库 `RELEASE_WORKSPACE_TEST_DATABASE_URL` |
| client | `node.exe node_modules/oxlint/bin/oxlint` 加上述 7 个客户端代码和测试文件 | 通过 |
| client | `node.exe node_modules/typescript/bin/tsc -p tsconfig.app.json --noEmit` | 通过 |
| client | `node.exe --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1` 分别运行 `tests/knowledge-teaching-cards.test.tsx`、`tests/knowledge-editor-regressions.test.tsx`、`tests/i18n-guard.test.ts` | 37 项通过 |
| client | `node.exe --test --test-concurrency=1 --test-isolation=none --test-name-pattern="<筛选词>" e2e/knowledge-editor.e2e.test.mjs` 分别筛选 `misunderstanding import`、`misunderstanding download`、`selected reference sheets` | 使用模拟 API 的浏览器测试 3 项通过。首次合跑触发内存上限，改为按需加载测试数据并拆分执行 |

工作簿事务测试使用模拟存储和数据库。已验证 Socratic 包编译逻辑，未在真实课程中执行数据库写入、创建 Release 或切换 Live。

## 切换与回退

建议先部署兼容旧客户端的 Server，再接入 Admin 入口。先用测试课程执行上面的往返场景，再在目标课程少量条目上核对确认页。若发生误绑、丢失关联、旧模板不能读取或用途改变，暂停误解导入，优先回退客户端并保留能读取新文件的 Server。已经写入的数据不会随代码回退自动恢复，按导入前保留的课程快照或原始导出核对受影响 ID 和修订，避免覆盖后续人工编辑。
