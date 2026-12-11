# 中国有宝石（GemTrader）

一款国风宝石收集策略桌游（2–4 人），以及一个从零开始、自我对弈训练出来的桌游 AI。规则与桌游《Splendor》（璀璨宝石）的基础版相同，这是一个非官方的同人研究项目。

**[在线试玩](https://andywang1024.github.io/gemtrader/)**：打开就能玩，AI 在你的浏览器里运行，第一次加载要下载约 15 MB 的网络权重。

> **English summary.** An unofficial fan implementation of the base rules of the board game
> Splendor (2–4 players), with original Chinese-ink-style art and names, and an AlphaZero-style AI: information-set MCTS guided by a policy/value network, trained from scratch
> by self-play (first in TypeScript on the CPU, then with a Rust engine and batched GPU inference,
> about 1.9 million self-play games for the current 3/4-player network). The full code, trained
> weights, training scripts and the training diaries are published here for study and research.
> **Non-commercial use only** (see [License](#许可证)).

这个仓库公开了游戏本体、训练好的网络权重、全部训练代码，以及每个阶段的训练日志和分析报告。可以拿来学习、研究、二次开发，**但不能商用**。

## 有什么

- **游戏本体**：完整规则引擎（`packages/engine`），国风界面（`packages/viewer`，Svelte 5），可以打包成一个 HTML 文件，双击就能玩。
- **四档 AI**：弱 / 中 / 强 / 大师。大师每步做 400 次 MCTS 模拟，其余三档用同一个网络按不同温度直接采样。
- **军师**：对局中实时显示胜率，推荐走法，给每一步打分（妙手 / 好棋 / 欠佳 / 失误）。
- **赛后复盘**：用 AI 逐步回看整局，找出亏得最多的几步。
- **联机**（`packages/server`）：WebSocket 房间、断线重连、AI 托管、观战、天梯、对局记录导出。
- **训练全过程**（`training/`、`engine-rs/`）：从启发式冷启动，到 GPU 自我对弈，每个阶段的脚本、日志和结论都在。

## AI 是怎么练出来的

| 阶段 | 做法                                                                                                                           | 记录                             |
| ---- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| 1–4  | TypeScript 自我对弈 + PyTorch 训练，CPU 跑对弈，每轮约 35 分钟，每分钟约 67 局                                                 | `training/学习日志*.md`          |
| 提速 | 规则模拟、MCTS、特征编码移植到 Rust（`engine-rs`），网络推理改成 GPU 批量计算；和 TS 版逐条记录对齐（`training/parity_rs.py`） | `training/训练提速与变强方案.md` |
| r1   | 3/4 人局主网络，约 190 万局自我对弈；4 人局 1 对 3 打上一代冠军，胜率 86%（均势 25%）                                          | `training/analysis/r1-v1000/`    |
| r2p  | 从 r1 出发，只练 2 人局；对 r1 胜率约 80%                                                                                      | —                                |
| 攻略 | 用冠军 AI 做“禁用实验”和决策统计，反推出人类可用的打法                                                                         | `training/心法初稿.md`           |

几个比较有意思的发现：

- 最早的瓶颈不是算力不够，而是 GPU 每 35 分钟只工作 3 秒：网络前向在 JS 里逐个样本计算，占了 94% 的时间。改成 Rust + GPU 批量推理以后，自我对弈从每分钟约 67 局提到 4000–6000 局。
- MCTS 的探索常数 `c_puct` 从 1.4 调到 0.4，直接对打胜率 34.6% 比 25%。
- 训练中途发现卡牌数据有一半费用录错了，之前的结论全部作废，重新训练。日志里保留了这段经历。

还能继续变强：比如把 MLP 换成 Transformer、加终局求解器、提高 2 人局的搜索量。从 MLP 一路做到 Transformer 的完整记录，会放在我之后开源的伯明翰 AI 项目里。

## 制作方式

这个项目的代码全部由 [Claude Code](https://claude.com/claude-code) 编写，卡牌、贵人和头像的美术全部由 OpenAI Codex 生成。我负责设计、决策、测试和指挥训练。

## 快速开始

需要 Node.js 24 以上、pnpm 11（可以用 `corepack enable` 启用）。

```bash
pnpm install
pnpm dev          # 打开 http://localhost:5173，本机对 AI
pnpm standalone   # 打包成单文件：packages/viewer/dist-standalone/中国有宝石.html
pnpm check        # 格式、lint、类型检查、测试、构建
```

开发页面支持参数 `?players=2..4&seed=<字符串>`。

联机服务：

```bash
pnpm online       # 构建引擎、联机前端和服务器，在 :8787 启动
```

## 目录

```
packages/engine    规则引擎、AI（MCTS + 网络）、军师、测试；权重在 src/bot/weights.ts（3/4 人）和 weights2p.ts（2 人）
packages/viewer    浏览器界面（Svelte 5 + Vite），开发页、单文件版、联机前端
packages/server    联机服务器（ws + node:sqlite），AI 座位跑在 worker 线程
engine-rs          Rust 版规则模拟 + MCTS + 特征，供 GPU 训练使用（cdylib）
training           训练、评测、分析脚本（Python + PyTorch），以及各阶段的训练日志
ops                本机运行联机服务的脚本
```

## 自己训练

```bash
python -m venv training/.venv
training/.venv/Scripts/python -m pip install torch --index-url https://download.pytorch.org/whl/cu128   # Linux/macOS: training/.venv/bin/python
training/.venv/Scripts/python -m pip install numpy
cd engine-rs && cargo build --release && cd ..   # 生成 Rust 动态库；gtrs.py 会自动找到
```

- GPU 训练（当前做法）：`training/start2.ps1 -Run <输出目录> [-Python <python.exe>]` 在后台启动 `run2.py`（自我对弈 + 训练 + 定期评测，可以断点续跑），`training/stop2.ps1 -Run <输出目录>` 让它停下。也可以直接运行 `python training/run2.py --run <目录> --init <起点权重>`。
- 早期的纯 TS 流程：`training/loop.py`，需要先 `cd packages/engine && npx tsc -p tsconfig.tools.json`。
- 导出权重到游戏：`python training/export_weights.py <检查点.pt> [2p]`。
- 对战评测：`node packages/engine/dist-tools/tools/arena.js <人数> <局数> <botA> <botB>`（`random`、`greedy`、`mcts-h:<模拟数>`、`mcts-nn:<模拟数>:<weights.json>`、`level:<档位>`）。

## 规则要点

- 90 张发展卡（1/2/3 级 40/30/20 张）、10 位贵人；2/3/4 人局每色宝石 4/5/7 个，黄金 5 个。
- 每回合只做一件事：拿 3 个不同颜色的宝石；拿 2 个同色宝石（该色至少剩 4 个）；保留 1 张卡（明牌或盲抽，有黄金就拿 1 个，最多保留 3 张）；买 1 张卡。
- 手上宝石上限 10 个，超出的部分要在同一步里退回。
- 行动后满足条件的贵人自动来访；同时满足多位时由玩家选择。
- 一个玩家完全没有合法动作时自动跳过；所有人都动不了时游戏结束。
- 有人达到 15 分后打完这一轮；分高者胜，同分时买卡少者胜。
- 所有洗牌都由种子决定，种子加走法记录可以完整复现一局。
- 隐藏信息：牌堆永远对玩家不可见；从桌面保留的卡对所有人公开，盲抽保留的卡只有自己能看到。AI 每次模拟都会重新洗一遍它看不到的牌，不偷看任何隐藏信息。

规则和卡牌、贵人的数值与《Splendor》基础版相同，属于功能性的游戏规则数据；卡牌、贵人、宝石的名字和美术都是本项目原创的。Splendor 是 Space Cowboys / Asmodee 的商标，本项目是非官方的同人作品，与出版商无关，也未获其认可。如果权利人对本项目有任何异议，请提 issue，我会第一时间处理。引擎对外的接口（`packages/engine/wrapper.ts`）兼容 boardgamers.space 的 Engine API。

## 许可证

- **代码**（源代码、脚本、配置）：[PolyForm Noncommercial 1.0.0](LICENSE.md)。
- **美术、网络权重、训练日志和分析数据**（`packages/viewer/public/art/`、`packages/engine/src/bot/weights*.ts`、`training/` 下的 `.md`、`.out`、`analysis/`）：[CC BY-NC 4.0](LICENSE-ASSETS.txt)。

简单说：个人学习、研究、教学、非营利使用都可以，转载和二次开发请注明出处；**任何商业用途都不可以**（包括上架收费、内购、广告变现、把 AI 或权重用于商业产品）。本项目不提供商业授权。

严格来说，这不是 OSI 定义的“开源”，而是“源码公开、非商用”。

Copyright © 2026 andywang1024
