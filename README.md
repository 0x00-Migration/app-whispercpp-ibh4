# 语音转写（whispercpp）

Star Hunter 比赛项目，参赛账号 `ibh4`，应用 ID `whispercpp`，显示名称「语音转写」。

这是一个完全在本机运行的语音转写应用：选择一段中文或英文录音，应用用随安装包携带的 ffmpeg 把音频转换为 16kHz 单声道 PCM，再用随包携带的 whisper.cpp 多语言模型识别，显示带时间戳的分段文字，并导出 UTF-8 SRT 字幕。应用首次运行不再下载模型，断网也能工作。

本轮在原有整段转写基础上增加了长录音真实进度/取消、单句局部重转（含修订历史与撤销）、术语表整词边界、可粘贴 SRT 的字幕质检，以及能跳到正确录音时间的本地历史检索。

## 1. 上游项目、版本与许可证

| 组成 | 版本 / 来源 | 许可证 |
| --- | --- | --- |
| whisper.cpp | v1.9.6，提交 `96ec4d9823e9d0211944172da35f9f29134af990`，https://github.com/ggml-org/whisper.cpp | MIT |
| 识别模型 | `ggml-base.bin`（多语言 base），来自 https://huggingface.co/ggerganov/whisper.cpp ，镜像 https://hf-mirror.com/ggerganov/whisper.cpp | Whisper 权重 MIT |
| ffmpeg | 4.1 静态构建（`N-47683-g0e8eb07980-static`），johnvansickle.com 构建，经 npm 包 `@ffmpeg-installer/linux-x64@4.1.0` 获取 | GPL v3 |
| 中文字体 | Noto Sans CJK SC Regular，从 Ubuntu `fonts-noto-cjk` 的 TTC 提取并转为 WOFF2 | SIL OFL 1.1 |
| Dopame 模板 / acdev | `@acde/api` 1.2.3，acdev 1.2.3（比赛要求的稳定版），Bun 1.4.5 | 见模板仓库 |

许可证原文随安装包放在 `public/whisper/licenses/`：

- `whisper.cpp-LICENSE.txt`（MIT）
- `ffmpeg-GPLv3.txt`（GPL v3 全文）
- `NotoSansCJK-copyright.txt`（SIL OFL 1.1）
- `ASSETS.md`（模型、ffmpeg、whisper-cli、字体的来源、版本、大小、SHA-256 与构建参数）

应用自身代码为本项目新写，未修改 whisper.cpp 上游源码。

## 2. 相对原项目改了什么，为什么

whisper.cpp 上游提供命令行的 `whisper-cli`，只能整段处理音频。本项目把它做成 Dopame 窗口应用，新增：

- Bun 后端把「上传、转码、识别、进度、取消、错误」组织成任务队列；同一时间只运行一个模型进程，避免多个进程耗尽内存。
- 中文界面：首页突出「选择音频、识别语言、开始转写」，结果页提供播放、带时间戳的分段、复制、导出 SRT。
- 真实进度与事件：识别阶段百分比直接解析 `whisper-cli --print-progress` 输出；后端为每个任务记录带 ISO 时间戳的事件（排队、阶段、进度、进程启动/退出、取消、清理、完成/失败），可通过 `/api/jobs/:id/events` 读取。
- 取消加固：正在运行的 CPU 子进程会收到 SIGTERM/SIGKILL；临时 WAV/JSON 被清理；迟到的子进程回调不会把已取消任务改成完成；取消后队列立即释放。
- 单句局部重转：用随包 ffmpeg 按句起止时间截出局部音频，再用随包 whisper.cpp 重新识别；并排展示原句与候选，只有点击「采纳」才替换文字并写入修订历史；支持撤销、候选相同、取消、失败和手工修改冲突保护。
- 真实 SRT：由当前字幕（含手工修改和采纳的候选）生成，不是固定样例。
- 任务隔离：每个任务独立目录和 UUID；文件名安全处理；损坏音频、子进程失败、取消都有可读提示。
- 术语表整词匹配：`XR-100` 不会误替换更长的 `XR-1000`。
- 字幕质检：检查重叠、超长、阅读速度，也可粘贴外部 SRT 检查。
- 历史检索：按文件名或字幕内容搜索，搜索词所在句的时间会随结果返回，打开后跳到对应音频时间。
- 随包中文字体：页面不依赖 Dopame 运行环境是否安装中文字体。

## 3. 程序结构与通信方式

```
index.html              中文界面
src/app.js              前端逻辑（上传、进度、分段、试听、局部重转、复制、导出、编辑、质检、历史）
src/text.js             纯函数：术语表边界、SRT 解析、字幕质检（有单元测试）
public/styles.css       样式
public/fonts/           随包中文字体（Noto Sans SC WOFF2）
public/whisper/bin/     whisper-cli（构建产物）、ffmpeg（固定版本）
public/whisper/models/  ggml-base.bin（不进入 Git，由脚本准备）
server.ts               Bun 后端入口，同源 /api/
server/jobs.ts          任务队列、事件、取消清理、局部重转、修订历史、SRT、历史持久化
server/srt.ts           SRT 时间格式与文件头
scripts/                环境、资源、样例与验证脚本
samples/                可再分发的合成测试音频（Windows SAPI 生成）
```

- 前端通过同源 `fetch('/api/…')` 访问后端。Dopame 的后端没有 TCP 端口，`acde-listen.js` 把 `listen(3000)` 变成 Unix socket。
- 后端用 `child_process.spawn(命令, 参数数组)` 启动随包程序，不经过 shell。
- 资源查找：`web/whisper`（打包后）→ `public/whisper`（源码直接运行）。首次使用时把 `whisper-cli`、`ffmpeg` 复制到应用数据目录并 `chmod 755`。模型直接从安装包读取，不复制、不下载。
- 应用数据在 `$XDG_DATA_HOME/acde/apps/whispercpp/`，任务和上传文件按 UUID 分目录保存。
- 实验观察到的长录音进度：whisper.cpp 在 264.98 秒音频上依次输出 9%、19%、30%……100%，约每 1.8 秒一格；页面轮询周期 700ms，因此能看到多个真实中间百分比，不使用计时器模拟。

### HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 引擎文件是否齐全 |
| POST | `/api/actions/import_audio` | 表单字段 `file`，返回 `audioId`、文件名、大小 |
| POST | `/api/actions/import_audio_path` | JSON `{path}`，按本机绝对路径导入，返回 `audioId` |
| POST | `/api/actions/start_transcription` | JSON `{audioId, language}`，返回任务 |
| GET | `/api/actions/get_transcript?jobId=` | 返回状态、进度、分段、时间戳、事件与修改历史 |
| GET | `/api/actions/export_srt?jobId=` | 返回 UTF-8 SRT 附件 |
| POST | `/api/actions/export_srt_path` | JSON `{jobId, path}`，把 SRT 写到指定路径；不传 `path` 时写到 `~/Downloads/<音频名>.srt` |
| POST | `/api/actions/cancel` | JSON `{jobId}` |
| GET | `/api/jobs/:id` | 轮询任务状态（含事件） |
| GET | `/api/jobs/:id/events` | 该任务带时间戳的后端事件 |
| GET | `/api/jobs/:id/audio` | 原始音频播放，支持 Range |
| PATCH | `/api/jobs/:id/segments` | JSON `{texts: {段号: 新文字}}`，保留旧版本 |
| POST | `/api/jobs/:id/segments/:segmentId/retranscribe` | JSON `{startMs?, endMs?}`，创建单句重转任务 |
| GET | `/api/retasks/:id` | 单句重转状态、候选、实际输入时长、当前原句 |
| POST | `/api/retasks/:id/cancel` | 取消单句重转并清理局部音频 |
| POST | `/api/retasks/:id/adopt` | JSON `{expectedText}`，采纳候选并写入修订历史 |
| POST | `/api/jobs/:id/segments/:segmentId/undo` | 撤销该段最近一次修改 |
| GET | `/api/history?q=` | 历史转写，返回匹配段落的 `matchMs` |

## 4. 随包资源的固定版本与校验

`scripts/fetch-assets.sh` 是可复现的资源准备步骤：

- 按标签 `v1.9.6` 拉取 whisper.cpp，用固定参数构建：
  `-DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DGGML_CUDA=OFF -DGGML_VULKAN=OFF -DBUILD_SHARED_LIBS=OFF -DCMAKE_EXE_LINKER_FLAGS="-static-libstdc++ -static-libgcc"`。
  产物只依赖 `libc`、`libm` 和动态加载器，最高 GLIBC 符号为 2.34，不依赖 CUDA 或 NVIDIA 驱动。
- 下载 ffmpeg 静态包并校验二进制 SHA-256：
  `6d0c625dbd3f604ed2618981ba6fee7e29678855ab741d654cfc9effb0226624`，68,174,760 字节。
- 下载 `ggml-base.bin` 并校验 SHA-256：
  `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe`，147,951,465 字节。
- 两个大文件都超过 Git 单文件限制，因此不提交到 Git；从全新克隆执行本脚本即可准备。
- 中文字体 `public/fonts/NotoSansSC-Regular.woff2`（11,423,020 字节，SIL OFL 1.1）直接提交在仓库中。

## 5. 从全新克隆构建（Linux x86_64）

目标程序是 Linux ELF，必须在 Linux 环境构建和运行；Windows 不能把 ELF 当作本机可执行文件启动。本项目在 WSL2 Ubuntu 中完成构建和测试。

```bash
# Ubuntu 22.04/24.04，x86_64
bash scripts/wsl-bootstrap.sh     # 安装 cmake/ffmpeg/patchelf/zstd、Bun 1.4.5、acdev 1.2.3
bash scripts/fetch-assets.sh      # 构建 whisper-cli，下载并校验 ffmpeg 与模型
bun install --frozen-lockfile
bun test                           # 19 项单元测试（server + src/text）
acdev check --platform linux
acdev build                        # 输出 .acde/
```

从全新克隆验证（包含资源下载、单元测试、check 和 build）：

```bash
bash scripts/fresh-clone-build.sh  # 默认克隆 origin 到 /tmp/whispercpp-clean
```

资源、后端、运行时验证：

```bash
bash scripts/test-engine.sh              # ffmpeg -> whisper-cli 引擎链路
bash scripts/test-packaged-backend.sh    # 打包后端的英文/中文/SRT/错误/取消/历史
bash scripts/test-long-cancel.sh         # 长音频进度/取消/清理/中文/SRT/局部重转耗时
bash scripts/test-segment-retask.sh      # 局部重转边界/冲突/撤销/重启持久化
acdev test e2e/transcribe.e2e.ts         # Dopame 运行时 7 项 E2E
```

`acdev dev` / `acdev test` 需要 `acdev runtime`，它要求 glibc 2.39 和可用的 Vulkan 驱动；在 Ubuntu 24.04 上可加装：

```bash
bash scripts/wsl-runtime-deps.sh
```

## 6. 测试音频

所有样例都是为本项目编写的文本，用 Windows SAPI（Zira 英文 / Huihui 中文）合成，可随项目再分发。生成脚本 `scripts/make-samples.ps1`，文本在 `samples/*.txt`。

| 文件 | 时长 | 内容 | 用途 |
| --- | --- | --- | --- |
| `en.m4a` | 7.36 秒 | The quick brown fox… / Speech recognition… | 快速英文验收 |
| `zh.m4a` | 9.29 秒 | 今天天气很好。我们正在测试本地的语音转写功能… | 中文验收 |
| `en3.m4a` | 14.34 秒，4 段 | The harbor lights… / Our new radio… / The engineer… / By sunset… | 首句、中间句、末句与局部重转 |
| `long-en.m4a` | 264.98 秒（4.42 分钟），57 段 | 自写港口故事，连续语音 | 长录音进度与取消 |
| `harbor-a.m4a` | 4.36 秒 | The bell rang at noon. The harbor was full of light. | 历史搜索，harbor 在第二句 |
| `harbor-b.m4a` | 4.71 秒 | The boat left at dawn. A quiet harbor waited for the morning. | 历史搜索，harbor 在第二句 |

`long-en.txt` 是自写文本，不含第三方版权内容。测试机为 WSL2 Ubuntu、16 核 CPU、CPU 推理。

## 7. 四项核心验收与实测

| # | 操作 | 预期 | 实测 |
| --- | --- | --- | --- |
| 1 | 选择长录音，识别语言，开始 | 多个真实中间进度；可取消 | 页面依次看到「音频转换中」、识别 0%、9%、19%；后端事件记录 `progress 9%`、`progress 19%`。完整长录音（264.08 秒）共 57 段，包内后端耗时 16.608 秒 |
| 2 | 查看分段、点时间戳、复制 | 起止时间与文字；复制成功 | 英文 2 段、中文 1 段、en3 4 段；E2E 直接读取系统剪贴板核对全文 |
| 3 | 导出 SRT，用独立解析器打开 | UTF-8、序号/时间/正文 | Python 严格解析通过；`ffprobe` 识别为 `subrip` 字幕流；中文 SRT 为 UTF-8 |
| 4 | 同一安装包分别中文/英文 | 中文不是英文翻译 | 中文输出「今天天气很好。我们正在测试本地的语音转写功能,希望它能准确识别中文。」；英文与原句一致 |

### 长录音取消实测

- 在识别 19% 时点击取消；任务状态为 `canceled`，没有 `completed` 事件。
- 后端事件包含 `cancel_requested`、`process_exit`、`cleanup`；取消后 `whisper-cli` 与 `ffmpeg` 均无残留进程。
- 任务目录中的 `audio-16k.wav` 和 `transcript.json` 已删除，上传原音频和 `job.json` 保留用于回看。
- 取消后立即提交中文音频，任务正常开始、完成并导出 SRT，证明队列已释放。
- 本轮没有用计时器模拟百分比；以上数值来自 whisper.cpp 的 `--print-progress`。

## 8. 单句局部重转与修订历史

每条字幕右侧新增「试听」和「重转」：

1. 「试听」只播放该句起止范围，到句尾自动暂停。
2. 「重转」默认填入该句起止秒数，可微调；后端用随包 ffmpeg 截出局部 WAV（16kHz 单声道），再交给随包 whisper.cpp。
3. 后端记录实际推理输入时长（读取截出 WAV 的真实数据长度），界面并排显示原句与候选，以及「实际输入 X 秒 / 整段 Y 秒」。
4. 只有点击「采纳」才替换文字，时间轴完全不变，并写入现有修订历史；「撤销最近修改」可回退。
5. 候选与原句相同时返回「候选与原句相同，无需修改」，不产生修订。
6. 重转期间手工修改原句：首次采纳会被 409 拒绝，界面保留手工稿并重新并排显示；第二次明确点击采纳才覆盖，手工稿仍留在修订历史。
7. 取消重转：CPU 子进程退出，局部 WAV/JSON 清理，界面显示「已取消」。
8. 首句、末句和 150 毫秒极短范围都实测完成；极短范围会自动扩展到 400 毫秒并标注。

实测数据（同一台机器，CPU 推理）：

| 场景 | 整段音频 | 整段耗时 | 局部输入 | 局部耗时 |
| --- | --- | --- | --- | --- |
| en3 中间句 | 13.52 秒 | 1.67 秒 | 3.68 秒 | 1.26 秒（界面 1.29 秒） |
| 长录音中间句 | 264.08 秒 | 16.61 秒 | 2.96 秒 | 1.41 秒 |

首句输入 3.12 秒、末句输入 2.64 秒、极短范围扩展后 400 毫秒；首句和末句的起止时间、文字在采纳后保持不变。采纳后复制、SRT、历史搜索读到同一版本；撤销并重开后结果保持。

## 9. 创新对照表（评审可复现）

| 上游能力 | 本应用新增行为 | 样例 | 操作 | 预期结果 |
| --- | --- | --- | --- | --- |
| `whisper-cli` 只能整段转写 | 局部重转 + 修订历史/撤销（合并申报，避免重复） | `en3.m4a` | 转写后点第 2 段「重转」→「开始重新识别」→「采纳」；再「撤销最近修改」 | 实际输入约 3.7 秒，远短于整段 13.5 秒；只改第 2 段，首尾时间戳不变；采纳/撤销进入修订历史 |
| 无术语表 | 整词边界批量替换 | 把字幕改为两句 `XR-100`、一句 `XR-1000` | 术语表填 `XR-100=XR-200` →「预览替换」→「应用替换」 | 预览显示 2 处；应用后 `XR-1000` 保持原样，不误替换 |
| 无字幕质检 | 重叠/超长/阅读速度 + 粘贴 SRT | 内置「载入重叠示例」 | 字幕质检 →「载入重叠示例」→「检查这段 SRT」 | 报告「第 1 条与第 2 条时间重叠 600 毫秒」 |
| 无历史检索 | 同一词检索并跳到正确录音时间 | `harbor-a.m4a`、`harbor-b.m4a`（harbor 都在第二句） | 分别转写两份，搜索 `harbor`，依次打开两条结果 | 两条结果分别打开正确录音，播放头跳到第二句（>1 秒），不是从头开始 |

## 10. 评审短流程

1. 打开应用，选择 `samples/en3.m4a`，语言选 English，点「开始转写」。也可以把绝对路径填到「音频文件路径」后点「按路径导入」，总管 AI 用这条路径操作，不依赖原生文件选择框。
2. 等待 4 段结果出现；点第 2 段「试听」，确认只播放该句。
3. 点第 2 段「重转」，保持默认范围（3.1–6.8 秒），点「开始重新识别」。
4. 查看并排原文/候选和「实际输入 3.7 秒 / 整段 13.5 秒」，点「采纳候选」。
5. 展开该段修改历史，点「撤销最近修改」；关闭并重开应用，历史中仍是撤销后的文字。
6. 点「导出 SRT」，提示会给出完整路径（默认 `~/Downloads/<音频名>.srt`）；用播放器或 `ffprobe` 打开该文件；再点「复制全文」核对剪贴板。

术语表与质检的反例按第 9 节表格操作。

## 11. 总管可操作与可调用

### 可操作

- 语义名称唯一：`选择音频文件`、`音频文件路径`、`按路径导入`、`中文 普通话录音`、`English 英语录音`、`开始转写`、`取消转写`、`复制全文`、`导出 SRT`、`播放音频`、`播放进度`；每段的 `试听第 N 段`、`重新识别第 N 段`、`复制第 N 段文字`、`编辑第 N 段文字`、`撤销第 N 段最近修改` 也唯一。
- 进度条 `role="progressbar"`：有百分比时写 `aria-valuenow`，无精确百分比时写 `aria-valuetext`（阶段名）；状态胶囊 `role="status"` 实时播报；错误和取消用 `role="alert"`。
- 转写完成后焦点落在「转写结果」标题；采纳/撤销后焦点回到该段「重新识别」按钮。
- Dopame OS 窗口不处理浏览器下载，原生保存框也不在语义树里：因此「导出 SRT」由本地后端直接落盘到 `~/Downloads/<音频名>.srt`，toast 显示完整路径；「按路径导入」同理，用文本框代替原生文件选择框。
- 系统文件选择取消：页面保持未选择状态；按路径导入失败只提示错误，不影响已有状态。
- 每个 E2E 用例都从全新的临时 HOME 和数据目录开始，并重新选择新音频，不复用上一次任务状态。
- E2E 覆盖纯键盘流程：Tab/焦点到「选择音频文件」→ Enter 打开选择器 → 空格选 English → Enter 开始 → Enter 复制。

### 可调用（actions，已启用并实测）

按 Star Hunter 选手指南的 actions 规范，7 个 MCP 形状的函数已写入
`acde.config.jsonc` 的 `actions`，处理器在 `src/actions.js` 里通过
`acde:actions` 的 `handle(name, handler)` 注册：

| 函数 | 用途 |
| --- | --- |
| `import_audio` | 按绝对路径导入音频，返回 `audioId` |
| `start_transcription` | 对已导入音频开始转写（`language`: `en`/`zh`） |
| `transcribe_audio` | 一步完成导入 + 开始 + 等待完成，经 `call.progress` 报告进度 |
| `get_transcript` | 读取状态、进度、带时间戳的分段与事件 |
| `export_srt` | 把 SRT 写到指定绝对路径，返回路径与字节数 |
| `cancel_transcription` | 取消任务并清理临时文件 |
| `search_history` | 按文件名或字幕内容检索历史，返回 `matchMs` |

后端的按路径导入/导出接口已加入并通过实测：

```
== import_audio_path ==
audioId=6cf2d8f9-2253-448f-866d-b0379d5ad50f
== start_transcription ==
jobId=3713e627-89bc-42e2-ab12-ce78712bb95c
== wait for completion ==
segments=4
== export_srt (path) ==
SRT ok, cues=4
ACTIONS_API_PASS
```

（`scripts/test-actions-api.sh`，同一安装包、空数据目录。）

acdev 1.2.3 的配置 schema 已支持 `actions`，声明已直接合并进 `acde.config.jsonc`。
本机实测（`acdev dev --headless` + `acdev action`）：

```bash
# 一步完成导入 + 转写 + 等待，progress 走 stderr
acdev action whispercpp transcribe_audio - <<'JSON'
{"path":"/mnt/i/TRAE projects/wispercpp/samples/en3.m4a","language":"en"}
JSON
# => progress 99%
# => process_exit whisper-cli code=0
# => {"ok":true,"output":{"audioId":"...","job":{"status":"completed",
#      "segments":[4 段],"events":[...]}},"approved":false}

# 导出 SRT 到指定路径
acdev action whispercpp export_srt - <<'JSON'
{"jobId":"67fc2123-...","path":"/tmp/action-en3.srt"}
JSON
# => {"ok":true,"output":{"path":"/tmp/action-en3.srt","bytes":339},"approved":false}

# 历史检索
acdev action whispercpp search_history - <<'JSON'
{"query":"the"}
JSON
# => {"ok":true,"output":{"items":[{"matchMs":0,"matchText":"The quick brown fox ..."}]}}
```

本机 session 没有系统总管，返回 `approved:false` 表示这次调用没有经过审批；
`ok:true` 和输出说明动作已执行。验收环境由总管审批。

## 12. 测试与实测数据

- 单元测试：`bun test`，22 项通过（HTTP API、SRT、术语/质检纯函数与新增路径导入/导出）。
- Dopame 运行时 E2E：`acdev test e2e/transcribe.e2e.ts`，连续两轮 7/7 通过（106.1 秒、105.1 秒）：
  1. 英文：取消文件选择、转写、唯一名称、焦点、复制、导出 SRT 到默认下载目录。
  2. 中文：简体中文而非翻译。
  3. 纯键盘英文流程。
  4. 损坏音频：可读错误。
  5. 长录音：真实进度 0/9/19%，取消、事件、清理、中文与 SRT。
  6. 局部重转：默认范围、失败提示、候选、采纳、复制、SRT、历史、候选相同、撤销、重开、取消、手工修改冲突。
  7. 术语表反例、重叠 SRT、两份录音的历史检索与播放跳转。
- 打包后端脚本：`test-packaged-backend.sh`、`test-long-cancel.sh`、`test-segment-retask.sh` 全部通过。
- 总管 actions 后端：`test-actions-api.sh` 通过（按路径导入、转写、分段、SRT 写入路径、历史检索）。
- Dopame OS 7.3.5 实机（acdev VM，2026-12-02）：安装新包后启动应用，语义树读到 `音频文件路径`、`按路径导入`、`English 英语录音`、`开始转写`、`导出 SRT`、`复制带时间戳` 等唯一名称；用路径 `/home/tester/en3.m4a` 导入并转写，2.0 秒完成 4 段；`复制带时间戳` 后从剪贴板读回 4 行时间戳文本；`导出 SRT` 落盘 `/home/tester/Downloads/en3.srt`（339 字节、4 条字幕），toast 显示完整路径；控制台无未捕获错误。
- 总管 actions：`acdev 1.2.3` 下 `acdev action whispercpp transcribe_audio` 一步完成导入+英文转写（4 段，1302 ms 识别），`export_srt` 写出 339 字节 SRT，`search_history` 返回命中片段；manifest 含 `acde.apps[0].actions`。
- 断网验证：`unshare -n bash scripts/test-segment-retask.sh` 通过，局部重转在无网络命名空间内完成。
- 包大小：231,834,914 字节（约 221 MiB；`du` 块占用 222M）。
- 运行依赖：x86_64 Linux，CPU 支持 AVX2；不需要 NVIDIA 驱动或 CUDA。
- 全新克隆构建：通过，资源 SHA-256 一致。
- GitHub Actions：提交 `769b7c1` 的 “Check and build” 全部步骤成功（安装 acdev 1.2.3、准备资源、22 项单测、`acdev check --platform linux`、`acdev build`、上传产物）；产物 `package-769b7c1...` 压缩后约 169.8 MB。
- CI 链接：https://github.com/0x00-Migration/app-whispercpp-ibh4/actions/runs/47154381185
- 最终提交号：以仓库 `main` 分支 HEAD 为准；README 结果回填会再触发一次仅文档变更的 CI。

CI 通过只代表模板检查和构建成功，不代表官方环境验收通过。

### 12.5 「优秀」自检（按最新验收标准）

| 标准 | 本项目的做法与证据 |
| --- | --- |
| 一次装好 | 在 Dopame OS 应用列表安装 `.acde` 后打开即可：ffmpeg、whisper-cli、base 模型和中文字体都在包内，不需要终端、环境变量或手工补依赖；首次转写不再下载模型，断网可用。 |
| 数据不丢 | 任务、历史记录、字幕文本和修改历史都在应用数据目录；关闭窗口再打开，历史列表与带时间戳的分段仍在（第 7 节历史检索、E2E 重开用例）。 |
| 跑得稳 | 核心四项连续跑两遍：英文/中文转写、进度、时间戳+复制、导出 SRT；`acdev test` 整套 E2E 也连续两轮 7/7 通过，无崩溃、白屏、卡死或报错弹窗。长录音取消、损坏音频和局部重转失败都有可读提示。 |
| README 说实话 | 第 5 节写清操作步骤，第 13 节列已知限制（无扬声器出声、ffmpeg 版本、base 模型精度等），未验证项明确标出。 |

## 13. 已知限制与需要官方环境确认的事项

- 已在 acdev VM 的 Dopame OS 7.3.5 上安装、启动并完成英文转写/复制/导出；评测用的干净系统与实体机仍需官方确认。
- 本机没有真正的 Dopame 总管；自然语言总管实测仍待完成。现有证据是 acdev 运行时的语义/键盘自动化与工作台同源接口。
- actions 已启用：`acdev 1.2.3` 的 `acdev action` 实测 `transcribe_audio`、`export_srt`、`search_history` 成功；manifest 含 `acde.apps[0].actions`。
- 无头运行环境没有声音输出设备：播放器控件、进度、分段跳转和 `currentTime` 已通过 E2E，实际扬声器出声未验证。
- 窗口标题栏由运行时绘制，需要系统装有中文字体；页面正文和字幕自带 Noto Sans SC。
- ffmpeg 4.1 是 2018 年静态构建，极新的编码格式可能不支持。
- base 模型精度有限；中文用提示词稳定简体，但其它录音仍可能出现繁体或错字。
- 局部重转每次都要重新加载模型，短句的推理耗时包含约 0.6 秒固定开销，不是按音频时长线性缩短；输入音频时长本身显著缩短。
- 应用一次只处理一个整段任务或一个单句重转，其余拒绝/排队，避免多模型进程耗尽内存；上传上限 100MB。
- RTX 4060 的 CUDA 加速未纳入本包，以保证无 GPU 环境可用。

## 14. 实际使用的 AI 工具

- TRAE IDE 的编码智能体（模型：DeepSeek-V4.1-Flash）：代码编写、脚本调试、测试执行与文档整理。
- acdev 1.2.3 自带的官方 skill 文档：Dopame 后端、资源、测试与运行时行为依据。
- 未使用其它代码生成服务；所有构建、运行和测试结果均来自本机实际执行。

## 15. 公开数据集评测（2026-12）

完整方法、错误分析、候选实验、盲测、长音频压力和复现命令见 [benchmark/REPORT.md](benchmark/REPORT.md)。原始语料只放本地 `benchmark/cache/`（gitignore），仓库只保留下载/抽样脚本、冻结清单、逐条 CSV 与报告。

冻结清单 SHA-256：`9fcc4974ca8bae78dc2abb39364328c5719b40815d5c21976eafcbb571373c41`。
第二轮新鲜确认集清单 SHA-256：`adeb75032c94d50cca24b4841abc94705bbbb849c81560ff27e1cc0462b9d640`（40 英文 + 40 中文，未参与调参，但不是新的严格盲测）。

第一轮 A/B/C（贪心解码 C）在盲测中错误数 294 vs 294，C 未采用。第二轮继续筛选后**采用策略 D = 默认 `-mc 0` + 中文显示层繁转简**，结果如下：

| 语言 | 数据集与样本数 | 基线 A 错误率 | 采用 D 错误率 | 基线 RTF | 采用 D RTF | 失败数 | 是否采用 |
|---|---|---|---:|---:|---:|---|---|
| 英文 | Mini LibriSpeech dev-clean-2，确认集 40 条 / 745 词 | 5.23% WER | 5.23% WER | 0.2364 | 0.2354 | 0 / 0 | 是（英文不变） |
| 中文 | FLEURS `cmn_hans`，确认集 40 条 / 1501 字 | 24.65% CER（未归一 25.98%） | 22.92% CER（未归一 35.64%） | 0.1662 | 0.1611 | 0 / 0 | 是（配对 18 好 / 11 差 / 11 平） |
| 合计 | 80 条 / 2246 单位 | 18.21% | 17.05% | 0.1930 | 0.1895 | 0 / 0 | 是（配对 18 好 / 11 差 / 51 平） |

- 开发集同样改善：英文 36 → 36（6.01%），中文 162 → 137（17.40% → 14.72%），合计 198 → 173。
- `-mc 0` 关闭跨段文本上下文后中文内容更好，但原始输出更多繁体；因此中文在显示、复制和 SRT 导出前用 OpenCC t2s 表转简体，同时每段保留 `rawText`，未归一指标仍可复算。`WHISPER_MAX_CONTEXT=-1` 可恢复第一轮 A 的行为。
- 其他已试策略（贪心、beam 3、`-sns`、`-et 2.8`、中文/英文提示词、`-mc 8…256` ± 提示词携带、`-mc 0 + beam3`）均未稳定改善，详见报告第 13 节。
- 长音频压力测试单独记录：201.52s 拼接音频真实进度 0–100%，SRT 无重叠，取消后临时文件清理且队列恢复；第一轮 A 在 0.35s 合成接缝中段漏 2 句，D 已修复（40 段、最低词级覆盖率 0.80），未并入短句 WER/CER。
- 公开数据下载与完整评测为手动步骤，不加入比赛 CI。
