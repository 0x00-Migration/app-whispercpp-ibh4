# whisper.cpp 公开数据集评测与优化报告

- 评测日期：2026-12-02（UTC 冻结清单时间 2026-12-01T17:08:33Z）
- 本轮优化前实际 HEAD：`f98400c`（保留上一轮长音频、取消、局部重转等改动；不是用户给出的稳定基线 `72b16c9`）
- 评测工具链提交：`5c1be0d`
- 最终结论：**保留原版默认配置 A，不采用本轮候选 C。** 盲测整体错误数为 294 vs 294，候选 C 的端到端 RTF 从 0.1936 降到 0.1743，但中文未做繁简归一前的 CER 从 24.16% 升到 25.43%，繁体输出增多；速度和繁体回归不足以覆盖用户体验风险。按约定，锁定候选后不再根据盲测结果调参。
- 结论仅适用于本报告抽样的中英各 30 条开发集和 30 条盲测集。

## 1. 评测集与冻结清单

原始音频只放在本地 `benchmark/cache/`（已 gitignore），不随安装包或仓库发布。仓库保留下载脚本、抽样脚本、样本清单、来源、许可和 SHA-256。

| 数据集 | 配置/语言 | 样本与分组 | 总时长 | 时长 min/median/max | 来源与许可 |
|---|---|---|---:|---|---|
| OpenSLR Mini LibriSpeech `dev-clean-2` | 英文 | dev 30（13 说话人）、blind 30（13 说话人） | dev 219.99s / blind 192.32s | dev 1.85/6.65/18.17s；blind 2.07/5.81/15.56s | `https://www.openslr.org/31/`，CC BY 4.0 |
| Google FLEURS `cmn_hans` | 中文普通话 | validation 抽 30（dev）、test 抽 30（blind） | dev 308.68s / blind 338.30s | dev 3.30/10.32/16.30s；blind 4.50/10.76/19.18s | `https://huggingface.co/datasets/google/fleurs`，CC BY 4.0 |

- 冻结清单 SHA-256：`9fcc4974ca8bae78dc2abb39364328c5719b40815d5c21976eafcbb571373c41`
- Mini LibriSpeech 压缩包 SHA-256：`176ec501490eced2d6c1f89f4f0ddc7dfe799e649e5322f8ba49fe3ff50c8012`，官方 MD5 校验通过。
- FLEURS validation parquet SHA-256：`18698ffdd46c36c54af641821684d3f0313a7b64e0a49615597ec61a98f2b57e`
- FLEURS test parquet SHA-256：`87c0aebbe183f3a36ac87b5c3421b6ab57036824744ff695029a3f858e7622fd`
- FLEURS 的 HF 配置名是 `cmn_hans`，官方仓库路径是 `cmn_hans_cn`；本报告使用 `data/cmn_hans_cn/{dev,test}.tsv` 和 `parquet-data/cmn_hans_cn/{validation,test}-00000-of-00001.parquet`。
- 抽样：随机种子 42；英文先按说话人交替分组，再按说话人+时长分层抽 30 条；中文 validation→dev、test→blind，跨组按参考文本和音频 SHA-256 去重。
- 校验：英文 dev/blind 说话人交集为空；中英跨组重复音频 0、重复参考文本 0、重复文件名 0；组内重复参考文本 0；120 条音频文件全部存在。
- 局限：FLEURS parquet 没有 `speaker_id`，无法验证中文跨组说话人严格不重叠；已用官方不同 split（validation/test）+ 音频/参考去重降低风险，但仍有残余风险。manifest 中的 `speaker` 对中文是样本 ID 占位，不是真实说话人。

## 2. 方法

- 使用比赛安装包 `.acde` 内的 `ffmpeg`、`whisper-cli`、`ggml-base.bin`（multilingual base）和 CPU 路径。
- 通过应用真实接口运行：`POST /api/actions/import_audio`、`POST /api/actions/start_transcription`、`GET /api/jobs/:id`、`GET /api/jobs/:id/srt`、`POST /api/actions/cancel`。
- 语言固定为 `en` 或 `zh`，不使用自动语言检测；中文默认提示词为 `以下是普通话的句子。`
- 模型 SHA-256：`60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe`（147,951,465 字节）
- whisper-cli SHA-256：`59270db29ca424738809fe6891476354aa87d8bf9a804876b3858d3d7be4b0b3`
- ffmpeg SHA-256：`6d0c625dbd3f604ed2618981ba6fee7e29678855ab741d654cfc9effb0226624`
- 机器：Intel Core i7-10700 @ 2.90GHz，WSL2 Ubuntu；默认 8 线程（`max(2, min(8, cpus))`），beam 5，best-of 5，temperature fallback 开启。

### 规范化与计分

- 英文：Unicode NFKC、小写、去撇号与标点、按 `[a-z0-9]+` 分词。
- 中文：Unicode NFKC，只保留汉字/字母/数字，OpenCC `t2s` 作为主指标；同时报告不做 `t2s` 的原始 CER。
- 指标是 corpus 级：先累加整组替换（S）、删除（D）、插入（I），再除以整组参考词数/字数；不是逐条百分比平均。
- 超时、失败、空输出计入分母，并按全删除计错；本轮两组均无失败、无空输出。
- 端到端 RTF = 总墙钟秒数 ÷ 总音频秒数；同时记录后端 `processingMs` 的 RTF。延迟为单条墙钟时间的中位数和 P95。
- 首次冷启动只指每个进程后的第一条；其余为 warm。由于每个任务都会重新加载模型，冷/暖差异主要是文件页缓存，量级接近噪声。
- 原始 ASR 指标不启用术语替换，不做人工校订，不把参考文本、专名或纠错结果传给模型。

## 3. 基线 A（开发组 60 条）

| 语言 | 条数 | 参考单位 | S/D/I | 错误 | 指标 | 原始指标 | RTF（墙钟） | RTF（后端） | 中位数 | P95 | 失败 |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 英文 | 30 | 599 词 | 29/6/1 | 36 | WER 6.01% | 6.01% | 0.2202 | 0.2132 | 1.533s | 2.136s | 0 |
| 中文 | 30 | 931 字 | 128/17/17 | 162 | CER 17.40% | 17.72% | 0.1718 | 0.1648 | 1.738s | 2.042s | 0 |
| 合计 | 60 | 1530 | 157/23/18 | 198 | 12.94% | — | 0.1920 | 0.1849 | 1.732s | 2.042s | 0 |

- 重复计时：合计 RTF 0.1912，错误数与首轮完全一致；英文 0.2217、中文 0.1694。
- 冷启动第一条 1.735s；warm 59 条 RTF 0.1927，中位数 1.639s。没有可分离的冷启动惩罚。
- 应用 SRT 接口抽查：开发组中英各 3 条，共 6 条；SRT 拼接正文与后端分段正文 6/6 一致。

## 4. 错误分析

开发组错误最多的 10 条（按错误数排序）：

| 样本 | 语言 | 错误 | 主要现象 | 分类 | 应用引入？ |
|---|---|---:|---|---|---|
| FLEURS-1531 | 中 | 18 | 同一句重复三次，夹带错误专名 | 模型重复/幻觉 | 否：CLI 直接复现 |
| FLEURS-1630 | 中 | 15 | “新西兰/亚当·霍尔”等专名与同音字错 | 模型声学混淆 | 否 |
| FLEURS-1561 | 中 | 12 | 同音字与英文词音译错 | 模型声学混淆 | 否 |
| FLEURS-1612 | 中 | 12 | 同音字；部分繁体（寬/稅） | 模型 + 繁简表面差异 | 否：`t2s` 后仍错 |
| FLEURS-1566 | 中 | 10 | 2 秒停顿后的末句“我们对待你”被丢弃；`80%` vs `百分之八十` | 模型尾部丢弃 + 数字计分差异 | 否：CLI 同样丢句 |
| FLEURS-1605 | 中 | 10 | 同音字连错 | 模型声学混淆 | 否 |
| FLEURS-1539 | 中 | 9 | 同音字/近音字 | 模型声学混淆 | 否 |
| LS-3000-15664-0017 | 英 | 8 | `3/4/9,500/60` 对 `three/four/nine thousand five hundred/sixty`；`moraine` vs `moraines` | 数字计分差异 + 单复数 | 否 |
| FLEURS-1540 | 中 | 8 | 专名与同音字 | 模型声学混淆 | 否 |
| FLEURS-1554 | 中 | 8 | “她/他”与 WiFi 相关词错 | 模型声学混淆 | 否 |

应用自身错误排查结论：

- 对 FLEURS-1531/1566/1612/1630/1540/1554 和英文 LS-3000-15664-0017/LS-777-126732-0063 用随包 `ffmpeg` + `whisper-cli` 直接复现，输出与应用最终文本一致（仅标点/分段表面差异）。没有发现音频转换损失、分段截断或结果拼接丢字。
- 分段覆盖检查：没有发现“分段 JSON 有文本但应用拼接丢失”的情况；SRT 与分段正文一致。
- 英文错误中至少 8 个来自数字写法差异（`ten/10`、`three/3`、`four/4`、`nine thousand five hundred/9,500`、`sixty/60`），另有 1 个连字符差异（`passer by` vs `passerby`）。冻结指标仍按错误计，因此英文 WER 是偏保守的上界；本轮没有事后修改指标。
- 中文 `t2s` 后 CER 17.40%，未归一 17.72%；差值与繁体输出有关，不涉及应用逻辑。

说明：本执行环境没有音频回放/听觉通道，无法进行人耳逐条回听；改用原始音频能量包络、分段时长/覆盖率、`whisper-cli` 直接输出和 SRT 对照定位。manifest 保留了每条音频路径，评审可本地回听复核。

## 5. 候选实验（最多三个配置，每次只改一个因素）

| 配置 | 参数 | 相对 A 的唯一变化 | 运行范围 |
|---|---|---|---|
| A（默认） | 8 线程，beam 5，best-of 5，fallback 开，中文原提示词 | — | 开发 60 + 盲测 60 |
| B | A + 中文提示词改为 `请用简体中文转写以下普通话录音。` | 仅中文提示词 | 开发中文 30 |
| C | A + `-bs 1 -bo 1`（贪心解码） | 仅 beam/best-of | 开发 60 + 盲测 60 |

开发集结果：

| 配置 | 语言 | 错误 | 指标 | 原始指标 | RTF | 中位数 | P95 | 配对（变好/变差/持平） |
|---|---|---:|---:|---:|---:|---:|---:|---|
| A | 英 | 36 | 6.01% | 6.01% | 0.2202 | 1.533s | 2.136s | — |
| A | 中 | 162 | 17.40% | 17.72% | 0.1718 | 1.738s | 2.042s | — |
| B | 中 | 155 | 16.65% | 16.76% | 0.1745 | 1.743s | 2.143s | 9/8/13 |
| C | 英 | 37 | 6.18% | 6.18% | 0.2029 | 1.529s | 1.735s | — |
| C | 中 | 154 | 16.54% | 17.08% | 0.1558 | 1.637s | 1.850s | — |
| C | 合计 | 191 | 12.48% | — | 0.1754 | 1.532s | 1.796s | 9/7/44（全组） |

- B 在开发中文上少 7 个错误，但只在 30 条上验证；为了保持盲测只比较一个锁定候选，B 没有进入盲测。
- C 在开发集上少 7 个错误、整体快约 8.6%；重复计时 RTF 0.1719，误差完全一致，速度差可复现。
- 因 C 同时改善中文开发集并提速，锁定 C 进入盲测；没有继续在开发集上叠加 B+C 或调提示词。

## 6. 盲测：原始基线 A vs 最终候选 C

| 语言 | 指标 | A | C | 配对变好/变差/持平 | 失败 |
|---|---|---:|---:|---|---:|
| 英文（30 条 / 499 词） | WER | 6.21% | 6.01% | 3/1/26 | 0/0 |
| 中文（30 条 / 1097 字） | CER（`t2s`） | 23.97% | 24.07% | 12/9/9 | 0/0 |
| 中文 | CER（未归一） | 24.16% | 25.43% | — | 0/0 |
| 合计（1596 单位） | 错误数 / 指标 | 294 / 18.42% | 294 / 18.42% | 15/10/35 | 0/0 |

| 性能 | A | C |
|---|---:|---:|
| 总 RTF（墙钟） | 0.1936 | 0.1743 |
| 总 RTF（后端） | 0.1861 | 0.1663 |
| 英文 RTF / 中位数 / P95 | 0.2494 / 1.631s / 1.835s | 0.2314 / 1.478s / 1.633s |
| 中文 RTF / 中位数 / P95 | 0.1619 / 1.838s / 2.247s | 0.1418 / 1.538s / 1.849s |

**决定：不采用 C，保留原版默认 A。** 理由：

- 盲测整体错误数完全持平（294 vs 294）；英文少 1 个错误，中文多 1 个错误，差异都在 30 条抽样的噪声范围内。
- 中文未做繁简归一前的 CER 从 24.16% 升到 25.43%，说明 C 更多输出繁体；对简体中文界面是可见回归。归一后 23.97%→24.07% 也略差。
- C 的端到端 RTF 约快 10%，但这是以中文原始输出和盲测持平为代价；本轮优先稳定默认值。
- 没有在盲测后继续调 C 或改回 B；B 仍是未进入盲测的开发集实验。

## 7. 3–5 分钟拼接压力测试（单列，不并入短句指标）

- 由开发组英文前 26 条按 ID 顺序拼接，句间 0.35s 静音，总长 201.52s；输出 `benchmark/results/stress_long.json` 和 `stress_long.srt`。
- 处理 12.661s，墙钟 12.863s，RTF 0.0638；短句 RTF 不能与长音频直接比较（模型加载被摊薄）。
- 真实中间进度：0/14/25/38/51/64/79/93/100，共 9 个进度值，不是假进度。
- SRT：40 个分段，正文与后端分段完全一致；时间戳开始单调、无重叠、末段 200.96s ≤ 201.52s。
- 取消：转写中取消后状态为 `canceled`；任务目录只剩 `job.json`，临时 WAV/JSON 已清理；随后提交短任务 1.76s 完成、2 个分段，队列恢复。
- 接缝问题（未解决）：0.35s 静音版本在 54.8–68.4s 附近丢失 `LS-251-118436-0014` 和 `LS-251-136532-0021` 两句（约 16.5s）。用随包 `whisper-cli` 直接跑同一 WAV 可复现，说明不是应用转换或拼接代码丢字，而是 base 模型/whisper.cpp 对短接缝和窗口边界的处理问题。
- 诊断：把句间静音改为 1.0s 重建同一段拼接音频后，两句都恢复（仍有 “dais→dayus”“paroxysms→paroxisms” 等模型错词）。因此该失败与合成接缝过短有关，真实长录音的风险需单独评估。
- 该结果不并入第 3、6 节的 WER/CER。

## 8. 界面复制与导出核对

- 新增手动 E2E：`benchmark/benchmark-samples.e2e.ts`，使用真实界面各跑 1 条英文（`LS-1272-135031-0001.flac`）和 1 条中文（`FLEURS-1521.wav`）。
- 校验：剪贴板全文 == 后端 `/api/jobs/:id` 分段正文；导出 SRT 的正文 == 后端分段正文。2/2 通过。
- 加上评测脚本内的 SRT 校验：开发组 6/6、盲测 6/6 一致，共 14 次界面/接口交叉校验，0 次不一致。

## 9. 可复现命令

```bash
# 1) 下载公开数据（手动执行，约 900MB；不进 CI）
bash scripts/benchmark/download_assets.sh

# 2) 生成并冻结 manifest（只在第一次推理前执行；已有冻结清单时不要加 --force）
python3 scripts/benchmark/prepare.py --force
(cd benchmark && sha256sum -c manifest.sha256)

# 3) 构建安装包
acdev build

# 4) 开发集基线 A 与候选 C
python3 scripts/benchmark/run_app.py --config A --split dev
python3 scripts/benchmark/run_app.py --config C_greedy --split dev --beam 1 --best 1
python3 scripts/benchmark/compare.py \
  --baseline benchmark/results/A_dev.csv \
  --candidate benchmark/results/C_greedy_dev.csv \
  --out benchmark/results/A_vs_C_dev.compare.json

# 5) 锁定候选后的盲测（本轮 A vs C）
python3 scripts/benchmark/run_app.py --config A_blind --split blind
python3 scripts/benchmark/run_app.py --config C_greedy_blind --split blind --beam 1 --best 1
python3 scripts/benchmark/compare.py \
  --baseline benchmark/results/A_blind.csv \
  --candidate benchmark/results/C_greedy_blind.csv \
  --out benchmark/results/A_vs_C_blind.compare.json

# 6) 界面复制/导出核对（需先下载数据；Ubuntu 24.04 运行时）
acdev test benchmark/benchmark-samples.e2e.ts

# 7) 长音频压力测试依赖本地拼接缓存，脚本未入库；命令与结果见第 7 节
```

- 评测脚本默认输出 `benchmark/results/<config>_<split>.csv` 和同名 `.summary.json`；原始 JSON/SRT 在 `benchmark/cache/raw/`，不入库。
- 公开数据下载和完整评测均为手动步骤，不加入比赛 CI，避免每次构建下载大文件。

## 10. 验证与代码状态

- `bun test`：19 项通过。
- `acdev test`（Ubuntu 24.04）：9 项通过 = 原有 `e2e/transcribe.e2e.ts` 7 项 + 新增手动基准 E2E 2 项。
- `acdev check --platform linux`：通过。
- `acdev build`：通过。
- 打包后端脚本：`test-packaged-backend.sh`、`test-long-cancel.sh`、`test-segment-retask.sh` 全部通过。
- 说明：Ubuntu 22.04 的 acdev 运行时缺少 `libgstvideo-1.0.so.0`（contract level 0），E2E 在 Ubuntu 24.04 执行；这是环境差异，不是应用失败。
- 采用的代码改动只有评测工具链和**不改变默认行为**的解码覆盖参数（`WHISPER_THREADS/BEAM_SIZE/BEST_OF/NO_FALLBACK/ZH_PROMPT`，默认值与原版一致）；没有把候选 C 的 beam1/best1 设为默认。
- 原始语料和逐条原始输出只在本机缓存；仓库提交 manifest、逐条 CSV、脚本和本报告。

## 11. 改善、退化与未解决实例

### 改善实例 1：中文尾句恢复（候选 C，开发集）

- 样本 `FLEURS-1566`，参考：`然而，我们80%的商品在中美洲国家被征收关税。……我们对待你。`
- A：`然而,我们80%的商品在中美洲国家被征收关税。` —— 2 秒停顿后的末句整段丢失，10 个错误。
- C：`然而,我们80%的商品在中美洲国家被征收关税。我们对待你。` —— 末句恢复，5 个错误。

### 改善实例 2：英文单词恢复（候选 C，开发集）

- 样本 `LS-777-126732-0063`，参考包含 `he became ...`
- A：`... he came ...`，7 个错误。
- C：`... he became ...`，6 个错误；同时出现 `lamp→nap` 等新错，净改善 1 个。

### 退化实例：英文插入错误（候选 C，开发集）

- 样本 `LS-5338-24640-0002`，参考：`... moral virtue ...`
- A：2 个错误。
- C：`... moral for two ...`，4 个错误，插入/替换增加。
- 这体现贪心解码的随机性：整体英文略好，但个别样本会变差。

### 未解决实例 1：中文重复幻觉（所有配置）

- `FLEURS-1531` 在 A、B、C、`-nf`、无提示词直接 CLI 下都重复同一句，错误数 17–18，无法通过本轮参数或提示词修复；属于 base 模型声学/语言建模能力限制。

### 未解决实例 2：短接缝长音频漏句

- 第 7 节的 0.35s 拼接版本丢失 2 句、约 16.5s；直接 CLI 可复现，1.0s 静音版本恢复。应用层未做修复，留作后续长音频/VAD 或分块策略工作。

## 12. 结论适用范围

- 只适用于本报告冻结的 60 条开发样本、60 条盲测样本和 201.52s 拼接压力样本。
- 英文 WER 因数字/连字符计分规则偏保守；中文主指标为 `t2s` 后 CER，同时保留了未归一结果。
- 未验证真实 Dopame OS、GPU、Vulkan、官方评分环境和更多说话人/噪声条件。
