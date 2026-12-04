import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager, createMemoryDb } from '../../server/rooms.js';
import { createDatabase, blitzSummary, DELETED_NAME } from '../../server/db.js';
import { createMockControls } from '../../server/mock.js';

function blitzMatch(id = 'bz1', rounds = 8, startedAt = 1000) {
  const details = { durationMs: 91500, grade: 'A', blitzStartedAt: startedAt + 5000 };
  return {
    id, roomCode: '12345', mode: 'blitz', themeId: null,
    maxRounds: 12, totalRounds: rounds, convergedRound: rounds, outcome: 'exact',
    startedAt, endedAt: startedAt + 100000,
    players: [{ uid: 'U1', name: '甲', seat: 0 }, { uid: 'U2', name: '乙', seat: 1 }],
    rounds: Array.from({ length: rounds }, (_, i) => {
      const last = i === rounds - 1;
      return {
        n: i + 1, outcome: last ? 'exact' : 'miss',
        words: last ? { U1: '大海', U2: '大海' } : { U1: `甲${i}`, U2: '' },
        marks: last ? { U1: 'none', U2: 'none' } : { U1: 'none', U2: 'empty' },
        votes: null,
        ...(last ? { modeDetails: details } : {})
      };
    })
  };
}

function makeStore(kind, t) {
  if (kind === 'sqlite') { const db = createDatabase(':memory:'); t.after(() => db.close()); return db; }
  return createMemoryDb();
}

for (const kind of ['sqlite', 'memory']) {
  test(`${kind}: blitz 对局往返，评级与用时可读`, (t) => {
    const db = makeStore(kind, t);
    db.saveMatch(blitzMatch());
    const match = db.getMatch('bz1');
    assert.equal(match.mode, 'blitz');
    assert.equal(match.outcome, 'exact');
    assert.equal(match.maxRounds, 12);
    assert.equal(match.totalRounds, 8);
    assert.equal(match.convergedRound, 8);
    assert.deepEqual(match.blitz, { grade: 'A', label: 'A 级 · 默契闪现', durationMs: 91500, blitzStartedAt: 6000, blackout: false });
    assert.deepEqual(match.rounds.at(-1).modeDetails, { durationMs: 91500, grade: 'A', blitzStartedAt: 6000 });
    assert.equal(match.rounds[0].votes ?? null, null);
    assert.equal(match.rounds[0].marks.U2, 'empty');
  });

  test(`${kind}: 档案列表带 blitz 摘要，非 blitz 无此键`, (t) => {
    const db = makeStore(kind, t);
    db.createPlayer?.('U1', '甲');
    db.saveMatch(blitzMatch());
    db.saveMatch({ ...blitzMatch('free1', 3, 500), mode: 'free', maxRounds: 12, rounds: blitzMatch('x', 3).rounds.map((r) => ({ ...r, modeDetails: undefined })) });
    const list = db.listMatchesFor('U1', { limit: 10 });
    assert.equal(list.length, 2);
    const bz = list.find((m) => m.id === 'bz1');
    assert.equal(bz.blitz.grade, 'A');
    assert.equal(bz.blitz.durationMs, 91500);
    assert.equal(bz.maxRounds, 12);
    assert.equal('blitz' in list.find((m) => m.id === 'free1'), false);
    assert.equal(db.countMatchesFor('U1', { type: 'any', value: '12345' }), 2);
    assert.equal(db.countMatchesFor('U1', { type: 'any', value: '乙' }), 2);
  });

  test(`${kind}: 缺少 modeDetails 时按轮数回算评级，用时为 null`, (t) => {
    const db = makeStore(kind, t);
    const m = blitzMatch('bz2', 3);
    delete m.rounds.at(-1).modeDetails;
    db.saveMatch(m);
    const { blitz } = db.getMatch('bz2');
    assert.equal(blitz.grade, 'S');
    assert.equal(blitz.durationMs, null);
  });

  test(`${kind}: 注销后 blitz 对局中该玩家的词与标记置空，评级保留`, (t) => {
    const db = makeStore(kind, t);
    db.createPlayer('U1', '甲');
    db.createPlayer('U2', '乙');
    db.saveMatch(blitzMatch());
    assert.equal(db.eraseIdentity('U1'), true);
    const match = db.getMatch('bz1');
    assert.equal(match.players.find((p) => p.uid === 'U1').name, DELETED_NAME);
    assert.equal(match.players.find((p) => p.uid === 'U1').deleted, true);
    for (const round of match.rounds) {
      assert.equal(round.words.U1, null);
      assert.equal(round.marks.U1, null);
    }
    assert.equal(match.rounds.at(-1).words.U2, '大海');
    assert.equal(match.rounds.at(-1).marks.U2, 'none');
    assert.equal(match.blitz.grade, 'A');
    assert.equal(match.blitz.durationMs, 91500);
  });
}

test('blitzSummary 对非 blitz 返回 null，未知评级回退到轮数', () => {
  assert.equal(blitzSummary({ mode: 'free', totalRounds: 3 }, null), null);
  assert.equal(blitzSummary({ mode: 'blitz', totalRounds: 25 }, { grade: 'Z' }).grade, 'C');
});

test('mock 档案含一局 blitz，详情与列表可读，原计数不变', (t) => {
  const db = createDatabase(':memory:');
  const manager = new RoomManager({ db });
  createMockControls(manager);
  t.after(() => { manager.close(); db.close(); });
  const connection = manager.connect();
  const messages = [];
  connection.ws = { readyState: 1, send: (text) => messages.push(JSON.parse(text)) };
  const query = (message) => { manager.handle(connection, message); return messages.at(-1); };
  const profile = query({ type: 'openProfile', page: 3 }).profile;
  assert.equal(profile.total, 24);
  const item = profile.matches.find((m) => m.mode === 'blitz');
  assert.ok(item, '第 3 页应包含 blitz 局');
  assert.equal(item.blitz.grade, 'S');
  const detail = query({ type: 'openMatch', id: item.id }).match;
  assert.equal(detail.mode, 'blitz');
  assert.equal(detail.maxRounds, 12);
  assert.equal(detail.outcome, 'exact');
  assert.equal(detail.history.length, detail.totalRounds);
  assert.equal(detail.history[0].votes ?? null, null);
  assert.equal(detail.blitz.label, 'S 级 · 心灵感应');
  assert.ok(detail.blitz.durationMs > 0);
});
