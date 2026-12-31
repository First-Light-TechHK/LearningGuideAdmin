# 知识库与 AI Tutor 第一、二批本机验收

2026-12-24 · [49 项验收清单](Knowledge_Assessment_Real_Acceptance_Matrix.zh-CN.md) · [实施手册](Knowledge_Assessment_Implementation_Manual.zh-CN.md)

本轮新增 18 项通过，未通过 0 项。第一批含此前已核实的 R02 共 12 项，第二批 7 项。两批合计 19/19。另有 A01 已在之前核实，累计真实验收 20/47。A10、E04 按手册单列模拟。未调用 OpenRouter，未做新一轮模型评分或教学验证。

## 验收方式和证据

- 本机 SCI001，使用管理员和有权限的学生登录。Playwright 驱动 Chromium，连接当前代码构建的 Backoffice、Nest 服务和本机 PostgreSQL。Portal 对照开发模式与本机独立构建。没有连接云端 DEV 或生产环境。
- 使用本机合成 Excel、图片、网页和知识库包。失败条件通过浏览器网络拦截或重放过时请求注入，重试成功、解析、预览、保存及回读由实际业务服务完成。没有撤销真实账号权限。
- 以下证据名相对工作区 `work/knowledge-accept-4-6-1224/batch12/`。按 `results.ndjson` 的 id 查时间和断言，配合截图查看。重复操作和复测只算同一项。R01 首次记录使用了错误的尺寸字段，复核按后一次读出的实际行列数计。测试脚本在上级目录，证据留在本机。
- 子任务并行核对代码和准备场景，浏览器、构建和测试均通过 Windows 内存护栏串行执行。一次启动因可用物理内存约 7,606 MiB 被拒。核实并停止已验完的 Portal 开发服务后执行独立构建。客户端构建峰值 3,288 MiB，Portal 构建 1,908.5 MiB，最后一轮浏览器验证 1,316.96 MiB。

## 第一批

| 编号 | 操作与结果 | 证据 |
|---|---|---|
| A09 | 误解卡选择接口两条记录，仅返回 courseId、lessonId、language、code、questionHash、title。登录学生检查学习页、理解页、概览、导航和 Flight。再用空答卷打开两课题目，点击 Application Test 的 Start，显示可填写表单。 | A09-boundary.json、A09-list、A09-flight、A09-first、A09-blank.png |
| X01 | 下载模板、示例、单独和联合导出。可见列为 Student question、Professor answer、Similar Questions (optional)，单独导出 D、E 隐藏。 | X01、此前 local-results/data.xlsx |
| X02 | 保存普通、专用、共用问答和误解卡。将三条问答 A 至 E 整行轮换，原课回导四条均为 same。核对专用标记、low/high 对应卡 ID、修订号。关闭无变化预览，清理四条样本。 | X02 |
| X04 | 上传中英文旧列、缺列、冲突、重复五组文件。缺列默认普通，冲突定位 D2，重复标出第 2、3 行。 | X04 |
| F01、F02、F06 | 完整定界符和旧矩阵可修、重复操作不可用、撤销恢复。缺括号、双表达式、分母歧义和负号歧义各自提示，保留原文。手改即时复检，六次 PATCH 成功。仅放行本机连接，模型调用为零。 | F01、F02、F06 |
| F03 | 原生公式移位定位 D2、D3，多对象和源码冲突分别定位 D2。第三条合法公式保持原值。 | F03 |
| F05 | 修改预览后在同一浏览器会话重放旧 PATCH 和应用请求，均为 409。无关合法行可选。关闭后再 PATCH 返回 400。在用条目仍为 163。 | F05-ready.png、F05 |
| R01、R03 | 识别三个表块，含表头为 3×4、3×2、5×3。缺结束、超宽、合并、计算式分别定位 A11、D6、A6、B6，重复编号定位 B1 和 B12，后续合法块独立识别。 | R01、R03 |
| R02 | 沿用此前网页编辑、保存、刷新、导出和回传结果。原工作簿 A5:D7 的 12 个显示值和位置已逐格核对，本轮不重复计数。 | 上级目录 local-results/data.xlsx、local-results/X01-roundtrip.png |

## 第二批

| 编号 | 操作与结果 | 证据 |
|---|---|---|
| P01 | 按手册 3.1 检查可用入口。除 Excel 和包传输外，还验证文档转换建页、正文插图和自动保存、独立和嵌入图片上传与显示、HTML 和 ZIP 课件上传为草稿、停用知识库草稿下载。进度可见，结束清理。旧 Word 入口保持停用。 | P01-doc、P01-editor、P01-embed、P01-standalone、cancel-zh、P01-html、P01-zip、P01-draft |
| P02 | 限速上传 5,310,011 字节。第一片注入 503，分片 0、0、1 的结果为 503、200、200。进度由 3% 升至 99%，完成后 201，预览两张表。 | P02 |
| P03 | 延迟实际模板响应并以无长度分块传输，界面显示生成中、3.4 KB、10.9 KB，没有百分比。与原响应 11,159 字节逐字节一致。 | P03 |
| P04 | 版本包预览成功，应用阶段注入 503。保留原文件，重新预览、确认应用均 201，回读只新增一份版本。 | P04-release-failed.png、P04 |
| P05 | 双包下载第二项注入 503，重试只取第二项。请求顺序 export、package、package。两份 ZIP 分别为 3,282,442 和 8,716,829 字节，解包 6 和 42 项。 | P05 |
| P06 | 结合此前 10% 取消及重传，补测模拟断网三次、403 一次，两次会话取消均 201。延迟转换时关闭并切换 ERH001，无旧进度回写。 | P06-errors、P06-switch |
| P07 | 上传、校验、待确认、应用分别可见。应用前后均有 1 条待核对，回读关联数为 0。再传原课已有版本包，成功识别重复，未覆盖。 | P07-release-pending.png、P07、P07-validate |

为避免触发外部向量服务，P04、P07 用一张卡、零页面的合成版本跑实际应用。界面显示索引构建失败，符合 `server/src/knowledge/indexing.service.ts:111` 对空分块的处理。两项覆盖传输、应用与关联状态。未验证向量索引、版本启用或新版本教学。原课含页面的包只做预览。

## 发现问题、修复和复验

1. **A09** 开发模式下，文件读取 Promise 的内容进入 React 调试响应。学习页原始响应含 208 个 referenceAnswer 字段，两个课时的答案样本分别命中 12 和 4 段。修复前本机独立构建未命中。在 Portal 的 `repositories/readPrivateText.ts:5` 用回调接收私有文本，Promise 只通知读取完成。接入 `repositories/productRepository.ts:53`、`repositories/lessonAssessmentRepository.ts:48` 的本机读取路径，测试见 `tests/unit/read-private-text.test.ts:9`。修复后重新登录，开发模式两页、导航、Flight、概览和答前题目均无匹配。两课已有报告，另用独立构建共用本机登录和课程、隔离空答卷目录。两课返回 200，data 为 null，题目 reference 为空数组。未执行提交，未清空历史答卷。
2. **P04、P07** 缺少 bilingual 的草稿曾被接受，打开条目列表时读取 conceptLabel 失败。清除该测试条目后，在 `server/src/releases/release-package.ts:129` 和 `:655` 增加结构检查，兼容紧凑引用并保留历史已删除条目。回归见 `server/src/releases/knowledge-migration.spec.ts:19`。两种畸形包均返回 400，合法草稿和版本可用。现有 6 页、296 条记录（含已删除）、40 张图片的包预览返回 201。
3. **P01** 中文嵌入引用弹窗的 Cancel 改为共用本地化文案，见 `client/src/components/knowledge/TeachingCardsPanel.tsx:912`、`client/e2e/knowledge-editor.e2e.test.mjs:531`。重新构建后两处图片均上传 201、加载 200，中文按钮显示“取消”。失败保留原图另有自动化回归。

## 回归与收尾

- Backoffice server 运行 ESLint、`tsc --noEmit -p tsconfig.build.json --incremental false`、`jest --runInBand knowledge-migration release-package`，相关测试 16 项通过。
- Backoffice client 运行 oxlint、`tsc -p tsconfig.app.json --noEmit --incremental false`、`node --test --test-concurrency=1 --test-name-pattern=knowledge.image.transfers e2e/knowledge-editor.e2e.test.mjs`，目标测试 1 项通过，Vite 构建成功。存在 Ant Design 与 React 兼容提示。
- Portal 运行 ESLint、TypeScript noEmit、Node 串行测试，覆盖 application-assessment-api、modeling-life-lesson2-assessment-api 和 read-private-text 三个测试文件，5 项通过。本机 Next 独立构建完成 191/191，存在编译和 lint 警告。
- `cleanup` 核对在用条目 163，当前版本和编辑版本指针未变，临时页面和临时版本均为 0。临时课件已删除，图片及软删除、审计记录沿用系统保留机制，未强制清库。
- `cleanup-retired` 按单次授权在本机事务内以 NOWAIT 排他锁核对两个测试 ID、标记和空关联，临时停用单个保护触发器，删除 KB-Transfer-f5b6bab6a、KB-Transfer-d291c3e4f 后恢复。提交前后核对定义不变、状态 O，剩余 0 条。未变更其他停用记录。
- 已移除空答卷环境的临时目录连接。3011、6411 已释放，Portal 3014 已停止，原 Backoffice 3038、5250 继续运行。未提交、推送或部署。
