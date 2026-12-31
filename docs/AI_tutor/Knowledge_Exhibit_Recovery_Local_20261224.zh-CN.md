# AI Tutor 图题与图片显示验收

2026-12-24 · 本机 Portal 和 Backoffice · ERH001 与 SCI001

**五个网页场景全部通过。** ERH001 首答、历史回看各显示六张图，SCI001 首答、历史回看各显示一张图。ERH001 纯文字请求没有图片请求。此次单独记录图片问题，不改变原 49 项清单中其他功能的验收状态。

## 复现与原因

1. 读取 ERH001 的成功 LECTURE 请求，按 releaseId 定位 European Civilisation 1648 - 1945_202612070828。用日志中的五个 contentHash 对照实际分块，依次为 0、1、7、2、3。第一块包含 L5_E03 的原始 refobj 链接。快照中的 13 个图片文件均存在，SCI001 的 Modeling life_202612141824 有 12 个，全部存在。
2. 这条已保存的回答有六行独立图题，无图片链接，日志中 objectIds 为空。exhibitCandidateIds 记录问题直接匹配的候选，不能据此推断传给模型的可用图片。离线重建上下文时有七个可用图像引用，覆盖回答的六个图题。用保存的回答按 13 字符分片回放，修复前六个图题均未转成图。SCI001 用真实向量加法段落和合成图题复现同一问题。原始模型输出流未留存，无法判断当时模型是否曾返回不规范标记。
3. 此前自动配图只能解析允许列表内的引用标记。现在对独占一行、图号和完整标题精确匹配且唯一的图片，按当前课程核实文件存在后补标记，复用原渲染器的位置、去重、历史标记和权限代理。排除纯文字、禁图、指定图片追问、代码围栏及来源列表。文件缺失或存储查询失败保留文字，并分别记录。已有历史记录不重写。
4. 仅补标记后，真实浏览器请求四张图返回 200，E02、E05 返回 502。两张 PNG 均超出 Portal 单图 5 MiB 限制。后端通过课程与发布版本检查后，仅对超限文件生成 WebP 预览，长边先限制在 2560 像素，必要时缩到 1600，保留原图。两张图在此次测试中均未缩小像素尺寸。未更改 Portal、课程管理、原图或上传上限。

## 网页验收与边界

使用隔离的本地产品数据副本和有权限的学生登录，在两个课程学习页点击 AI Tutor，选择 Lecture，发送问题，依次滚动至每张图片并解码，刷新页面后再次打开对话。对照图题、文件、次序、网络状态、图片自然尺寸及实际展示尺寸。另在 ERH001 新会话加上纯文字要求，回放仍含原图题的回答，核对显示和网络均为零张图。

- 真实路径包括浏览器操作、Portal API、Backoffice 对话处理、发布版本读取、引用渲染、图片访问控制、文件存储、页面显示及历史回读。
- 测试进程限本机连接。向量召回使用固定的真实分块，模型、翻译、问答召回及限流使用本地替代。ERH001 回放原回答，SCI001 使用合成讲解。没有调用 OpenRouter，没有验证模型再次作答的命中率、在线检索或 UAT。
- 原始学生文件的测试前后摘要相同。已移除临时副本及临时服务。最后一次网页运行峰值 1,623.46 MiB，护栏为 5 GiB。
- 大型动画未纳入两门课的静态图验收。预览有 6000 万输入像素和编码时间限制，不能保证所有 20 MiB 以内的动画均能生成预览。

| 图号 | 原图字节 | 返回字节 | 类型 | 解码尺寸 | 首答 / 回看 HTTP |
|---|---:|---:|---|---|---|
| L5_E01 | 2084998 | 2084998 | image/png | 2108 × 1067 | 200 / 200 |
| L5_E02 | 7707678 | 1347858 | image/webp | 2314 × 1989 | 200 / 200 |
| L5_E03 | 123931 | 123931 | image/png | 2645 × 374 | 200 / 200 |
| L5_E04 | 121354 | 121354 | image/png | 2645 × 374 | 200 / 200 |
| L5_E11 | 4032833 | 4032833 | image/png | 1925 × 1842 | 200 / 200 |
| L5_E05 | 7058052 | 1345474 | image/webp | 1718 × 2429 | 200 / 200 |
| Exhibit 1.11 | 20164 | 20164 | image/png | 1112 × 300 | 200 / 200 |

ERH001 六张图片各计一次，文件体积合计由 21,128,846 降至 9,056,448 字节，减少 57.1%。该值不包括其他网络开销。原图上传上限为 20 MiB，学生端单图响应上限仍为 5 MiB。

## 代码与验证

- `server/src/ai/ai-chat.service.ts:2431`、`server/src/ai/tutor/lecture-image-recovery.ts:12` 处理流式恢复，`server/src/ai/ai-chat-logger.ts:131` 记录允许、恢复、缺失及失败的对象 ID。最终输出以 objectIds 为准。
- `server/src/contracts/tutor-image.ts:4`、`server/src/files/files.service.ts:252` 用存储元数据验证当前课程内的文件，`server/src/ai/learner-image.controller.ts:27` 处理学生端预览。
- 在 Backoffice-dev/server 中按顺序运行改动文件 ESLint、`tsc --noEmit -p tsconfig.build.json --incremental false`、`jest --runInBand --runTestsByPath`。六个套件分别是 learner-image.controller、lecture-image-recovery、lecture-references、ai-chat.service、ai-chat-logger、files.service，共 198 项通过。包含拆包、重复、冲突、缺图、存储失败、中断和权限。
- 本机证据在工作区 `work/knowledge-accept-4-6-1224/exhibit-check/`，包含 `exhibit-web.json` 和各图截图。测试入口为上级目录下的 `run-exhibit-web.cjs`、`exhibit-web.cjs`、`exhibit-next.cjs`，仅供本机隔离验收。
