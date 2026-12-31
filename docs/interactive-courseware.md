# 交互式课件

Portal 会在加载课件列表、检查可用性和读取文件时核对课程、课时和学习资格。隐藏课程沿用已有的学习权限规则，学生须具备有效权益，并有该课的单课授权或符合条件的学习记录。Portal 通过已认证的服务请求传递课程 ID。即使在本机，隐藏课程也需要两端配置匹配的服务令牌。下线课程、已撤回或已删除的课件版本不可用。

Lecture 保留原有的课件展示方式。普通 Socratic 和 Assessment 只有在当前问题已解决（`resolved=true`）后才能推荐可操作课件。针对现有课件的参数建议由学生确认后应用。Study Group 不启用这项功能。

从知识库打开「交互式课件」，输入课件 ID 和版本号后上传。单 HTML 自带资源时可直接上传。ZIP 使用根目录的 `manifest.json`，入口和资源路径采用包内相对路径。列表中的草稿可以预览、修改 manifest 和发布。已发布文件与 manifest 随版本固定。归档后停止新增引用，原课程与历史卡片可以继续访问各自固定的版本。

- 撤回发布需先处理线上课时的引用。撤回后暂停新引用、Tutor 推荐和历史卡片的打开。重新发布继续使用原版本。
- 归档后到「已归档」筛选查看。取消归档会恢复原发布状态。旧数据中已归档的版本会迁移成已发布并保留归档标记。
- 删除需要清除课程草稿和当前发布版本中的全部引用，包含已下线和隐藏课程。可以从引用清单进入具体课时，替换版本或移除引用。已发布的课程需再发布一次。删除保留历史记录，旧卡片显示「该课件版本已删除」。恢复旧课程快照后，需要先替换或移除失效的引用，才能发布或上线。

在课程内容中选择课时，添加一个已发布版本。设置初始参数、观察引导、展示位置和 Tutor 推荐范围后保存草稿，再走现有课程发布和上线流程。Portal 的课程 slug 需与商品课程 slug 一致。课时按公开 ID、稳定课时代码或显式填写的 Portal 课时 ID 对应。ST-Slider 试点使用 Portal 的 `modeling-life` 和 `modeling-life-lesson-1`。

普通 HTML 使用协议 `0`。协议 `1` 的清单声明 `entry`、`title`、`teachingNotes`、`inputs`、`outputs` 和 `actions`。输入和输出定义带名称、含义、类型和可选单位、范围。单 HTML 通过 `<script id="courseware-manifest" type="application/json">` 提供清单。ST-Slider 示例包含完整清单和下述通信方式。

播放器向沙箱 iframe 发送 `courseware:init` 初始化消息，并转交一个 MessagePort。初始化携带课件默认值、课时参数和学生保存的状态。课件经此端口发布 `{ type: "state", state: { inputs, outputs, actions } }`。最近操作最多五条，包含来源、字段及修改前后值。支持应用 Tutor 建议时，课件接受端口上的 `{ type: "apply", inputs }`，应用后上报新的状态和操作。Backoffice 预览可检查收到了哪些状态。

课程投影使用 `20261123000000_interactive_courseware` 迁移。发布快照与同环境课程版本恢复保存课件引用。跨环境布置时，先在目标环境上传并发布相应课件版本，再设置课时引用。

在 Backoffice server 应用 `20261123120000_courseware_lifecycle` 迁移后使用生命周期操作。本地更新可运行 `npx prisma migrate deploy` 和 `npx prisma generate`。
