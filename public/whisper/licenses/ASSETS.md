# 随包模型说明

- 文件：`public/whisper/models/ggml-base.bin`
- 模型：OpenAI Whisper `base` 多语言权重，由 whisper.cpp 转换为 GGML 格式
- 来源：https://huggingface.co/ggerganov/whisper.cpp （文件 `ggml-base.bin`）
- 下载镜像：https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-base.bin
- SHA-256：`60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe`
- 大小：147,951,465 字节
- 许可证：Whisper 模型权重以 MIT 许可证发布；whisper.cpp 项目同样以 MIT 许可证发布，见同目录 `whisper.cpp-LICENSE.txt`
- 该文件不进入 Git（超过单文件限制），由 `scripts/fetch-assets.sh` 按固定版本下载并校验 SHA-256。

# 随包 ffmpeg 说明

- 文件：`public/whisper/bin/ffmpeg`
- 版本：ffmpeg 4.1（静态链接，johnvansickle.com 构建，`N-47683-g0e8eb07980-static`）
- 来源：npm 包 `@ffmpeg-installer/linux-x64@4.1.0`，内容取自 johnvansickle.com 的静态构建
- SHA-256：`6d0c625dbd3f604ed2618981ba6fee7e29678855ab741d654cfc9effb0226624`
- 许可证：GNU GPL v3，见同目录 `ffmpeg-GPLv3.txt`
- 对应源码：https://ffmpeg.org/releases/ffmpeg-4.1.tar.xz 与 https://johnvansickle.com/ffmpeg/

# 随包 whisper-cli 说明

- 文件：`public/whisper/bin/whisper-cli`
- 版本：whisper.cpp v1.9.6（提交 `96ec4d9823e9d0211944172da35f9f29134af990`）
- 构建参数：`-DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DGGML_CUDA=OFF -DGGML_VULKAN=OFF -DBUILD_SHARED_LIBS=OFF -DCMAKE_EXE_LINKER_FLAGS="-static-libstdc++ -static-libgcc"`
- 许可证：MIT，见同目录 `whisper.cpp-LICENSE.txt`

# 随包中文字体说明

- 文件：`public/fonts/NotoSansSC-Regular.woff2`（11,423,020 字节）
- 字体：Noto Sans CJK SC Regular，从 Ubuntu `fonts-noto-cjk` 包（2022-01-27 版本）的 `NotoSansCJK-Regular.ttc` 中提取简体中文字面，再转为 WOFF2
- 来源：https://github.com/googlefonts/noto-cjk
- 许可证：SIL Open Font License 1.1，见同目录 `NotoSansCJK-copyright.txt`
- 用途：Dopame 运行环境可能没有中文字体，页面自带字体保证中文界面和字幕不会显示为方框

