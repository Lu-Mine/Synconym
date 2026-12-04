# 极速闪电 · 实现方案

本文把 `Agents/MODES_DESIGN.md` §四（极速闪电 / Blitz）的设计意图，细化成可以直接照着写代码、写测试的实施方案。玩法方向以设计文档与 §4.4 的收敛口径为准；本文补的是它没写死、但落地必须有唯一答案的部分：阶段推进、草稿同步、消息可见性、限流、数据库字段与逐文件改动点。

> 行号会漂移，落地时以文中给出的符号名（函数名、消息类型、DOM 选择器）为准。

---

## 一、规则收敛

### 1.1 人数与房间

| 项 | 取值 | 说明 |
| :--- | :--- | :--- |
| 开局人数 | 固定 2 人 | `BLITZ_LIMITS = { minPlayers: 2, maxPlayers: 2 }`，少于 2 人 `start` 报「需要 2 人才能开始」 |
| 容量 | `MODE_CAPACITY.blitz = 2` | 第 3 人 `joinRoom` 直接报「房间已满」；`/api/rooms` 与 `/api/playing` 同口径 |
| 轮次上限 | `BLITZ_MAX_ROUNDS = 12` | 不是可调设置，`validateSettings` 无条件写回 12 |
| 禁止重复词 | 强制 `false` | 闪电局 8 秒内没法挑词，禁重复只会制造空轮 |
| 主题 | 强制 `themeId = null` | 不继承主题模式；`updateSettings` 同样被规则层重写 |
| 房间密码 | 复用公共实现 | 6 位数字，留空即无密码；加入流程与经典房间一致 |
| 中途加入 | 不允许 | 沿用「仅 lobby 可加入」；开局后断线走 90 秒保位重连 |

规则层的落点：`server/rules.js` 的 `validateSettings`——`isBlitz` 分支只校验公共字段（时限、密码），把 `maxRounds` / `banRepeat` / `themeId` 覆写成常量。

### 1.2 阶段与时长

| 阶段 | 常量 | 时长 | 内容 |
| :--- | :--- | :--- | :--- |
| `countdown` | 复用 | 5 秒 | 像素倒计时前导，交代节奏与上限 |
| `bzPlay` | `BLITZ_PLAY_SECONDS = 8` | 8 秒 | 双方同时写词，边打边存 |
| `bzReveal` | `BLITZ_REVEAL_SECONDS = 3` | 3 秒 | 揭晓本轮词；未相遇 3 秒后自动进下一轮 |
| `result` / `rematch` | 复用 | 40 秒 | 成绩条 + 逐轮回顾 + 重赛分流 |

`BLITZ_TIMINGS` 把两个时长同时导给测试与 mock 面板，避免出现第二份魔法数。

倒计时 5 秒是唯一"人工"停顿：它给了双方看清对局节奏的时间，但不计入 `durationMs`。

### 1.3 输入与草稿同步

零操作的核心是：**没有提交动作，输入本身就是状态**。

- 客户端 `public/app.js` 的 `sendTyping`：输入事件里合流，`bzPlay` 每 150ms 发一次（下限 105ms），临近截止（剩余 ≤ 500ms）补发一次最终值。经典模式仍是 320ms / 305ms，两档互不影响。
- 服务端 `server/rooms.js` 的 `typing` 处理：`bzPlay` 与 `writing` 共用一条通道，`bzPlay` 的节流阈值是 `BLITZ_TYPING_INTERVAL_MS = 100`，过密直接抛「操作太频繁」，静默失败由前端吞掉。
- 清洗沿用 `cleanWord`（1–12 个汉字 / 字母 / 数字），非法字符不进草稿；不用 `maxlength`，避免浏览器原生截断吃掉输入法候选。
- `bzPlay` 期间 `submitWord` 一律拒绝（「当前不能提交」）：既然没有提交，也就不存在"交早了"或"忘了交"。
- 服务端把 `typing` 写进 `player.draft`，但**广播出去的状态里没有草稿内容**：其他玩家只看到 `typing: true/false`。`words` / `marks` / `wordKeys` 在 `bzPlay` 与 `lobby` 一律为 `null`，杜绝抢跑偷看。

### 1.4 判定

- 归一化复用 `normalizeWord`（繁简、全半角、大小写、空白），**完全相等**才相遇；不做包含、不做近义。
- 一方空词记 `[未提交]`（mark `empty`）；词不合法记 `[非法答案]`（mark `invalid`）；双方都空不构成相遇（`activeUids.every(mark === 'none')` 不成立）。
- 名单取开局快照 `room.matchPlayers`：中途离开的玩家按掉线补齐，当轮记 `[未提交]`，避免出现"没有对手的相遇"。
- 不禁止重复词。
- 判定是纯函数 `evaluateBlitzRound(round, participants)`，返回 `{ matched, record: { n, words, marks, outcome } }`，`outcome` 为 `exact` / `miss`。

### 1.5 评级与断电

| 档位 | 条件 | 文案 |
| :--- | :--- | :--- |
| S | ≤ 3 轮 | S 级 · 心灵感应 |
| A | ≤ 5 轮 | A 级 · 默契闪现 |
| B | ≤ 8 轮 | B 级 · 渐入佳境 |
| C | ≤ 12 轮 | C 级 · 终成正果 |
| D | 打满 12 轮仍未相遇 | 极速断电 |

- 只看轮数，不看耗时：8 + 3 秒由服务端硬控，轮数已唯一决定耗时；再拿耗时设门槛只会被掉线重连喂出假成绩。
- 断电是独立分支 `blackoutBlitz`：`outcome = 'none'`、`grade = D`、`blackout = true`，与"打满但相遇"（不存在的组合）以及"中途中断"（不落库）都区分开。
- `durationMs = 结算时刻 − blitzStartedAt`，`blitzStartedAt` 在第一轮 `bzPlay` 时写入，所以不含开局倒计时。
- 结算数据写进**最后一轮**的 `modeDetails`：`{ durationMs, grade, label, rounds, blackout?, blitzStartedAt }`。

### 1.6 结束与异常

| 情况 | 处理 |
| :--- | :--- |
| 揭晓时相遇 | 立即 `finishBlitz` → `settle`，跳过 `bzReveal` 的 3 秒 |
| 未相遇 | 进 `bzReveal` 3 秒；到期后若 `round < 12` 开下一轮 |
| 打满 12 轮仍未相遇 | `blackoutBlitz` 断电结算，落库 `outcome = 'none'` |
| 一方掉线 | 90 秒内保位；**计时不暂停**，当轮记 `[未提交]`；掉线者本轮不算"在线" |
| 掉线超时或主动退出 | 只剩一位玩家即 `interrupted`，本局不落库 |
| 重赛 | 全员在线且都选重赛直接开下一局，`room.blitz` 重置；有人选回房间则清理 `room.blitz` |

---

## 二、状态机

```
lobby ──start(2 人)──► countdown ──5s──► bzPlay ──8s──► bzReveal ──3s──► bzPlay ──┐
                                            │                          （未满 12 轮）
                                            │ 双方归一化一致
                                            └──────────────► settle ──► result ──► rematch / lobby
                                                             ▲
                                            bzReveal 到期且 round ≥ 12
                                                             │
                                                      blackoutBlitz ──► settle（outcome = none）
```

实现落点：`server/rooms.js` 的 `advanceDeadline`——`countdown` 分支调 `startBlitzRound`，`bzPlay` 分支调 `revealBlitz`，`bzReveal` 分支判断 `round >= BLITZ_MAX_ROUNDS` 后走 `blackoutBlitz` 或 `startBlitzRound`。

`startBlitzRound` 每次重置：`player.draft = ''`、`ready = false`、删除 `submittedWord` / `vote` / `breakVote`，`room.round += 1`，`currentRecord = null`，然后 `setPhase(room, 'bzPlay', 8)`。

---

## 三、协议与可见性

### 3.1 客户端 → 服务端

| 消息 | 生效阶段 | 限制 | 失败表现 |
| :--- | :--- | :--- | :--- |
| `createRoom { mode: 'blitz' }` | lobby | 公共校验 + 常量覆写 | 抛错回 `error` |
| `updateSettings` | lobby | 同样被覆写为 2 人 / 12 轮 / 禁重复 false | 静默修正，不报错 |
| `typing { word }` | `bzPlay` / `writing` | `bzPlay` 100ms 节流；`cleanWord` 清洗 | 「操作太频繁」 |
| `draft { text }` | `bzPlay` | 与 `typing` 同义，供 mock 与调试面板使用 | 同上 |
| `submitWord` | 经典 `writing` | `bzPlay` 下拒绝 | 「当前不能提交」 |
| `start` | lobby | 满 2 人且全员准备 | 「需要 2 人才能开始」 |
| `rematch` / `leaveRoom` | `result` / `rematch` | 复用公共逻辑 | — |

### 3.2 服务端 → 客户端

房间状态里的 `room.blitz`：

```js
{
  blitzStartedAt: 1765012345678,  // 第一轮写词开始；countdown 期间为 null
  writeSeconds: 8,
  revealSeconds: 3,
  maxRounds: 12,
  durationMs: 27340,              // 结算前为 null
  grade: { tier: 'S', label: 'S 级 · 心灵感应' },  // 结算前为 null
  blackout: false
}
```

可见性约束：

- `bzPlay` 期间不广播 `words` / `marks` / `wordKeys`，草稿不出服务端。
- `bzReveal` 期间才把 `currentRecord.words` / `marks` 广播出去。
- 结算后 `room.outcome` 为 `exact`（相遇）或 `none`（断电），`history` 已含全部轮次。

---

## 四、数据结构与数据库

### 4.1 每轮记录

```js
{ n: 4, words: { U1: '潮汐', U2: '潮汐' }, marks: { U1: 'none', U2: 'none' }, outcome: 'exact' }
```

`marks` 取值：`none`（合法词）、`empty`（未提交）、`invalid`（非法答案）。没有 `votes` / `voteChoices` / `breakVote` 字段。

### 4.2 落库字段

复用现有 `matches` / `match_rounds` 结构，不新增表：

- `matches.max_rounds = 12`、`total_rounds = 实际消耗轮数`、`converged_round = 相遇轮`、`outcome = 'exact' | 'none'`。
- `match_rounds.mode_details_json` 只写在最后一轮，内容见 §1.5。
- 注销身份时，该玩家在各轮的 `words` / `marks` 置 `null`，`modeDetails` 与评级保留。

### 4.3 读取

`server/db.js` 的 `blitzSummary(match, details)`：

- 非 blitz 返回 `null`，档案列表里就不会出现 `blitz` 键。
- 未知档位回退：先取 `details.grade`，再按 `totalRounds` 用 `blitzGrade` 回算；仍无则 `null`。
- `durationMs` / `blitzStartedAt` 非数字时为 `null`；`blackout = tier === 'D'`。

列表（`listMatchesFor`）与详情（`getMatch`）都走同一个 `viewOf` / `withBlitz` 包装，字段口径一致。

---

## 五、逐文件改动点

| 文件 | 改动 |
| :--- | :--- |
| `server/blitz.js` | 新增。`BLITZ_LIMITS` / `BLITZ_PHASES` / 时长常量 / `BLITZ_GRADES` / `BLITZ_BLACKOUT` / `blitzGrade` / `blitzDurationMs` / `evaluateBlitzRound` |
| `server/rules.js` | `MODE_CAPACITY.blitz = 2`、`BLITZ_MAX_ROUNDS`、`validateSettings` 的 `isBlitz` 分支 |
| `server/rooms.js` | `startBlitz` / `startBlitzRound` / `revealBlitz` / `finishBlitz` / `blackoutBlitz`；`advanceDeadline` 的三个分支；`typing`/`draft` 的 100ms 节流；`submitWord` 拒绝；快照里的 `room.blitz` 与 `bzPlay` 可见性；重赛重置键；`withBlitz` |
| `server/db.js` | 引入 `blitzSummary`，列表/详情包装与 `match_rounds.mode_details_json` 读写 |
| `server/mock.js` | 阶段推进与 `shift` 里的 `blitzStartedAt`；暂停时冻结写词计时 |
| `server/mock-history.js` | 种一局 blitz 记录，供 mock 档案与详情演示 |
| `public/render.js` | `blitzMarkup`（`bzPlay` / `bzReveal`）、`blitzWordCardMarkup`、`blitzStatusMarkup`、`blitzResultMarkup` / `blitzResultBoardMarkup` / `blitzReviewMarkup` / `blitzReviewBlock`、`resolveBlitzGrade` / `resolveBlitzDurationMs`、档案条评级胶囊、历史详情深色英雄区、`startCountdownMarkup` 的 blitz 前导、`stageProgressMarkup` 的 `BLITZ_STEPS`、`blitzDemoMarkup`、`modeWordmarkMarkup('blitz')` |
| `public/app.js` | `sendTyping` 的 150ms/105ms 档、临近截止补发、`bzPlay` 的进度条 tick（100ms）、`bzPlay` / `bzReveal` 的局部 patch 保焦点、静默拦截 `submitWord`、狂意建房入口 |
| `public/insane.js` | blitz 卡片配置（只读节奏 + 房间密码）、`MODE_DEMOS.blitz` |
| `public/story-motion.js` | `blitz` 演示编排：输入 → 计时条走完 → 切换揭晓面板 |
| `public/countdown.js` | blitz 像素图案与配色、`insanePixelPose` 的 `blitz` 分支 |
| `public/styles.css` | 闪电舞台、计时条、词卡、成绩条、评级徽章、深色详情英雄区、狂意卡片的琥珀色系 |
| `dev/mock.js` | 页面编号 181 `bzPlay` / 182 `bzReveal`；`bzPlay` 下词框切「写入草稿」并发 `typing` |
| `Agents/test/blitz-*.test.js` | 规则、房间、数据库、结算页与 UI 契约 |
| `Agents/test/blitz-e2e.test.js` | 从建房到落档的全流程回归 |

---

## 六、验收与测试

结构测试（`node --test`）覆盖：

- `blitz-rules.test.js`：常量、人数、`validateSettings` 覆写、`evaluateBlitzRound` 的空词/非法词/掉线/归一化。
- `blitz-rooms.test.js`：2 人上限、草稿节流与快照可见性、8 秒到期进揭晓、3 秒自动下一轮、12 轮断电、掉线不暂停、重赛与回房间清理、`/api/playing` 与 `/api/rooms`。
- `blitz-db.test.js`：SQLite 与内存两套实现的对局往返、列表摘要、缺 `modeDetails` 回算、注销后的置空、mock 档案种数据。
- `blitz-result.test.js`：成绩条、断电文案、重赛区、逐轮回顾、档案条徽章、深色详情。
- `blitz-ui.test.js`：狂意页建房入口、阶段步骤条、`bzPlay` / `bzReveal` 结构、客户端节流与保焦点。
- `blitz-e2e.test.js`：访问 → 建房 → 加入 → 倒计时 → 多轮写词揭晓 → 结算 → 重赛 → 落库 → 档案与详情。

人工验收（浏览器实际视口）：

1. 狂意页点「用极速闪电创建房间」，卡片内只应出现一行节奏说明与房间密码。
2. 五秒倒计时显示前导文案与 Blitz 词标，进入写词后计时条从满到空、数字与进度同步。
3. 两端同时敲字，对端只看到「正在输入」，看不到内容；8 秒到点自动揭晓，无任何按钮可点。
4. 写出同一个词立即进结算；写出不同词 3 秒后自动进入下一轮。
5. 连打 12 轮不中直接断电，结算页给 D 档与「极速断电」文案。
6. 390px、1000px 附近断点、1440px 三档检查词卡换行、计时条与成绩条对齐、无横向溢出。
