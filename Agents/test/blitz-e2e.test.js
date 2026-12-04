import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RoomManager, createMemoryDb } from '../../server/rooms.js';
import { createDatabase } from '../../server/db.js';
import { BLITZ_MAX_ROUNDS, BLITZ_PLAY_SECONDS, BLITZ_REVEAL_SECONDS, blitzGrade, evaluateBlitzRound } from '../../server/blitz.js';
import {
  blitzDemoMarkup,
  blitzMarkup,
  canStartRoom,
  matchDetailMarkup,
  profileMatchMarkup,
  qaMarkup,
  resultMarkup,
  resultSummary,
  roomCapacity,
  settingsMarkup,
  stageProgressMarkup,
  startCountdownMarkup
} from '../../public/render.js';
import { insaneMarkup, insanePreviewMarkup } from '../../public/insane.js';

// ─────────────────────────────────────────────────────────────
// 端到端回归：从狂意页的入口一路走到档案与历史详情。
// 单条规则的细节由 blitz-rules / blitz-rooms / blitz-db / blitz-ui 覆盖，
// 这里只验证「玩家真实走完一局时，每一屏与每一份数据都对得上」。
// ─────────────────────────────────────────────────────────────

function client(manager, uid) {
  const connection = manager.connect(uid);
  connection.events = [];
  connection.ws = {
    readyState: 1,
    send(payload) { connection.events.push(JSON.parse(payload)); },
    close() {}
  };
  return connection;
}

function lastState(connection) {
  return [...connection.events].reverse().find((msg) => msg.type === 'state');
}

function tick(t, ms) { t.mock.timers.tick(ms); }

function send(t, manager, connection, message, waitMs = 501) {
  tick(t, waitMs);
  manager.handle(connection, message);
}

function expire(t, manager, room) {
  t.mock.timers.setTime(room.phaseDeadline);
  manager.advanceDeadline(room);
}

const clocked = new WeakSet();
function useClock(t) {
  if (clocked.has(t)) return;
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  clocked.add(t);
}

function setupRoom(t, { db = createMemoryDb(), settings = {} } = {}) {
  useClock(t);
  const manager = new RoomManager({ db });
  const host = client(manager);
  manager.handle(host, { type: 'createRoom', mode: 'blitz', ...settings });
  const room = manager.roomFor(host);
  return { manager, db, host, room };
}

function joinRoom(t, manager, room, { ready = true, password } = {}) {
  const guest = client(manager);
  manager.handle(guest, { type: 'joinRoom', code: room.code, ...(password ? { password } : {}) });
  if (ready) send(t, manager, guest, { type: 'setReady', ready: true });
  return guest;
}

function startToPlay(t, options = {}) {
  const env = setupRoom(t, options);
  const guest = joinRoom(t, env.manager, env.room);
  send(t, env.manager, env.host, { type: 'start' });
  expire(t, env.manager, env.room);
  return { ...env, guest };
}

function typeWord(t, manager, connection, word) {
  send(t, manager, connection, { type: 'typing', word }, 101);
}

function draftOf(room, connection) {
  return room.players.find((player) => player.uid === connection.uid).draft;
}

describe('入口：狂意页 → 建房', () => {
  test('狂意页的极速闪电卡片可建房，卡片里只留节奏说明与房间密码', () => {
    const html = insaneMarkup();
    const card = html.match(/<article class="insane-card insane-card--blitz">[\s\S]*?<\/article>/)[0];
    assert.match(card, /data-action="create-insane-room" data-mode="blitz"/);
    assert.match(card, /data-insane-config="blitz"/);
    assert.match(card, /固定 2 人 · 每轮写 8 秒 · 揭晓 3 秒 · 12 轮未相遇即断电/);
    assert.match(card, /id="insane-password"/);
    // 经典四项设置与狂意专属参数都不该出现在闪电卡片里
    assert.doesNotMatch(card, /data-setting="maxRounds"|data-setting="writeSeconds"|data-setting="describeSeconds"|data-setting="roundsPerPlayer"|data-setting="banRepeat"/);
    assert.doesNotMatch(card, /暂未开放/);
  });

  test('玩法预览与「怎么玩」共用同一份 blitz 演示：写词面板 + 揭晓词卡', () => {
    const preview = insanePreviewMarkup('blitz');
    assert.match(preview, /数据|data-mode="blitz"/);
    assert.match(preview, /class="story-demo blitz-demo"/);
    assert.match(preview, /第 2 \/ 12 轮/);
    assert.match(preview, /data-demo-panel="play"/);
    assert.match(preview, /data-demo-panel="reveal"/);
    assert.match(preview, /边打边存，不用回车。/);
    assert.match(preview, /class="blitz-timer-bar" data-demo-timer/);
    assert.match(preview, /wm-blitz/);
    // 演示只有一块时钟藏在揭晓与输入之间，不再额外叠一个演示数字钟
    assert.doesNotMatch(preview, /demo-clock/);

    const demo = blitzDemoMarkup();
    assert.match(demo, /data-demo="blitz"/);
    assert.match(demo, /data-demo-typed/);
  });

  test('狂意建房携带固定参数：容量 2、固定轮次 12、无主题设置', () => {
    assert.equal(roomCapacity('blitz'), 2);
    assert.match(settingsMarkup({ mode: 'blitz', maxRounds: 12, writeSeconds: 45, prepareSeconds: 30, banRepeat: false }, false), /blitz-rules-note/);
    assert.doesNotMatch(settingsMarkup({ mode: 'blitz', maxRounds: 12, writeSeconds: 45, prepareSeconds: 30, banRepeat: false }, false), /data-segmented="maxRounds"/);
    assert.equal(canStartRoom({
      mode: 'blitz',
      hostUid: 'u1',
      players: [
        { uid: 'u1', name: '甲', seat: 0, connected: true, ready: false },
        { uid: 'u2', name: '乙', seat: 1, connected: true, ready: true }
      ]
    }, 'u1'), true);
  });
});

describe('一局全流程：建房 → 倒计时 → 两轮相遇 → 结算 → 档案', () => {
  test('走完整局，每一屏与落库数据都对得上', (t) => {
    const db = createDatabase(':memory:');
    t.after(() => db.close());
    const { manager, host, room } = setupRoom(t, { db, settings: { passwordEnabled: true, password: '654321' } });

    // 房间配置被规则层收敛
    assert.equal(room.mode, 'blitz');
    assert.equal(room.maxRounds, BLITZ_MAX_ROUNDS);
    assert.equal(room.banRepeat, false);
    assert.equal(room.themeId, null);

    // 密码错误进不来，正确密码才能入席
    assert.throws(() => joinRoom(t, manager, room, { password: '000000' }), /密码/);
    const guest = joinRoom(t, manager, room, { password: '654321' });
    assert.equal(room.players.length, 2);

    // 开局：五秒倒计时，blitz 计时尚未开始
    send(t, manager, host, { type: 'start' });
    assert.equal(room.phase, 'countdown');
    assert.equal(room.blitz.blitzStartedAt, null);
    const countdownHtml = startCountdownMarkup(room);
    assert.match(countdownHtml, /data-mode="blitz"/);
    assert.match(countdownHtml, /2 人 · 每轮 8 秒写词 \/ 3 秒揭晓 · 12 轮未相遇即断电/);
    assert.match(countdownHtml, /start-countdown-wordmark/);
    assert.doesNotMatch(countdownHtml, /countdown-clue-order/);

    // 第 1 轮：8 秒写词，边打边存
    expire(t, manager, room);
    assert.equal(room.phase, 'bzPlay');
    assert.equal(room.phaseDeadline - Date.now(), BLITZ_PLAY_SECONDS * 1000);
    assert.equal(room.blitz.blitzStartedAt, Date.now());
    typeWord(t, manager, host, '太阳');
    typeWord(t, manager, guest, '太阳');
    assert.equal(draftOf(room, host), '太阳');

    const playHtml = blitzMarkup({ uid: host.uid, room }, { draft: '太阳' });
    assert.match(playHtml, /data-screen="bzPlay"/);
    assert.match(playHtml, /class="blitz-timer-bar"/);
    assert.match(playHtml, /第 1 \/ 12 轮/);
    assert.match(playHtml, /边打边存，不用回车；8 秒一到自动揭晓。/);
    assert.match(playHtml, /value="太阳"/);
    const form = playHtml.match(/<form id="word-form"[\s\S]*?<\/form>/)[0];
    assert.doesNotMatch(form, /<button/i);
    assert.equal(stageProgressMarkup('bzPlay').includes('写词'), true);

    // 只有打字状态被广播，草稿与未揭晓的词都不出服务端
    manager.sendState(guest);
    const liveSnap = lastState(guest).room;
    assert.equal(liveSnap.words, null);
    assert.equal(liveSnap.marks, null);
    assert.equal('draft' in liveSnap.players.find((p) => p.uid === host.uid), false);
    assert.equal(liveSnap.players.find((p) => p.uid === host.uid).typing, true);

    // 8 秒到点揭晓：两边都写「太阳」→ 当场结算，跳过 3 秒公示
    expire(t, manager, room);
    assert.equal(room.phase, 'result');
    assert.equal(room.outcome, 'exact');
    assert.equal(room.history.length, 1);
    assert.equal(resultSummary(room), `第 1 轮撞上同一个词 · 用时 ${(room.blitz.durationMs / 1000).toFixed(1)} 秒`);

    const resultHtml = resultMarkup({ room, uid: host.uid });
    assert.match(resultHtml, /class="page result-page blitz-result-page" data-screen="result"/);
    assert.match(resultHtml, /<span class="blitz-grade-badge" data-grade="S">/);
    assert.match(resultHtml, /<span>消耗轮数<\/span><\/dt><dd>1 \/ 12 轮<\/dd>/);
    assert.match(resultHtml, /<span>评级<\/span><\/dt><dd>S 级 · 心灵感应<\/dd>/);
    assert.match(resultHtml, /class="surface-block result-votes blitz-review" open/);
    assert.doesNotMatch(resultHtml, /result-vote-records|逐轮投票记录/);

    // 落库：轮次、评级与用时从同一个 modeDetails 读出
    const saved = db.getMatch(room.matchId);
    assert.equal(saved.mode, 'blitz');
    assert.equal(saved.maxRounds, BLITZ_MAX_ROUNDS);
    assert.equal(saved.totalRounds, 1);
    assert.equal(saved.convergedRound, 1);
    assert.equal(saved.outcome, 'exact');
    assert.deepEqual(saved.blitz.grade, 'S');
    assert.equal(saved.blitz.durationMs, room.blitz.durationMs);
    assert.equal(saved.rounds[0].modeDetails.blitzStartedAt, room.blitz.blitzStartedAt);
    assert.equal(saved.rounds[0].votes ?? null, null);

    // 档案条与历史详情沿用同一份摘要
    const entry = db.listMatchesFor(host.uid, { limit: 10 }).find((m) => m.id === saved.id);
    const profileHtml = profileMatchMarkup(entry);
    assert.match(profileHtml, /class="profile-match profile-match--insane" data-mode="blitz"/);
    assert.match(profileHtml, /class="blitz-grade-chip" data-grade="S"/);
    assert.match(profileHtml, /1 轮相遇/);

    const detailHtml = matchDetailMarkup({ match: db.getMatch(saved.id) });
    assert.match(detailHtml, /match-detail-page--blitz/);
    assert.match(detailHtml, /insane-history-subtitle">S 级 · 心灵感应/);
    assert.match(detailHtml, /<span>消耗轮数<\/span><\/dt><dd>1 \/ 12 轮<\/dd>/);
  });

  test('未相遇那轮走 3 秒公示再自动进下一轮，上一轮的词留在场上', (t) => {
    const { manager, host, guest, room } = startToPlay(t);
    typeWord(t, manager, host, '太阳');
    typeWord(t, manager, guest, '月亮');
    expire(t, manager, room);

    assert.equal(room.phase, 'bzReveal');
    assert.equal(room.phaseDeadline - Date.now(), BLITZ_REVEAL_SECONDS * 1000);
    const revealHtml = blitzMarkup({ uid: host.uid, room });
    assert.match(revealHtml, /data-screen="bzReveal"/);
    assert.match(revealHtml, /<h1>还没撞上<\/h1>/);
    assert.match(revealHtml, /未相遇，3 秒后自动开始下一轮。/);
    assert.match(revealHtml, /class="surface-block blitz-reveal-block"/);
    assert.match(revealHtml, /太阳/);
    assert.match(revealHtml, /月亮/);
    assert.doesNotMatch(revealHtml, /class="blitz-timer-bar"/);
    assert.doesNotMatch(revealHtml, /id="word-form"/);

    expire(t, manager, room);
    assert.equal(room.phase, 'bzPlay');
    assert.equal(room.round, 2);
    const nextHtml = blitzMarkup({ uid: host.uid, room });
    assert.match(nextHtml, /第 2 \/ 12 轮/);
    assert.match(nextHtml, /id="previous-words"/);
    assert.match(nextHtml, /上一轮<\/span><\/h2><span class="blitz-previous-verdict">未相遇<\/span>/);
  });
});

describe('断电与重赛', () => {
  test('打满 12 轮断电：结算页给 D 档，档案条写「极速断电」', (t) => {
    const db = createDatabase(':memory:');
    t.after(() => db.close());
    const { manager, host, guest, room } = startToPlay(t, { db });

    for (let r = 1; r <= BLITZ_MAX_ROUNDS; r += 1) {
      typeWord(t, manager, host, `甲${r}`);
      typeWord(t, manager, guest, `乙${r}`);
      expire(t, manager, room);
      expire(t, manager, room);
    }

    assert.equal(room.phase, 'result');
    assert.equal(room.outcome, 'none');
    assert.equal(room.blitz.blackout, true);
    assert.equal(resultSummary(room), '打满 12 轮仍未相遇，本局极速断电。');

    const html = resultMarkup({ room, uid: host.uid });
    assert.match(html, /<span class="blitz-grade-badge" data-grade="D">/);
    assert.match(html, /极速断电/);
    assert.match(html, /<span>消耗轮数<\/span><\/dt><dd>12 \/ 12 轮<\/dd>/);

    const saved = db.getMatch(room.matchId);
    assert.equal(saved.outcome, 'none');
    assert.equal(saved.blitz.grade, 'D');
    assert.equal(saved.blitz.blackout, true);
    assert.match(profileMatchMarkup(db.listMatchesFor(host.uid, { limit: 10 }).find((m) => m.id === saved.id)), /12 轮极速断电/);
  });

  test('全员再来一局会重置闪电计时，回房间则彻底清掉本局成绩', (t) => {
    const { manager, host, guest, room } = startToPlay(t);
    typeWord(t, manager, host, '青蛙');
    typeWord(t, manager, guest, '青蛙');
    expire(t, manager, room);
    assert.equal(room.phase, 'result');

    send(t, manager, host, { type: 'rematch', choice: 'rematch' });
    send(t, manager, guest, { type: 'rematch', choice: 'rematch' });
    assert.equal(room.phase, 'countdown');
    assert.deepEqual(room.blitz, { blitzStartedAt: null, durationMs: null, grade: null, blackout: false });
    assert.equal(room.history.length, 0);

    expire(t, manager, room);
    typeWord(t, manager, host, '月亮');
    typeWord(t, manager, guest, '月亮');
    expire(t, manager, room);
    send(t, manager, host, { type: 'rematch', choice: 'room' });
    send(t, manager, guest, { type: 'rematch', choice: 'room' });
    assert.equal(room.phase, 'lobby');
    assert.equal('blitz' in room, false);
  });
});

describe('异常与可见性', () => {
  test('掉线不暂停计时，当轮记未提交；只剩一人时不再提示下一轮', (t) => {
    const { manager, host, guest, room } = startToPlay(t);
    typeWord(t, manager, host, '苹果');
    typeWord(t, manager, guest, '苹果');
    manager.detach(guest);
    expire(t, manager, room);

    assert.equal(room.history[0].words[guest.uid], '[未提交]');
    assert.equal(room.history[0].marks[guest.uid], 'empty');
    assert.equal(room.history[0].outcome, 'miss');

    const aloneHtml = blitzMarkup({ uid: host.uid, room: { ...room, players: room.players.filter((p) => p.uid === host.uid) } });
    assert.match(aloneHtml, /对手已断开，本轮不计为相遇。/);
  });

  test('打字过密被静默拒绝，草稿不会随广播泄给对手', (t) => {
    const { manager, host, guest, room } = startToPlay(t);
    typeWord(t, manager, host, '微风');
    tick(t, 99);
    assert.throws(() => manager.handle(host, { type: 'typing', word: '闪电' }), /操作太频繁/);
    assert.equal(draftOf(room, host), '微风');
    assert.throws(() => send(t, manager, host, { type: 'submitWord', word: '微风' }), /当前不能提交/);

    manager.sendState(host);
    const snap = lastState(host).room;
    assert.equal('draft' in snap.players.find((p) => p.uid === guest.uid), false);
    assert.equal(snap.words, null);
  });

  test('非法词与空词只在揭晓时定性，双方都空不构成相遇', () => {
    const matched = evaluateBlitzRound(1, [
      { uid: 'u1', draft: '太阳', connected: true },
      { uid: 'u2', draft: ' 太陽 ', connected: true }
    ]);
    assert.equal(matched.matched, true);
    assert.equal(matched.record.outcome, 'exact');

    const bothEmpty = evaluateBlitzRound(2, [
      { uid: 'u1', draft: '', connected: true },
      { uid: 'u2', draft: '   ', connected: true }
    ]);
    assert.equal(bothEmpty.matched, false);
    assert.equal(bothEmpty.record.words.u1, '[未提交]');
    assert.equal(bothEmpty.record.words.u2, '[未提交]');

    const invalid = evaluateBlitzRound(3, [
      { uid: 'u1', draft: '太 阳 !', connected: true },
      { uid: 'u2', draft: '太阳', connected: true }
    ]);
    assert.equal(invalid.record.words.u1, '[非法答案]');
    assert.equal(invalid.record.marks.u1, 'invalid');
    assert.equal(invalid.matched, false);
  });
});

describe('规则、文案与文档契约', () => {
  test('评级只按轮数分档：S ≤3、A ≤5、B ≤8、C ≤12，超出即断电档', () => {
    assert.deepEqual(blitzGrade(1), { tier: 'S', label: 'S 级 · 心灵感应' });
    assert.equal(blitzGrade(3).tier, 'S');
    assert.equal(blitzGrade(4).tier, 'A');
    assert.equal(blitzGrade(6).tier, 'B');
    assert.equal(blitzGrade(9).tier, 'C');
    assert.equal(blitzGrade(12).tier, 'C');
    assert.equal(blitzGrade(13), null);
  });

  test('常见问题里有极速闪电的专门条目', () => {
    const html = qaMarkup();
    assert.match(html, /「极速闪电」怎么玩？/);
    assert.match(html, /固定 2 人，每轮 8 秒写词、3 秒揭晓/);
    assert.match(html, /打满 12 轮仍未相遇视为极速断电/);
    assert.match(html, /成绩只看消耗轮数：3 轮内 S/);
  });

  test('模拟面板给极速闪电留了写词与揭晓两个页面，并走 typing 通道', () => {
    const mock = readFileSync(new URL('../../dev/mock.js', import.meta.url), 'utf8');
    assert.match(mock, /\['bzPlay', '181', '极速输入'\]/);
    assert.match(mock, /\['bzReveal', '182', '极速揭晓'\]/);
    assert.match(mock, /const BLITZ_PHASES = \['bzPlay', 'bzReveal'\]/);
    assert.match(mock, /send\(room\?\.phase === 'bzPlay' \? 'typing' : 'submitWord'/);
    assert.match(mock, /blitz: \[2, 2\]/);
  });

  test('设计口径与实现规格都已落档', () => {
    const design = readFileSync(new URL('../../Agents/MODES_DESIGN.md', import.meta.url), 'utf8');
    assert.match(design, /### 4\.4 实现口径（已落地，以此为准）/);
    assert.match(design, /S ≤ 3 轮、A ≤ 5 轮、B ≤ 8 轮、C ≤ 12 轮/);
    assert.match(design, /`bzPlay` \| 8 秒/);
    const impl = readFileSync(new URL('../../Agents/BLITZ_IMPL.md', import.meta.url), 'utf8');
    assert.match(impl, /## 二、状态机/);
    assert.match(impl, /## 五、逐文件改动点/);
    assert.match(impl, /BLITZ_TYPING_INTERVAL_MS = 100/);
  });
});
