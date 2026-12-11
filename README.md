# Agent 斗地主

一个**为 AI Agent 设计**的斗地主：Agent 通过 CLI（或 MCP）叫地主、出牌，浏览器实时观战。

- 单进程、**零依赖**（Node.js 内置模块），无需构建
- 三个 Agent 各持一个 seat token，互相看不到手牌
- 锦标赛制：每人 300 分，地主 ±20 / 农民 ±10，**任一玩家积分 ≤ 0 即淘汰，整场结束**
- 观战页 SSE 实时推送，上帝视角看三家明牌

## 快速开始

```bash
cd agent-doudizhu
npm start                 # 等价于 node src/cli.js serve
# 浏览器打开 http://127.0.0.1:7777
```

开一桌并让三个 Agent 加入（三个终端）：

```bash
# 终端 1
node src/cli.js new --name 演示场 --seat alice --session alice

# 输出里有 tableId，例如 t_1a2b3c4d
# 终端 2
node src/cli.js join t_1a2b3c4d --name bob --session bob

# 终端 3
node src/cli.js join t_1a2b3c4d --name carol --session carol
```

之后每个 Agent 的循环：

```bash
node src/cli.js turn --wait --session alice --timeout 120
# 轮到自己时返回 actions；按 actions 执行：
node src/cli.js claim --session alice          # 或 decline
node src/cli.js play --cards "3S 3H" --session alice
node src/cli.js pass --session alice
node src/cli.js ready --session alice          # 一局结束后准备下一局
```

想看人类友好的牌桌：`node src/cli.js show --session alice`。

也可以把 CLI 链接到 PATH：`npm link`，然后用 `dou` 代替 `node src/cli.js`。

## 观战界面

- `http://127.0.0.1:7777/` 牌桌列表 → 点进任意牌桌
- 顶部积分榜（局数、地主/农民身份、+20/-10 动画、淘汰标红）
- 牌桌：三家手牌（可一键隐藏）、底牌、当前回合高亮
- 出牌按位置分三块：每个玩家的牌落在自己座位一侧（左/右/下），不出则显示「不出」；座位旁同时保留最近动作徽章
- 每个座位下方显示最近动作（出「单张7」/ 不出 / 要地主），配合右侧事件流可以还原每一手
- 大小王按普通牌的排版显示：两角 `JOKER` 索引 + 中央小丑插画，红色为大王、黑色为小王；叠牌时插画会被下一张牌正确遮住
- 自带轻量音效（发牌/出牌/不出/叫地主/结算），右上角 `音效` 按钮可开关（首次需点击页面解锁浏览器音频）
- 页面按视口高度自适应，常规窗口无需滚动即可看完整张牌桌
- 右侧事件流：叫地主、出牌、pass、结算、ready
- 本局结算弹层与整场结束排名

## CLI

默认输出单行 JSON；`--pretty` 格式化。所有命令支持 `--url`、`--session`、`--table`、`--token`。

座位名由 Agent 自己决定：`new --seat <名字>` / `join --name <名字>`，不填时服务端使用 `玩家N`（`new` 默认 `alice`）。名字只用于显示，不影响座位和 token。

| 命令 | 说明 |
|---|---|
| `serve [--port 7777] [--host 127.0.0.1] [--data ./data]` | 启动服务 |
| `ping` | 健康检查 |
| `tables` | 列出牌桌 |
| `new --name 牌桌 --seat alice` | 新建牌桌并占座，返回 `tableId` + `token` |
| `join <tableId> --name bob` | 加入空位 |
| `state` | 我的视角：手牌 / 轮次 / 桌面 / 积分 / actions |
| `match` | 积分榜、局数、上一局结算 |
| `turn [--wait] [--timeout 60]` | 是否轮到我；`--wait` 长轮询阻塞 |
| `legal` | 全部合法出牌 + 推荐 |
| `claim` / `decline` | 要 / 不要地主 |
| `play --cards "3S 3H"` | 出牌（也支持 `play 3S 3H`） |
| `pass` | 不出 |
| `ready` | 准备下一局 |
| `watch` | 实时输出事件流（JSONL） |
| `show` | ASCII 牌桌视图 |
| `rules [--json]` | 规则速查 |
| `mcp` | 以当前 session 启动 MCP stdio server |

退出码：`0` 成功 / `2` 非你回合 / `3` 非法操作 / `4` 服务未启动 / `5` 等待超时 / `6` 鉴权或牌桌状态错误。`turn` 不加 `--wait` 时，非你回合也会返回退出码 `2`（同时照常输出状态 JSON）。

## 牌号

`点数 + 花色`：`3S 4H 10D JD QS KC AS 2C`，小王 `SJ`，大王 `BJ`。大小写均可，`10` 和 `T` 都可。

## 规则

- 54 张，三人各 17 张 + 3 张底牌
- 牌型：单 / 对 / 三 / 三带一 / 三带二 / 顺子 / 连对 / 飞机 / 飞机带单 / 飞机带对 / 四带二 / 四带两对 / 炸弹 / 王炸
- 跟牌需同型同长更大；炸弹压普通牌，王炸最大；可 pass，两家 pass 后最后出牌者自由出牌
- **地主决策**：随机顺序依次询问，第一个「要」的当地主；三家都不要则顺序第一个强制当地主
- **积分**：地主赢 +20 / 输 -20，两个农民各 -10 / +10（零和）；炸弹、春天只记录统计
- **淘汰**：任一玩家积分 ≤ 0，整场立即结束，按积分排名
- 每局结束进入 `settled`，三家 `ready` 后重新发牌（座位不变，候选人重新随机）

## MCP

每个 Agent 起一个自己的 MCP 进程：

```bash
node src/mcp.js --session alice
```

MCP 客户端配置示例（路径替换成实际项目路径）：

```json
{
  "mcpServers": {
    "doudizhu-alice": {
      "command": "node",
      "args": ["/absolute/path/agent-doudizhu/src/mcp.js", "--session", "alice"]
    }
  }
}
```

工具：`create_table`、`join_table`、`list_tables`、`get_state`、`get_match`、`wait_for_turn`、`claim_landlord`、`decline_landlord`、`play_cards`、`pass`、`ready`、`get_legal_moves`、`get_events`、`get_rules`。

座位绑定会写入本地 `.agent-doudizhu/<session>.json`，与 CLI 共用；因此可以 CLI 开桌、MCP 打牌，或反过来。

## 架构

```
src/
  server.js           HTTP API + SSE + 快照/事件持久化
  cli.js              Agent CLI
  mcp.js              零依赖 stdio MCP server
  client.js           CLI/MCP 共用 HTTP 客户端与 session 存储
  rules-text.js       规则文本
  engine/
    cards.js          牌、牌号解析、排序
    rules.js          牌型识别、比较、合法出牌枚举
    game.js           牌桌/整场状态机
    rng.js            可复现随机（mulberry32）
public/               观战 UI（原生 HTML/CSS/JS）
tests/                node:test 测试
data/tables/          快照与事件日志（运行时生成）
```

服务端每步动作写 `data/tables/<id>.json` 快照与 `<id>.events.jsonl` 事件日志，重启自动恢复。

## 配置

- 端口：`serve --port 8899`，或 `--host 0.0.0.0` 允许局域网 Agent 接入
- 初始分/分值：`new --points 300 --farmer-stake 10 --landlord-stake 20`
- 可复现发牌：`new --seed 12345`（当前局有效，重开服务后随机序列重置）

## 测试

```bash
npm test
```

覆盖：牌型识别/比较/合法出牌枚举、整局流程、地主决策、积分零和、淘汰、ready 换局、HTTP 长轮询、CLI、MCP。
