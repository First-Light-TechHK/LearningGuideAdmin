# Socratic 多轮验收

从 `Backoffice-dev/server` 运行。入口使用 `AiChatService.streamDialogueTest`，通过会话历史传递已签名的 `socraticTrace`。不启动 Web 服务，不提交后台批量任务，不更新课程或发布指针。Excel 批量测试仍按预设文本回放。

## 离线验证

在 Windows PowerShell 中运行以下命令。使用本地样例，不读取 `.env`，不访问数据库和外部模型。重复运行时需给报告指定新文件名。

```powershell
$guard = Join-Path $HOME '.codex\memory-guard\guard.py'
& 'C:\Program Files\Python39\python.exe' '-I' '-B' $guard 'run' 'node.exe' '--max-old-space-size=768' '-r' 'ts-node/register/transpile-only' 'eval/socratic/run.ts' '--offline' '--out' '../../outputs/socratic-offline.md'
```

[本地样例](./offline.ts) 提供模拟的模型响应。测试执行真实的对话路由、状态签名和恢复、教师题选择、纠错追问证据校验、提示与解释流程。离线报告只计算规则通过率，不能说明模型在新问题上的判断准确性或教学效果。`--offline` 与 `--live` 不能同时使用。

## 真实课程预检（可选）

- `--cards` 填写 Modeling life 的 Release ID。当前用例需要没有教师题的 Shared gain counted twice、Equilibrium confused with equal numbers 和 Purpose of the payoff matrix。
- `--qa` 填写包含“改扩展名就能转换文件格式”及教师原题的 Epicureanism Release ID。
- `--out` 指向新建的 Markdown 报告，父目录须已存在。
- 可用 `--case 2 --case 5` 只重测指定场景，编号从 1 开始，见 [scenarios.ts](./scenarios.ts)。更换课程时同步调整这里的卡名、学生发言和预期步骤。

下例为 PowerShell。先将两个占位符替换为目标 Release ID，按本机设置护栏位置。首次执行仅做预检。

```powershell
$guard = Join-Path $HOME '.codex\memory-guard\guard.py'
& 'C:\Program Files\Python39\python.exe' '-I' '-B' $guard 'run' 'node.exe' '--max-old-space-size=1000' '--env-file=.env' '-r' 'ts-node/register/transpile-only' 'eval/socratic/run.ts' '--cards' '<cards-release-id>' '--qa' '<qa-release-id>' '--out' '../../outputs/socratic-live.md'
```

实际调用在命令末尾加上 `'--live'`。这会向课程配置使用的 OpenRouter 发送教学提示词、课程片段和模拟对话，可能发生 API 费用。串行执行，每次最多 60 个对话模型请求，检索时可能另有嵌入请求。默认使用课程导师模型，学生模拟和复核使用 `openai/gpt-4o-mini`。可用 `--model`、`--reviewer` 指定可用列表内的不同模型。

## 解读报告

- `@correct` 和 `@wrong` 让模拟学生根据可见的对话回答当前追问。它不会收到隐藏的判分依据或服务端状态。
- 自动检查命中的卡片、答案与追问顺序、教师题原文、追问身份、提示次数、回到原题及结束状态。复核模型结合参考资料和对话检查语义。模型复核有可能误判，报告保留逐轮原文。
- `course` 表示使用核验过的发布内容，`contrast` 表示退回对照卡片纠正原判断。`independent` 表示独立答对，`explained` 表示已自动讲解。
- 通过率按全部受测场景计算。退出码 0 表示预检成功或所有实测场景通过，1 表示出现失败或未判定，2 表示配置、环境或报告写入出错。预检不生成成绩。

离线单测不需要数据库或外网。使用同一内存护栏运行 `node.exe --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --runTestsByPath eval/socratic/acceptance.spec.ts eval/socratic/run.spec.ts`。
