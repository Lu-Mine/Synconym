import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { RoomManager, createMemoryDb } from '../../server/rooms.js';
import { createDatabase } from '../../server/db.js';
import { createSynconymServer } from '../../server/index.js';
import { BLITZ_PLAY_SECONDS, BLITZ_REVEAL_SECONDS, BLITZ_MAX_ROUNDS } from '../../server/blitz.js';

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

function tick(t, ms) {
  t.mock.timers.tick(ms);
}

function send(t, manager, connection, message, waitMs = 501) {
  tick(t, waitMs);
  manager.handle(connection, message);
}

function expire(t, manager, room) {
  t.mock.timers.setTime(room.phaseDeadline);
  manager.advanceDeadline(room);
}

const enabledTimers = new WeakSet();

function setupBlitz(t, { db = createMemoryDb(), settings = {} } = {}) {
  if (!enabledTimers.has(t)) {
    t.mock.timers.enable({ apis: ['Date'], now: 100000 });
    enabledTimers.add(t);
  }
  const manager = new RoomManager({ db });
  const host = client(manager);
  manager.handle(host, { type: 'createRoom', mode: 'blitz', ...settings });
  const room = manager.roomFor(host);
  return { manager, db, host, room };
}

function joinReady(t, manager, room) {
  const guest = client(manager);
  manager.handle(guest, { type: 'joinRoom', code: room.code });
  send(t, manager, guest, { type: 'setReady', ready: true });
  return guest;
}

function startToPlay(t, options = {}) {
  const env = setupBlitz(t, options);
  const guest = joinReady(t, env.manager, env.room);
  send(t, env.manager, env.host, { type: 'start' });
  assert.equal(env.room.phase, 'countdown');
  assert.equal(env.room.phaseDeadline - Date.now(), 5000);
  assert.equal(env.room.blitz.blitzStartedAt, null);
  expire(t, env.manager, env.room);
  assert.equal(env.room.phase, 'bzPlay');
  assert.equal(env.room.round, 1);
  assert.equal(env.room.phaseDeadline - Date.now(), BLITZ_PLAY_SECONDS * 1000);
  assert.equal(env.room.blitz.blitzStartedAt, Date.now());
  return { ...env, guest };
}

test('Blitz 模式严格限制 2 人，强固定房间配置，第 3 人不能加入', (t) => {
  const { manager, host, room } = setupBlitz(t, { settings: { maxRounds: 8, banRepeat: true } });
  assert.equal(room.mode, 'blitz');
  assert.equal(room.maxRounds, BLITZ_MAX_ROUNDS);
  assert.equal(room.banRepeat, false);
  assert.equal(room.themeId, null);

  assert.throws(() => send(t, manager, host, { type: 'start' }), /需要 2 人才能开始/);

  const guest = joinReady(t, manager, room);
  assert.ok(guest);
  const third = client(manager);
  assert.throws(() => manager.handle(third, { type: 'joinRoom', code: room.code }), /房间已满/);

  send(t, manager, host, { type: 'updateSettings', maxRounds: 16, banRepeat: true });
  assert.equal(room.maxRounds, BLITZ_MAX_ROUNDS);
  assert.equal(room.banRepeat, false);
});

test('bzPlay 下允许 100ms 节流的 typing/draft，拒绝 submitWord，且 sendState 不泄露草稿', (t) => {
  const { manager, room, host, guest } = startToPlay(t);

  // 100ms 节流验证：首次写入，99ms 内拒收，100ms 后放行（同时验证 typing 与 draft）
  send(t, manager, host, { type: 'typing', word: '微风' }, 101);
  assert.equal(room.players.find((p) => p.uid === host.uid).draft, '微风');

  tick(t, 99);
  assert.throws(() => manager.handle(host, { type: 'typing', word: '闪电' }), /操作太频繁/);

  tick(t, 1);
  manager.handle(host, { type: 'draft', text: '雷电' });
  assert.equal(room.players.find((p) => p.uid === host.uid).draft, '雷电');

  // 严禁提前锁词
  assert.throws(() => send(t, manager, host, { type: 'submitWord', word: '雷电' }), /当前不能提交/);
  assert.equal(room.phase, 'bzPlay');

  // 快照不泄露任何草稿或未揭晓词语，仅展示 typing 布尔状态
  manager.sendState(guest);
  const snap = lastState(guest).room;
  assert.equal(snap.words, null);
  assert.equal(snap.marks, null);
  assert.equal(snap.wordKeys, null);
  const hostView = snap.players.find((p) => p.uid === host.uid);
  assert.equal(hostView.typing, true);
  assert.equal('draft' in hostView, false);
  assert.equal(snap.blitz.writeSeconds, 8);
  assert.equal(snap.blitz.revealSeconds, 3);
  assert.equal(snap.blitz.maxRounds, BLITZ_MAX_ROUNDS);
  assert.equal(snap.blitz.blackout, false);
  assert.equal(snap.blitz.blitzStartedAt, room.blitz.blitzStartedAt);
});

test('8 秒到期未相遇进 3 秒 bzReveal，3 秒到期自动进下一轮，允许重复词', (t) => {
  const { manager, room, host, guest } = startToPlay(t);
  const firstPlayStart = room.blitz.blitzStartedAt;

  // 第 1 轮：不同词 -> 3 秒 bzReveal
  send(t, manager, host, { type: 'typing', word: '太阳' }, 101);
  send(t, manager, guest, { type: 'typing', word: '月亮' }, 101);
  expire(t, manager, room);
  assert.equal(room.phase, 'bzReveal');
  assert.equal(room.phaseDeadline - Date.now(), BLITZ_REVEAL_SECONDS * 1000);
  assert.equal(room.history.length, 1);
  assert.equal(room.history[0].outcome, 'miss');

  // bzReveal 期间快照可见当轮词，不可输入
  manager.sendState(host);
  const revealSnap = lastState(host).room;
  assert.deepEqual(revealSnap.words, { [host.uid]: '太阳', [guest.uid]: '月亮' });
  assert.equal(revealSnap.votes, null);
  assert.throws(() => send(t, manager, host, { type: 'typing', word: '星星' }, 101), /当前不能输入/);

  // 3 秒到期自动进第 2 轮 bzPlay，清空草稿且保留首轮 blitzStartedAt
  expire(t, manager, room);
  assert.equal(room.phase, 'bzPlay');
  assert.equal(room.round, 2);
  assert.equal(room.blitz.blitzStartedAt, firstPlayStart);
  assert.equal(room.players.find((p) => p.uid === host.uid).draft, '');

  // 第 2-3 轮继续错过：重复使用第 1 轮用过的词也不拦截
  for (let r = 2; r <= 3; r += 1) {
    assert.equal(room.phase, 'bzPlay');
    assert.equal(room.round, r);
    send(t, manager, host, { type: 'typing', word: '太阳' }, 101);
    send(t, manager, guest, { type: 'typing', word: '大海' }, 101);
    expire(t, manager, room);
    assert.equal(room.phase, 'bzReveal');
    expire(t, manager, room);
  }
  assert.equal(room.round, 4);
  assert.equal(room.phase, 'bzPlay');

  // 第 4 轮用繁体与空格重复「太阳」：不拦截重复词，8 秒到期直达结算（跳过 bzReveal）
  send(t, manager, host, { type: 'typing', word: '太陽' }, 101);
  send(t, manager, guest, { type: 'typing', word: ' 太阳 ' }, 101);
  expire(t, manager, room);
  assert.equal(room.phase, 'result');
  assert.equal(room.outcome, 'exact');
  assert.equal(room.history.length, 4);
  assert.equal(room.history.at(-1).outcome, 'exact');
  assert.deepEqual(room.blitz.grade, { tier: 'A', label: 'A 级 · 默契闪现' });
  assert.equal(room.blitz.durationMs, Date.now() - firstPlayStart);
  assert.equal(room.history.at(-1).modeDetails.grade, 'A');
  assert.equal(room.history.at(-1).modeDetails.rounds, 4);
  assert.equal(room.history.at(-1).modeDetails.durationMs, room.blitz.durationMs);
  assert.equal(room.history.at(-1).modeDetails.blitzStartedAt, firstPlayStart);
});

test('打满 12 轮仍未相遇直接断电：outcome 为 none，评级为极速断电且不落评级档', (t) => {
  const { manager, room, host, guest } = startToPlay(t);

  for (let r = 1; r <= BLITZ_MAX_ROUNDS; r += 1) {
    assert.equal(room.round, r);
    assert.equal(room.phase, 'bzPlay');
    send(t, manager, host, { type: 'typing', word: `甲${r}` }, 101);
    send(t, manager, guest, { type: 'typing', word: `乙${r}` }, 101);
    expire(t, manager, room);
    assert.equal(room.phase, 'bzReveal');
    expire(t, manager, room);
  }

  assert.equal(room.phase, 'result');
  assert.equal(room.outcome, 'none');
  assert.equal(room.history.length, BLITZ_MAX_ROUNDS);
  assert.equal(room.blitz.blackout, true);
  assert.deepEqual(room.blitz.grade, { tier: 'D', label: '极速断电' });
  assert.equal(room.history.at(-1).modeDetails.blackout, true);
  assert.equal(room.history.at(-1).modeDetails.grade, 'D');
  assert.equal(room.persisted, true);
});

test('SQLite 落库记录真实轮次上限，durationMs 不含开局 5 秒且按轮次给出 S/A/B/C 评级', (t) => {
  const db = createDatabase(':memory:');
  t.after(() => db.close());

  // S 级（1-3 轮）
  const envS = startToPlay(t, { db });
  const firstStart = envS.room.blitz.blitzStartedAt;
  assert.equal(firstStart - envS.room.startedAt, 5000);
  send(t, envS.manager, envS.host, { type: 'typing', word: '閃電' }, 101);
  send(t, envS.manager, envS.guest, { type: 'typing', word: '闪电' }, 101);
  expire(t, envS.manager, envS.room);
  assert.equal(envS.room.phase, 'result');
  assert.equal(envS.room.blitz.durationMs, 8000);
  assert.deepEqual(envS.room.blitz.grade, { tier: 'S', label: 'S 级 · 心灵感应' });

  const saved = db.getMatch(envS.room.matchId);
  assert.equal(saved.mode, 'blitz');
  assert.equal(saved.maxRounds, BLITZ_MAX_ROUNDS);
  assert.equal(saved.totalRounds, 1);
  assert.equal(saved.convergedRound, 1);
  assert.equal(saved.outcome, 'exact');
  assert.equal(saved.rounds[0].modeDetails.grade, 'S');
  assert.equal(saved.rounds[0].modeDetails.durationMs, 8000);
  assert.equal(saved.rounds[0].modeDetails.blitzStartedAt, firstStart);

  // A 级（第 4 轮相遇）
  const envA = startToPlay(t, { db });
  for (let r = 1; r <= 3; r += 1) {
    expire(t, envA.manager, envA.room);
    expire(t, envA.manager, envA.room);
  }
  send(t, envA.manager, envA.host, { type: 'typing', word: '咖啡' }, 101);
  send(t, envA.manager, envA.guest, { type: 'typing', word: '咖啡' }, 101);
  expire(t, envA.manager, envA.room);
  assert.equal(envA.room.history.length, 4);
  assert.deepEqual(envA.room.blitz.grade, { tier: 'A', label: 'A 级 · 默契闪现' });

  // B 级（第 6 轮相遇）
  const envB = startToPlay(t, { db });
  for (let r = 1; r <= 5; r += 1) {
    expire(t, envB.manager, envB.room);
    expire(t, envB.manager, envB.room);
  }
  send(t, envB.manager, envB.host, { type: 'typing', word: '星辰' }, 101);
  send(t, envB.manager, envB.guest, { type: 'typing', word: '星辰' }, 101);
  expire(t, envB.manager, envB.room);
  assert.equal(envB.room.history.length, 6);
  assert.deepEqual(envB.room.blitz.grade, { tier: 'B', label: 'B 级 · 渐入佳境' });

  // C 级（第 9 轮相遇）
  const envC = startToPlay(t, { db });
  for (let r = 1; r <= 8; r += 1) {
    expire(t, envC.manager, envC.room);
    expire(t, envC.manager, envC.room);
  }
  send(t, envC.manager, envC.host, { type: 'typing', word: '晚风' }, 101);
  send(t, envC.manager, envC.guest, { type: 'typing', word: '晚风' }, 101);
  expire(t, envC.manager, envC.room);
  assert.equal(envC.room.history.length, 9);
  assert.deepEqual(envC.room.blitz.grade, { tier: 'C', label: 'C 级 · 终成正果' });
});

test('断线 90 秒内不暂停计时、当轮记未提交；主动离开或超时即中断不落库', (t) => {
  // 暂离重连：不暂停，当轮记 [未提交]
  const env1 = startToPlay(t);
  send(t, env1.manager, env1.host, { type: 'typing', word: '苹果' }, 101);
  send(t, env1.manager, env1.guest, { type: 'typing', word: '苹果' }, 101);
  env1.manager.detach(env1.guest);
  assert.equal(env1.room.phase, 'bzPlay');
  assert.equal(env1.room.players.length, 2);

  expire(t, env1.manager, env1.room);
  assert.equal(env1.room.phase, 'bzReveal');
  assert.equal(env1.room.history[0].words[env1.guest.uid], '[未提交]');
  assert.equal(env1.room.history[0].marks[env1.guest.uid], 'empty');

  // 90 秒内重连回房继续
  const reconnected = client(env1.manager, env1.guest.uid);
  assert.equal(env1.manager.restore(reconnected, env1.room.code), true);
  assert.equal(env1.room.phase, 'bzReveal');

  // 主动退出 -> 立即 interrupted，不落库；点回房间清理 room.blitz
  env1.manager.detach(reconnected, true);
  assert.equal(env1.room.phase, 'interrupted');
  assert.equal(env1.room.outcome, 'interrupted');
  assert.equal(env1.room.history.length, 0);
  assert.ok(!env1.room.persisted);
  send(t, env1.manager, env1.host, { type: 'rematch', choice: 'room' });
  assert.equal(env1.room.phase, 'lobby');
  assert.equal('blitz' in env1.room, false);

  // 断线超 90 秒在 bzReveal 清理 -> interrupted
  const env2 = startToPlay(t);
  expire(t, env2.manager, env2.room);
  assert.equal(env2.room.phase, 'bzReveal');
  env2.manager.detach(env2.guest);
  tick(t, 90001);
  env2.manager.cleanup();
  assert.equal(env2.room.phase, 'interrupted');
});

test('重赛分支：全员再来一局重置 room.blitz，回房间彻底清理 room.blitz', (t) => {
  const { manager, room, host, guest } = startToPlay(t);
  send(t, manager, host, { type: 'typing', word: '青蛙' }, 101);
  send(t, manager, guest, { type: 'typing', word: '青蛙' }, 101);
  expire(t, manager, room);
  assert.equal(room.phase, 'result');

  // 再来一局
  send(t, manager, host, { type: 'rematch', choice: 'rematch' });
  send(t, manager, guest, { type: 'rematch', choice: 'rematch' });
  assert.equal(room.phase, 'countdown');
  assert.equal(room.round, 0);
  assert.equal(room.history.length, 0);
  assert.deepEqual(room.blitz, { blitzStartedAt: null, durationMs: null, grade: null, blackout: false });

  // 再打一轮结算后选回房间
  expire(t, manager, room);
  send(t, manager, host, { type: 'typing', word: '月亮' }, 101);
  send(t, manager, guest, { type: 'typing', word: '月亮' }, 101);
  expire(t, manager, room);
  assert.equal(room.phase, 'result');
  send(t, manager, host, { type: 'rematch', choice: 'room' });
  send(t, manager, guest, { type: 'rematch', choice: 'room' });
  assert.equal(room.phase, 'lobby');
  assert.equal('blitz' in room, false);
});

test('/api/playing 统计 bzPlay 与 bzReveal 在线玩家，/api/rooms 校验 blitz 2 人上限', async (t) => {
  const { server, manager } = createSynconymServer({ db: createDatabase(':memory:') });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { manager.rooms.clear(); server.close(); });

  const base = `http://127.0.0.1:${server.address().port}`;
  manager.rooms.set('10001', {
    code: '10001', mode: 'blitz', phase: 'bzPlay', hostUid: 'a',
    players: [{ uid: 'a', connected: true }, { uid: 'b', connected: false }]
  });
  manager.rooms.set('10002', {
    code: '10002', mode: 'blitz', phase: 'bzReveal', hostUid: 'c',
    players: [{ uid: 'c', connected: true }, { uid: 'd', connected: true }]
  });
  manager.rooms.set('10003', {
    code: '10003', mode: 'blitz', phase: 'lobby', hostUid: 'e',
    players: [{ uid: 'e', name: '甲', seat: 0, connected: true }, { uid: 'f', name: '乙', seat: 1, connected: true }]
  });

  const playingRes = await fetch(`${base}/api/playing`);
  assert.equal(playingRes.status, 200);
  assert.deepEqual(await playingRes.json(), { playing: 3 });

  const fullRes = await fetch(`${base}/api/rooms/10003`);
  assert.equal(fullRes.status, 404);
  assert.deepEqual(await fullRes.json(), { error: '房间已满' });
});
