# 纸屏学伴 Paper Companion

> 在纸上写，让屏幕看见：照片转录 → **人工核对** → AI 批改 → 学生自己订正，电脑 / 手机 / RK3399 板卡三端接续同一个任务。

[![Python](https://img.shields.io/badge/python-3.13-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![Frontend](https://img.shields.io/badge/frontend-vanilla%20HTML%2FCSS%2FJS-0E5F4C)](.)
[![Board](https://img.shields.io/badge/board-NanoPC--T4%20%2F%20RK3399-B77922)](.)
[![License](https://img.shields.io/badge/license-all%20rights%20reserved-lightgrey)](.)

**核心不是"识别得准"，而是"识别错了也不让它继续错下去"。** 模型只产出草稿，原文与译文经学生本人核对保存后，才允许发起批改。

- **先核对再批改**：`confirmed = 原文非空 && 译文非空 && 不含疑字标记 ⟦?⟧`，不满足就拒绝批改请求。
- **能降级**：没有 API Key 时创建任务、拍照、人工编辑、保存订正全部可用，只有识别与批改返回 503，额度 0/20 一动不动。
- **数据分流**：人物帧只在内存里做姿态推理、不落盘；只有纸面照片进 SQLite。
- **三端一个任务**：8770 电脑 / 8771 手机 / 800×1280 板卡共用一份状态，任务带版本号，未保存的编辑不会被轮询覆盖。

![三端实机界面](docs/images/hero-three-ends.png)

*电脑工作台（2026-12-01 本机实跑）、手机端（2026-11-13 留存）、板卡 NanoPC-T4（2026-11-13 实机，相机画面按隐私规则遮蔽）。*

## 快速开始

```powershell
cd app
pip install -r requirements.txt
python server.py --port 8770
```

打开 <http://127.0.0.1:8770/desktop> 即是工作台；<http://127.0.0.1:8770/desktop?page=settings> 填 API Key。

需要手机入口与板卡通道时：

```powershell
.\启动三端.ps1          # 电脑 + 手机入口 8771
.\启动三端.ps1 -Board   # 再接续板卡，SSH 凭证在终端输入，不写文件
```

**不配置 Key 也能跑完整条链路**，只是第 5、7 步会停在"模型待配置"：

```text
健康检查 200 → 读状态 200 → 建任务 200 → 传纸面照片 200
           → 请求识别 503（未配置 Key，未出网、未扣额度）
           → 保存人工核对 200 → 请求批改 503
```

这条路径的真实记录在 [docs/verify-2026-12-01.md](docs/verify-2026-12-01.md)，脚本是 [docs/smoke_workflow.py](docs/smoke_workflow.py)，可以对着自己启动的服务重跑。

## 实测结果（2026-12-01，独立端口 + 临时数据库）

![验收结果](docs/images/verify-result.png)

| 项目 | 结果 |
| --- | --- |
| 后端 Python 单测 | **32 / 32 通过**（14.696 s） |
| 板卡前端 Node 回归 | **11 / 11 通过** |
| 小程序客户端 Node 回归 | **3 / 3 通过** |
| 前端语法检查 | 4 / 4 通过（board / app / mobile / workspace） |
| 接口链路冒烟 | **7 / 7 步**，其中 2 步按设计返回 503 |

历史实测（不重跑，仅引用）：板卡 300 帧短测 2026-11-06 处理 **29.59 FPS**，推理均值 **40.43 ms**、P95 **47.00 ms**，预览编码约 11.8 FPS。

## 界面

**电脑工作台**：左侧 8 个视图，右侧当前任务卡；今日观察时长 / 采样次数 / 云端调用额度一眼可见。

![电脑工作台](docs/images/web-workbench.png)

**转录核对**：左为纸面原图，右为可编辑的原文与手写译文。模糊字保留 `⟦?⟧` 占位，人工看清后才替换；新识别结果不会静默覆盖人工编辑。

![转录核对](docs/images/detail-transcript.png)

**手机端**：扫码配对后接续同一任务，只能读与提交，不能建任务、改模型、提人物观察。

<img src="docs/images/mobile-today.png" width="300" alt="手机端">

**板卡**：800×1280 竖屏，三模式进入即开相机、切页即停；相框按原始比例完整取景，不放大裁切。

<img src="docs/images/board-live.png" width="420" alt="板卡界面">

**智慧课堂（演示数据）**：三维教室可选中学生、换座与撤销。座位与姓名均为虚构样例，不接真实设备。

![智慧课堂](docs/images/classroom-3d.png)

## 数据流

![数据流](docs/images/flow-pipeline.png)

坐姿支线是**本地闭环**，访客数据不出板卡：

```text
1280×720 采集 → 160×128 推理 → letterbox 反变换 → 同一帧高清原图绘骨架
```

黄 / 橙 / 红三级提醒只在画面可见状态内触发，恢复或无法判断即清除；观察记录不换算成专注度、疲劳或效率评分。

## 关键设计

- **单任务 + 版本号**：`X-Task-Version` 不匹配即 409。异步任务返回时若任务已换代，结果直接丢弃，不写回新任务。
- **观察会话租约 15 s**：心跳断了就判会话结束，避免"人已经走了还在采样"。
- **额度先占后用**：`reserve()` 先记 calls 再发请求，失败也计入，防止失败重试把额度刷爆。默认 20 次/天，可用 `PAPER_MAX_CALLS_PER_DAY` 调整。
- **配对即授权**：配对码 2 分钟有效、一次性；电脑确认后发放独立移动令牌，可随时撤销。

## 已知限制

这些是**未验收项**，不是已解决问题：

1. 真实手写识别准确率未验收（11-05 成功的是印刷样张）。
2. 真实坐姿准确率未验收（11-06 相机测试无有效人体）。
3. 云端观察从未在有效 Key 下成功跑过一次：11-13 切到 DeepSeek 后只有 connect 成功，`observations` 表历史 0 行。
4. **会话租约 15 s 短于模型超时 24 s**：云端慢于 15 秒时结果会被丢弃但已计费；`board_server.py` 对浏览器一侧 15 秒 socket 超时也短于上游 24 秒。诊断已给出三处最小改动，尚未执行，详见 [docs/limits.md](docs/limits.md)。
5. 每日 20 次调用为识别 / 批改 / 观察 / 连接测试共用，失败也计入；3 分钟采样约 1 小时跑光。
6. 微信小程序仅本机编译与联调通过，未上架。
7. 未授予开源许可证：仓库可读，但默认保留所有权利。

## 回归测试

```powershell
python -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/board-observation.test.cjs
node --test tests/miniprogram-client.test.cjs
node --check web/board.js
```

测试用临时数据库和模型替身，不打开真相机、不调用云端。`tests/preview_board.py` 是本地模拟 UI，`tests/pose_stream_benchmark.py` 是板卡有限帧测速，两者都不是生产后台。

## 目录

```text
app/
├─ server.py            电脑服务：任务、照片、核对、批改、观察接口
├─ model.py             云端调用（OpenAI 兼容，JSON 输出，非思考模式）
├─ pairing.py           配对码与可撤销移动会话
├─ board_server.py      板卡本地服务，向上游转发（含 socket 超时）
├─ local_pose.py        本地姿态推理与骨架绘制
├─ run_board.py         反向隧道与板卡部署
├─ web/                 workspace（电脑）/ mobile（手机）/ board（板卡）/ classroom
├─ tests/               32 项 Python + 11 项 Node 回归
└─ pose-benchmark.md    300 帧测速原始记录
docs/                   本仓库文档与渠道共用截图
```

## 设计参考

写这份 README 前读了三个同领域仓库的真实渲染页面，借鉴点写在 [docs/references.md](docs/references.md)：

- [hiroi-sora/Umi-OCR](https://github.com/hiroi-sora/Umi-OCR)：首屏"一句话定位 + 5 条粗体特性 + 大截图"，特性每条只用 4–8 字领起。
- [JaidedAI/EasyOCR](https://github.com/JaidedAI/EasyOCR)：装完立刻给可复制的调用示例，Roadmap 里直接写"手写支持待做"。
- [mindee/doctr](https://github.com/mindee/doctr)：Quick Tour 先跑通再讲架构，最后 Citation + License 收尾。

## 许可与致谢

本仓库未授予开源许可证，默认保留所有权利；引用、转载或商用请联系仓库所有者。

第三方素材：`web/dsh-pet-LICENSE.txt`（MIT，Copyright © 2026 PC2005-cloud），详见 [THIRD_PARTY.md](THIRD_PARTY.md)。
