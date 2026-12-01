# 语音转写（whispercpp）

Star Hunter 比赛项目，参赛账号 `ibh4`，应用 ID `whispercpp`，显示名称「语音转写」。

这是一个完全在本机运行的语音转写应用：选择一段中文或英文录音，应用用随安装包携带的 ffmpeg 把音频转换为 16kHz 单声道 PCM，再用随包携带的 whisper.cpp 多语言模型识别，显示带时间戳的分段文字，并导出 UTF-8 SRT 字幕。应用首次运行不再下载模型，断网也能工作。

## 1. 上游项目、版本与许可证

| 组成 | 版本 / 来源 | 许可证 |
| --- | --- | --- |
| whisper.cpp | v1.9.6，提交 `96ec4d9823e9d0211944172da35f9f29134af990`，https://github.com/ggml-org/whisper.cpp | MIT |
| 识别模型 | `ggml-base.bin`（多语言 base），来自 https://huggingface.co/ggerganov/whisper.cpp ，镜像 https://hf-mirror.com/ggerganov/whisper.cpp | Whisper 权重 MIT |
| ffmpeg | 4.1 静态构建（`N-47683-g0e8eb07980-static`），johnvansickle.com 构建，经 npm 包 `@ffmpeg-installer/linux-x64@4.1.0` 获取 | GPL v3 |
| 中文字体 | Noto Sans CJK SC Regular，从 Ubuntu `fonts-noto-cjk` 的 TTC 提取并转为 WOFF2 | SIL OFL 1.1 |
| Dopame 模板 / acdev | `@acde/api` 0.1.3，acdev 0.1.3，Bun 1.4.5 | 见模板仓库 |

许可证原文随安装包放在 `public/whisper/licenses/`：

- `whisper.cpp-LICENSE.txt`（MIT）
- `ffmpeg-GPLv3.txt`（GPL v3 全文）
- `NotoSansCJK-copyright.txt`（SIL OFL 1.1）
- `ASSETS.md`（模型、ffmpeg、whisper-cli、字体的来源、版本、大小、SHA-256 与构建参数）

应用自身代码为本项目新写，未修改 whisper.cpp 上游源码。

## 2. 相对原项目改了什么，为什么

whisper.cpp 上游提供命令行的 `whisper-cli`。本项目把它做成 Dopame 窗口应用，新增：

- Bun 后端把「上传、转码、识别、进度、取消、错误」组织成任务队列；同一时间只运行一个模型进程，避免多个进程耗尽内存。
- 中文界面：首页突出「选择音频、识别语言、开始转写」，结果页提供播放、带时间戳的分段、复制、导出 SRT。
- 真实进度：识别阶段的百分比直接解析 `whisper-cli --print-progress` 的输出；音频转换和排队阶段显示阶段名。
- 真实 SRT：由识别结果的时间戳生成，不是固定样例。
- 任务隔离：每个任务独立目录和 UUID；文件名做安全处理；损坏音频、子进程失败、取消都有可读提示。
- 字幕人工校订（保留修改历史）、术语表批量纠正、字幕质检、历史转写搜索并跳转播放。
- 同源 `/api/actions/*` 接口，提供音频导入 ID 和任务 ID，便于外部总管调用。

## 3. 程序结构与通信方式

```
index.html              中文界面
src/app.js              前端逻辑（上传、进度轮询、分段、复制、导出、编辑、质检、历史）
public/styles.css       样式
public/fonts/           随包中文字体（Noto Sans SC WOFF2），避免运行环境缺字显示方框
public/whisper/bin/     whisper-cli（构建产物）、ffmpeg（固定版本）
public/whisper/models/  ggml-base.bin（不进入 Git，由脚本准备）
server.ts               Bun 后端入口，同源 /api/
server/jobs.ts          任务队列、子进程、进度解析、SRT、历史持久化
server/srt.ts           SRT 时间格式与文件头
scripts/                环境、资源、样例与验证脚本
samples/                可再分发的合成测试音频（Windows SAPI 生成）
```

- 前端通过同源 `fetch('/api/…')` 访问后端。Dopame 的后端没有 TCP 端口，`acde-listen.js` 把 `listen(3000)` 变成 Unix socket。
- 后端用 `child_process.spawn(命令, 参数数组)` 启动随包程序，不经过 shell，不存在拼接命令注入。
- 后端按以下顺序寻找资源：`web/whisper`（打包后）→ `public/whisper`（源码直接运行）。首次使用时把 `whisper-cli`、`ffmpeg` 复制到应用数据目录并 `chmod 755`，因此安装包只读、可执行位丢失时仍能工作。模型直接从安装包读取，不复制、不下载。
- 应用数据在 `$XDG_DATA_HOME/acde/apps/whispercpp/`，任务和上传文件按 UUID 分目录保存。

### HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 引擎文件是否齐全 |
| POST | `/api/actions/import_audio` | 表单字段 `file`，返回 `audioId`、文件名、大小 |
| POST | `/api/actions/start_transcription` | JSON `{audioId, language}`，`language` 为 `zh` 或 `en`，返回任务 |
| GET | `/api/actions/get_transcript?jobId=` | 返回状态、进度、分段、时间戳与修改历史 |
| GET | `/api/actions/export_srt?jobId=` | 返回 UTF-8 SRT 附件 |
| POST | `/api/actions/cancel` | JSON `{jobId}` |
| GET | `/api/jobs/:id` | 轮询任务状态 |
| GET | `/api/jobs/:id/audio` | 原始音频播放，支持 Range |
| PATCH | `/api/jobs/:id/segments` | JSON `{texts: {段号: 新文字}}`，保留旧版本 |
| GET | `/api/history?q=` | 历史转写，按文字或文件名搜索 |

## 4. 随包资源的固定版本与校验

`scripts/fetch-assets.sh` 是可复现的资源准备步骤：

- 按标签 `v1.9.6` 拉取 whisper.cpp，用固定参数构建：
  `-DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DGGML_CUDA=OFF -DGGML_VULKAN=OFF -DBUILD_SHARED_LIBS=OFF -DCMAKE_EXE_LINKER_FLAGS="-static-libstdc++ -static-libgcc"`。
  产物只依赖 `libc`、`libm` 和动态加载器，最高 GLIBC 符号为 2.34，不依赖 CUDA 或 NVIDIA 驱动。
- 下载 ffmpeg 静态包并校验二进制 SHA-256：
  `6d0c625dbd3f604ed2618981ba6fee7e29678855ab741d654cfc9effb0226624`，68,174,760 字节。
- 下载 `ggml-base.bin` 并校验 SHA-256：
  `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe`，147,951,465 字节。
- 两个大文件都超过 Git 单文件限制，因此不提交到 Git；从全新克隆执行本脚本即可准备，构建流程不依赖开发机上的临时文件。
- 中文字体 `public/fonts/NotoSansSC-Regular.woff2`（11,423,020 字节，SIL OFL 1.1）直接提交在仓库中，安装包不依赖 Dopame 运行环境是否安装了中文字体。

## 5. 从全新克隆构建（Linux x86_64）

目标程序是 Linux ELF，必须在 Linux 环境构建和运行；Windows 不能把 ELF 当作本机可执行文件启动。本项目在 WSL2 Ubuntu 中完成构建和测试（`acdev`、Bun、`acdev build` 都在 Linux 里执行）。

```bash
# Ubuntu 22.04/24.04，x86_64
bash scripts/wsl-bootstrap.sh     # 安装 cmake/ffmpeg/patchelf/zstd、Bun 1.4.5、acdev 0.1.3
bash scripts/fetch-assets.sh      # 构建 whisper-cli，下载并校验 ffmpeg 与模型
bun install --frozen-lockfile
bun test server                    # 11 项单元测试
acdev check --platform linux
acdev build                        # 输出 .acde/
```

从全新克隆验证（包含资源下载、单元测试、check 和 build）：

```bash
bash scripts/fresh-clone-build.sh  # 默认克隆 origin 到 /tmp/whispercpp-clean
```

资源与样例的校验：

```bash
bash scripts/test-engine.sh              # 直接测 ffmpeg -> whisper-cli 链路
bash scripts/test-packaged-backend.sh    # 通过打包后端的 Unix socket 跑完整 API
acdev test e2e/transcribe.e2e.ts         # 在 Dopame 运行时里跑 4 项端到端测试
```

`acdev dev` / `acdev test` 需要 `acdev runtime`，它要求 glibc 2.39 和可用的 Vulkan 驱动；在 Ubuntu 24.04 上可加装：

```bash
bash scripts/wsl-runtime-deps.sh
```

## 6. 四项验收步骤与预期结果

测试音频为合成语音（Windows SAPI，Zira 英语 / Huihui 普通话），可再分发：

| 文件 | 时长 | 文本 | 预期关键词 |
| --- | --- | --- | --- |
| `samples/en.m4a` | 7.36 秒 | The quick brown fox jumps over the lazy dog. Speech recognition turns spoken words into written text. | quick brown fox / speech recognition / written text |
| `samples/zh.m4a` | 9.31 秒 | 今天天气很好。我们正在测试本地的语音转写功能，希望它能准确识别中文。 | 今天天气 / 语音转写 / 中文 |

| # | 操作 | 预期结果 | 实测结果 |
| --- | --- | --- | --- |
| 1 | 选择 `en.m4a`，选 English，点「开始转写」 | 依次出现排队、音频转换、识别（真实百分比）、完成；失败时有可读错误 | 打包后端实测状态 `transcribing(0%) → completed(100%)`；短音频转码很快，界面阶段仍会按真实状态切换；处理耗时 1.393 秒 |
| 2 | 在结果页查看分段、点时间戳、点复制 | 每段有起止时间和文字；点击时间戳跳转播放；复制成功提示 | 英文 2 段，时间戳 `00:00:00,000 → 00:00:03,280` 与 `00:00:03,280 → 00:00:07,280`；中文 1 段 `00:00:00,000 → 00:00:09,310` |
| 3 | 点「导出 SRT」，用独立字幕解析器打开 | UTF-8 文件，逐条含序号、起止时间、正文 | 导出通过独立 Python 字幕解析器校验（序号连续、时间递增、正文非空），ffprobe 将文件识别为 `subrip` 字幕流；中文字幕为 UTF-8；文件头为 `Content-Type: text/plain; charset=utf-8` |
| 4 | 同一个安装包，分别选中文和 English | 中文得到中文转写，不是英文翻译；英文得到英文 | 中文输出「今天天气很好。我们正在测试本地的语音转写功能,希望它能准确识别中文。」；英文输出与原文一致；中文提示词用于稳定简体输出 |

中文模型输出示例（实测）：

```
今天天气很好。我们正在测试本地的语音转写功能,希望它能准确识别中文。
```

## 7. 新功能

1. **字幕人工校订与修改历史**：每段时间戳右侧的「编辑」可改文字；后端为每次修改保存旧版本（最多 20 条），界面上可展开查看修改时间与旧文字。
2. **术语表批量纠正**：按「原词=替换词」每行一条，先预览命中次数，再一次性应用到全部字幕；替换同样进入修改历史。
3. **字幕质检**：可配置「单条最长秒数、最短间隔毫秒、最大阅读速度字/秒」，检查超长、重叠/间隔过短、阅读速度过快，问题可点击跳回音频。
4. **历史转写检索**：完成的任务保存在本机，可按文件名或字幕内容搜索；打开历史记录后可播放、跳转、编辑与再次导出 SRT。

这些功能不改变四项核心验收路径。

## 8. 总管可操作与可调用

### 可操作

- 文件选择：`选择音频文件` 按钮关联隐藏 `<input type="file">`，支持键盘 Enter 和拖放。
- 语言：原生单选按钮（中文 / English），方向键可切换，标签文字可见。
- 开始、取消、复制、导出、编辑、术语表、质检、历史检索都是原生按钮或输入框，带可读名称和焦点样式。
- 进度条使用 `role="progressbar"`，有百分比时写 `aria-valuenow`，无精确百分比时写 `aria-valuetext`（阶段名）；错误使用 `role="alert"`。
- 两种语言流程都只用同一套语义控件完成。

### 可调用

后端已把三个建议动作实现为真实 HTTP 处理函数，并额外提供取消：

- `POST /api/actions/import_audio`：导入音频，返回 `audioId`（ID 发现方式）。
- `POST /api/actions/start_transcription`：接受 `audioId` 和 `language`，执行真实转写，返回 `jobId`。
- `GET /api/actions/get_transcript?jobId=`：返回时间戳和文字。
- `GET /api/actions/export_srt?jobId=`：生成可取回的 SRT 文件。

验证状态要分清：

- **处理函数测试：通过。** `bun test server` 覆盖健康检查、参数校验、文件导入、404；`scripts/test-packaged-backend.sh` 在打包产物上通过 Unix socket 跑通了英文、中文、SRT、损坏音频、取消和历史。
- **正式调用通路：未验证。** 当前 acdev 0.1.3 没有 `acdev call` 命令；`acde.config.schema.json` 不允许 `actions` 字段（`additionalProperties: false`），写入会导致 `acdev check` 失败。因此没有在配置里声明 actions，也没有冒充已经通过官方调用链路验证。等在支持 actions 的 acdev 版本上，可直接把上述四个 HTTP 处理函数注册为动作。

## 9. 测试与实测数据

- 单元测试：`bun test server`，11 项通过。
- 打包后端回归：`scripts/test-packaged-backend.sh` 全部通过（英文、中文、SRT、损坏音频、取消、历史、特殊文件名）。
- Dopame 运行时 E2E：`acdev test e2e/transcribe.e2e.ts`，4 项通过：
  1. 英文录音：上传、进度、2 段结果、播放器控件、复制全文（直接读取系统剪贴板核对）、通过保存对话框导出 SRT 并核对文件内容。
  2. 普通话录音：得到简体中文转写，不是英文翻译。
  3. 纯键盘流程：焦点选择音频、Enter 打开文件选择、空格选 English、Enter 开始、Enter 复制。
  4. 损坏音频：显示「音频转换失败」和失败状态。
- 运行环境：Ubuntu 24.04 WSL2，acdev runtime 0.1.3，Vulkan lavapipe（软件渲染，测试机 WSL 的 GPU 透传使用 Dozen 不稳定，未启用）。
- 音频时长：英文 7.28 秒（识别时间戳），中文 9.31 秒。
- 实际转写耗时（打包后端，WSL2 Ubuntu 22.04，16 核 CPU，CPU 推理）：
  - 英文：1.393 秒（7.28 秒音频，约 5.2 倍实时）
  - 中文：1.593 秒（9.31 秒音频，约 5.8 倍实时）
  - 运行时界面显示：英文 1.5 秒、1.6 秒（不同一次运行）。
- 包大小：231,803,238 字节（约 222 MiB），其中模型约 141 MiB、ffmpeg 约 65 MiB、中文字体约 11 MiB。
- 运行依赖：x86_64 Linux，CPU 支持 AVX2（2013 年后主流桌面 CPU）；不需要 NVIDIA 驱动或 CUDA。
- GitHub Actions：功能提交 `228f2def4d52105b8838464e8a9322f89f4c9e4b` 的 “Check and build” 全部步骤成功（安装依赖、准备随包资源、单元测试、`acdev check --platform linux`、`acdev build`、上传产物）；产物 `package-228f2de...` 压缩后 169,798,640 字节。
- CI 链接：https://github.com/0x00-Migration/app-whispercpp-ibh4/actions/runs/46681504159
- 最终提交号：以仓库 `main` 分支 HEAD 为准；代码与资源准备逻辑见上条功能提交。

CI 通过只代表模板检查和构建成功，不代表官方环境验收通过。

## 10. 已知限制与需要官方环境确认的事项

- 只在 WSL2 Ubuntu 22.04 / 24.04 上构建和测试，尚未在真实的 Dopame OS 机器上运行；两者都使用同一 Linux x86_64 产物、acdev 0.1.3 和 contract level 1。
- `acdev runtime` 需要 glibc 2.39 和 Vulkan。WSL 的 Ubuntu 22.04 只有 glibc 2.35，因此运行时验证使用 Ubuntu 24.04 与 lavapipe；Dopame OS 的真实 GPU 驱动表现仍需官方环境确认。
- 无头运行环境没有声音输出设备：播放器控件、进度拖动、分段跳转和时长显示已验证，实际扬声器出声未在本机验证。
- 窗口标题栏由运行时绘制，需要系统装有中文字体；页面自带 Noto Sans SC，正文和字幕不依赖系统字体。
- ffmpeg 4.1 是 2018 年的静态构建，覆盖 WAV/MP3/M4A/OGG/FLAC/WEBM 等常见格式；极新的编码格式可能不支持。
- base 模型体积和精度是折中；中文用提示词稳定简体输出，但其它录音仍可能出现繁体或错字。
- 应用一次只处理一个任务（其余排队），避免多个模型进程耗尽内存；上传上限 100MB。
- 语音识别耗时与 CPU 有关；RTX 4060 的 CUDA 加速未纳入本包，以保证无 GPU 环境可用。
- `acdev call` / actions 在 0.1.3 不可用，正式动作调用通路仍需在支持该功能的官方版本上确认。

## 11. 实际使用的 AI 工具

- TRAE IDE 的编码智能体（模型：DeepSeek-V4.1-Flash）：用于代码编写、脚本调试、文档整理与测试执行。
- acdev 0.1.3 自带的官方 skill 文档：作为 Dopame 后端、资源、测试与运行时行为的依据。
- 未使用其它代码生成服务；所有构建、运行和测试结果均来自本机实际执行。
