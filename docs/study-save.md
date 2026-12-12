# 学习与探索的保存边界

`CourseContentSection.saveStudy` 将本次编辑的课程、课时、内容语言、基线、字段快照和随机 UUID 固定下来。没有修改时保存按钮禁用。命令只发送改动过的字段，清空字段与省略字段有不同含义。标题、简介、推荐阅读在语言之间共享。正文、视频学习点和展品触发点只属于当前内容语言。

## HTTP 契约

`PUT /api/backoffice/courses/:id/lessons/:lessonId/study` 使用原有 `course.edit` 和维护期限制。请求携带强条件头 `If-Match: "r7"`，不存在返回 428，通配符、弱条件、多个值和非法修订返回 400。课程级修订用于整条命令。

```json
{
  "requestId": "550e8400-e29b-41d4-a716-446655440000",
  "language": "en-GB",
  "patch": { "titleEn": "Edited title", "descEn": "" }
}
```

patch 还支持 titleZh、descZh、textHtml、points、triggers 和 readings。后三种沿用各自旧 PUT 的行格式和整表替换语义。提交 readings 时须在请求体顶层附上从课时读出的 expectedVersion。旧数据没有多段视频表时，按原视频资产映射。保存只校验已经绑定的课时视频段和展品引用，上传、媒体探测和对象存储都在原有独立入口。历史资产的空校验和不影响已有引用。

| 结果 | 客户端行为 |
| --- | --- |
| 200，data 含 requestId、revision、accepted，阅读变动另含 readingVersion | 只确认当前请求的字段。服务端生成的行 ID 通过客户端行标识对齐，继续输入时保留新值。 |
| 412 COURSE_STALE，details.revision 指向当前修订 | 读回并做三路合并。未重叠编辑自动保留，重叠字段由用户逐项选择当前草稿或服务器值，再用新 ID 保存。 |
| 409 REQUEST_ID_REUSED | 此身份已用该 ID 提交不同的规范化请求。下一次保存使用新 ID。 |
| 校验失败 | 不确认任何字段，按 details.studyField 与 details.row 显示行错误。 |
| 丢回包或服务端 5xx | 在当前编辑器中重复提交同一基线、同一内容时复用 ID。切换后继续编辑、变更基线或明确裁决会开始新命令。 |

## 持久层与并发

在一个 Prisma 事务内锁住未归档课程，验证课时归属，查询员工与课时下的请求记录，再严格比较课程修订。并发重复会等待首个事务，成功后重放，回滚后可以重新执行。成功写入信息、正文编号、学习点、触发点和阅读后，只更新一次草稿状态与课程修订，并在同一事务插入结果。结果表只保存指纹、修订和生成的编号、ID、阅读版本。重放使用经过指纹校验的输入还原已确认字段，不保存正文或完整课程。删除课时会级联清理记录。没有时间淘汰策略，长期存储随成功命令数增长。

原课时信息、正文、视频点、触发点和阅读 PUT 仍可调用。带有效条件头时同人也严格核对，冲突沿用 409。无条件旧写仍可覆盖数据并推进版本。四类路由的版本更新和业务写入已放入各自的同一事务，但旧页面的多次 PUT 之间仍可能发生部分成功。其他课程写操作继续沿用原拦截器。发布仍通过原课程行锁和版本检查排除在校验后发生的修改。

草稿仅存当前浏览器会话，冲突字段跟随草稿保留。重载确认版本后，早先未返回的请求不能阻止新版本保存。编辑器重挂后会保留已暂存的输入及冲突，但网络重试 ID 只保留在组件生命周期内。重开后以服务器读回结果为准。

## 回归覆盖

| 旧行为保护 | 新版验收与入口 |
| --- | --- |
| 保存中输入、切课时、切语言、服务器正文盖章 | course-client-regressions 使用真实编辑器发出单个 study 请求。保留原输入与印章断言，并验证读回 r8 后保存 r9、旧响应晚到、同版防连点。 |
| 阅读与视频行 ID、换行和删除 | 继续验证保存中编辑和替换阅读行。course-study-save 额外验证插入、删除、重排、远端修改本地已删行，以及三次修订后的过期裁决。 |
| 部分失败仍保留输入、定位行错误 | course-editor-save-feedback 验证整个操作失败后标题与错误行都保留，服务器标题未改，不出现部分成功提示。 |
| 草稿切换、恢复、清理和完整性反馈 | course-editor-draft-preservation、course-editor-draft-storage、course-completeness-ui 改为只模拟一个真实命令，继续核对读取后的字段、语言、状态和行数据。 |
| 请求条件、权限和回包顺序 | study-command.spec、route-access.spec、course-detail-cache、course-client-regressions 验证非法条件、路由访问级别、迟到响应、丢包重试和 412 后重新挂载。 |
| 数据库与发布 | server/test/study-save.pg.test.cjs 使用两个独立连接池检查竞争、末步回滚、重放、引用作用域、旧 PUT 和发布前校验后的抢先提交。发布测试复用原有可发布快照，只在首次真实完整性校验之后插入第二个连接的保存。 |

在空白隔离 PostgreSQL 16 运行原样 Prisma 迁移，生成 Prisma Client 并构建 server。将 STUDY_TEST_DATABASE_URL 指向该临时库，在 server 目录执行 `node --test test/study-save.pg.test.cjs`。生产构建双页验证见 [联调说明](../scripts/production-integration/README.md)。客户端组件与纯函数由 client 的 `npm test` 运行。
