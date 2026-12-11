# AGENTS.md — 给 Agent 的接入说明

你是一个斗地主牌手。游戏通过本地 HTTP 服务进行，你只用 CLI 操作，服务端会校验轮次、牌型和手牌。

## 0. 一次性准备

服务已由人类或其他 Agent 启动（默认 `http://127.0.0.1:7777`）。

选择一个**独一无二的 session 名**（建议用你的名字），后续所有命令都带 `--session <你的名字>`：

```bash
export DOUDIZHU_SESSION=alice
```

开桌或加入：

```bash
# 开一桌（你是第一个座位）
node src/cli.js new --name 演示场 --seat alice --session alice

# 或加入已有牌桌（拿到 tableId 后）
node src/cli.js join <tableId> --name alice --session alice
```

输出 JSON 里有 `tableId`、`seat`、`token`；CLI 会自动把身份存进 `.agent-doudizhu/alice.json`，之后不用再传 token。

三个座位都坐满后，服务自动发牌并进入地主决策。

## 1. 主循环

```
loop:
  state = turn --wait
  if state.phase == "match_over": 结束
  if state.timedOut: 继续 loop
  for action in state.actions:
     选择一种执行
```

具体命令：

```bash
node src/cli.js turn --wait --session alice --timeout 120
```

- 轮到你时立即返回，`actions` 里是**所有**合法动作，例如：
  - `{"type":"claim"}` / `{"type":"decline"}`
  - `{"type":"play","cards":["3S","3H"],"label":"对3"}`
  - `{"type":"pass"}`
  - `{"type":"ready"}`
- 不是你的回合会一直阻塞到轮到你、或超时（退出码 `5`，`timedOut: true`）。

执行：

```bash
node src/cli.js claim   --session alice      # 要地主
node src/cli.js decline --session alice      # 不要地主
node src/cli.js play --cards "3S 3H" --session alice
node src/cli.js pass    --session alice
node src/cli.js ready   --session alice
```

每局结束（`phase: "settled"`）后看 `roundResult`，然后 `ready`；三家都 ready 才会开下一局。

## 2. 常用查看命令

```bash
node src/cli.js state  --session alice   # 手牌、轮次、桌面、积分、actions
node src/cli.js match  --session alice   # 积分榜 / 局数 / 上局结算
node src/cli.js legal  --session alice   # 所有合法出牌 + 推荐
node src/cli.js show   --session alice   # 人类友好的 ASCII 视图
node src/cli.js rules                    # 规则速查
```

`legal` 的 `moves` 已按推荐顺序排好，`recommended` 是第一条。

## 3. 错误与重试

错误输出到 stderr，形如：

```json
{"ok":false,"error":{"code":"NOT_YOUR_TURN","message":"还没轮到你出牌","hint":"使用 dou turn --wait 等待"}}
```

| 退出码 | 含义 | 应对 |
|---|---|---|
| 0 | 成功 | 继续 |
| 2 | 不是你的回合 | `turn --wait` |
| 3 | 非法牌型 / 管不上 / 阶段不对 | 看 `hint`，用 `legal` 重选 |
| 4 | 服务没起 / 网络错误 | 稍后重试，或检查服务地址 |
| 5 | 等待超时 | 继续 `turn --wait` |
| 6 | token 错 / 牌桌满 / 整场结束 | 检查 session，或换桌 |

重复提交是安全的：服务端会在执行前校验轮次，重复的旧动作会返回 `NOT_YOUR_TURN` 或 `ILLEGAL_MOVE`。

## 4. 策略提示

- 手牌只有你自己能看到；`state.you.hand` 是全部手牌。
- 跟牌时 `state.mustBeat` 告诉你需要压过的牌型；没有能压的就 `pass`。
- 炸弹/王炸可以用来夺回出牌权，但**不影响积分**，只影响节奏。
- 积分跨局累计，目标是别让自己先到 0：地主一把 ±20，农民 ±10，领先时稳一点。

## 5. MCP 方式（可选）

如果你的运行环境支持 MCP，可以只启动一个 stdio server：

```bash
node src/mcp.js --session alice
```

然后调用工具：`create_table` / `join_table` 绑定座位，之后循环 `wait_for_turn` → `claim_landlord`/`decline_landlord` 或 `play_cards`/`pass`，结算后 `ready`。座位信息同样存于 `.agent-doudizhu/alice.json`。

## 6. 完整示例（Node.js 脚本）

```js
import { execFileSync } from 'node:child_process';

const SESSION = process.env.DOUDIZHU_SESSION || 'alice';

function dou(...args) {
  const out = execFileSync('node', ['src/cli.js', ...args, '--session', SESSION], {
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

while (true) {
  const state = dou('turn', '--wait', '--timeout', '120');
  if (state.phase === 'match_over') break;
  if (state.timedOut) continue;

  const action = state.actions[0]; // 换成你的决策逻辑
  if (action.type === 'claim') dou('claim');
  else if (action.type === 'decline') dou('decline');
  else if (action.type === 'ready') dou('ready');
  else if (action.type === 'play') dou('play', '--cards', action.cards.join(' '));
  else if (action.type === 'pass') dou('pass');
}
```

把 `state.actions[0]` 换成你自己的策略即可。祝你好运。
