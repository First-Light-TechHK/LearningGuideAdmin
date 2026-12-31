# Phase 3 知识库文件传输验收

对应[实施手册第 3 节](./Knowledge_Assessment_Implementation_Manual.zh-CN.md#3-知识库所有文件传输显示进度)。2026-12-23 在 Backoffice-dev 本地工作区验证，基础提交 `2c42874`，包含未提交的知识库改动。未改课程管理、数据库、文件格式、服务端权限或发布流程。

## 操作与预期

| 入口 | 改动与原因 | 验收方法 |
|---|---|---|
| 知识页面 → 上传文档建页 | 区分上传、转换、预览、写入。请求超时后按原请求 ID 和页面内容核对结果 | 选择文档，点下一步，预览后导入。转换期间关闭应丢弃结果，建页期间不能重复提交 |
| 页面编辑器 → 本地上传图片 | 进度跟随当前页面，插入后提示成功 | 在编辑器右键选图，确认图片出现在当前页。超限文件不发请求 |
| 教学条目 → 引用对象、旧条目中的添加图式 | 两个文件控件各自显示进度，成功才替换图片 | 先上传成功，再让第二次返回错误，确认原图仍在。嵌入式入口用旧类型条目验证 |
| 教学条目 → 导入 | 模板和示例改用统一下载。分片传输、读取、复检和写入有独立状态 | 选多个类型，分别下载模板、示例。限速上传 Excel，取消后重试，修改关联并确认写入 |
| 教学条目 → 下载 | 计算关联条目期间锁定选择，保留原选择和复核摘要 | 勾选误解及关联条目，确认数量，检查下载的工作簿名和请求摘要 |
| 版本历史 → 上传版本包 | 预览和应用各上传一次，分别展示进度，应用后保留待核对清单 | 测试预览成功、应用失败、原文件重试及待核对条目。响应丢失时先通过预览查询是否已导入 |
| 版本历史 → 下载 | 停用课程的草稿包、版本阅读材料 ZIP 和知识库包均走流式下载 | 下载草稿时关闭窗口，确认无迟到保存。双选版本文件，第二份失败后只补第二份 |
| 交互式课件 → 上传课件 | HTML 和 ZIP 共用带进度的上传请求，保留课件 ID、版本、权限和列表刷新 | 上传后核对版本可选。网络错误时先重读版本列表，无法确认则提示核对 |

停用的 Word 导入与分批导出没有从知识库标签进入的调用链。现有功能保持关闭。外部网页导航和自动加载的预览资源不属于用户发起的文件传输。

## 如何读进度

- 有可靠总量时，显示字节数和百分比。普通上传以请求体为单位，包含表单字段。Excel 按每片请求体的进度折算工作簿字节，重试按该片最高进度计一次。完成前百分比最多显示 99%。
- 未知长度或响应经过压缩时，只显示已接收字节和动态条。生成、转换、读取、写入和核对结果期间没有虚构百分比。多文件显示当前序号，不估算总百分比。
- 下载完成提示表示已交给浏览器，无法证明用户选定了磁盘路径。下载连续 180 秒未收到响应或后续数据即停止。文件传输仍通过浏览器 Blob 保存，大文件仍需相应内存。
- 写入期间不提供取消操作。工作簿响应不明时先查同一会话，仍在保存或查询失败时只能再次核对或关闭，查到已保存后刷新。文档重试沿用原请求 ID。

## P01–P07 回查

| 编号 | 结果 | 可复核证据 |
|---|---|---|
| P01 | 通过 | `knowledge-editor.e2e.test.mjs` 覆盖文档预览、编辑器插图、两处引用图片、两种课件文件、Excel 导入导出和版本历史。模板、示例、草稿和两种版本文件另由下述组件测试逐个触发 |
| P02 | 通过 | Chromium 对 6 MiB 合成文件按 2 MiB/s 限速，第一片首次返回 503，服务端收到的分片序号为 0、0、1。传输测试对两片共 8 字节的样本断言进度为 2、4、4、4、6、8 |
| P03 | 通过 | 本地 HTTP 在首字节前等待，再分两段发出无长度响应。浏览器显示 4 B 且无百分比，下载名为 Template.xlsx，保存内容逐字节与夹具一致。另测压缩响应、已知总量及编码文件名 |
| P04 | 通过 | `knowledge-release-index.test.tsx` 检查两次各 50% 的上传状态、校验、等待确认、写入和失败后原文件重试。动作顺序为 preview、apply、apply |
| P05 | 通过 | 同文件测试确保请求依次为 export、package、package，保存的两份文件各一次 |
| P06 | 通过 | 浏览器验证取消会清理上传会话。传输测试检查 401/403、断流、超时重试和切课。版本历史测试检查关闭后迟到响应不保存。建页、工作簿分别核对写入超时后同一请求 ID、同一上传会话 |
| P07 | 通过 | 预览提醒、应用后保留 Card 1 作为单独待核对项，另测导入草稿后刷新目标课程 |

## 验证记录

在 `Backoffice-dev/client` 通过 3 GiB 内存护栏串行运行。以下列出 Node 参数，复测同名用例只计一次。

| 命令或批次 | 结果 |
|---|---|
| `node node_modules/oxlint/bin/oxlint --threads=1` | 0 错误，原有 `e2e/fixtures/application-multi/main.tsx:11` 有一条 Fast Refresh 警告 |
| `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.app.json --pretty false` | 通过 |
| `node --experimental-strip-types --import ./tests/support/register.mjs --test --test-concurrency=1` 后接下表测试文件 | 41 项通过，包含 i18n 9 项、传输 5 项、建页 8 项、版本历史 9 项、教学条目 10 项 |
| `node --max-old-space-size=384 --v8-pool-size=1 --test-isolation=none --test --test-concurrency=1 --test-name-pattern='<筛选>' e2e/knowledge-editor.e2e.test.mjs` | Chromium 10 项通过，分三批运行 |
| `git diff --check` 及新增文件逐项检查 | 见本地工作区，保留此前未提交的改动 |

三批筛选分别为 `knowledge transfers`、`knowledge image transfers|knowledge courseware`、`right-click image|misunderstanding download|misunderstanding import|imports two selected|DOCX HTML|release history fits`。

采用当前前端源码、本地 Vite、Chromium、合成文件和隔离接口夹具。限速分片和流式下载经过本机真实 HTTP，课件和其他业务响应由测试模拟。未验证正式后端解析、数据库持久化、生产网络或系统保存对话框。没有修改共享课程数据。浏览器有既有 Ant Design 与 React 版本提示。

首次浏览器任务达到内存护栏上限，日志峰值 3091.11 MiB。保持同一上限，改用单测试进程、限制渲染进程并分批，成功批次峰值最高 1863.11 MiB。系统 Node 24.15.0 曾异常退出，复测使用本机已有 Node 24.24.0。临时 Vite 服务和浏览器均已退出。

## 本次文件清单

下列路径相对于 `Backoffice-dev`。共享文件中仅列出本阶段涉及的位置。

| 范围 | 路径及起始行 |
|---|---|
| 请求与传输 | `client/src/api/client.ts:48`、`client/src/api/fileDownload.ts:17`、`client/src/api/knowledge.ts:5`、`client/src/api/teachingCards.ts:124`、`client/src/backoffice/lib/upload.ts:23` |
| 中英文 | `client/src/backoffice/messages/zh-CN.json:1740`、`client/src/backoffice/messages/en-GB.json:1740` |
| 共享进度和步骤 | `client/src/components/knowledge/FileTransfer.tsx:17`、`client/src/components/knowledge/TeachingTransferStep.tsx:80` |
| 文档、图片和课件 | `client/src/components/knowledge/UploadDocumentModal.tsx:44`、`client/src/components/knowledge/PageEditor.tsx:122`、`client/src/components/knowledge/TeachingCardsPanel.tsx:245`、`client/src/components/knowledge/CoursewarePanel.tsx:182` |
| 工作簿 | `client/src/components/knowledge/TeachingSheetImportModal.tsx:32`、`client/src/components/knowledge/TeachingDownloadModal.tsx:23` |
| 版本历史 | `client/src/components/knowledge/PublishPanel.tsx:55`、`client/src/components/knowledge/ReleasePackageUpload.tsx:22`、`client/src/components/knowledge/ReleaseDownloadModal.tsx:25` |
| 测试 | `client/tests/knowledge-transfer.test.ts:1`、`client/tests/knowledge-create-page.test.tsx:146`、`client/tests/knowledge-teaching-cards.test.tsx:119`、`client/tests/knowledge-release-index.test.tsx:28`、`client/e2e/knowledge-editor.e2e.test.mjs:448`。另运行已有的 `client/tests/i18n-guard.test.ts` |
| 文档 | `docs/AI_tutor/Knowledge_Assessment_Implementation_Manual.zh-CN.md:102`、`docs/AI_tutor/Knowledge_Assessment_Phase3_Verification.zh-CN.md:1` |
