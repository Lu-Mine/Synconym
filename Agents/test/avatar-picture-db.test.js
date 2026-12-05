import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createDatabase } from '../../server/db.js';
import { createMemoryDb } from '../../server/rooms.js';

const PICTURE = 'https://id.xlumi.cn/api/avatars/u_0123456789abcdef';
const match = {
  id: 'm1', roomCode: '12345', mode: 'free', themeId: null, maxRounds: 4, totalRounds: 1,
  convergedRound: null, outcome: 'none', startedAt: 1, endedAt: 2,
  players: [{ uid: 'A7K2M9QX', seat: 0, name: '甲' }, { uid: 'B8L3N0RY', seat: 1, name: '乙' }],
  rounds: []
};

test('旧库补上 picture 列，已有身份保持可读且照片可写可清', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'synconym-picture-'));
  const path = join(dir, 'old.db');
  const old = new Database(path);
  old.exec(`CREATE TABLE players (uid TEXT PRIMARY KEY, name TEXT NOT NULL,
      created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL);
    INSERT INTO players VALUES ('A7K2M9QX', '甲', 1, 2);`);
  old.close();

  const db = createDatabase(path);
  // 先关库再删目录：WAL 句柄没释放时 rmSync 会 EPERM。
  t.after(() => db.close());
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(db.getPlayer('A7K2M9QX').name, '甲');
  assert.equal(db.getPlayer('A7K2M9QX').picture, null);

  db.setPicture('A7K2M9QX', PICTURE);
  assert.equal(db.getPlayer('A7K2M9QX').picture, PICTURE);
  assert.equal(db.getProfile('A7K2M9QX').picture, PICTURE);

  db.saveMatch(match);
  // 对局里的名字是当时的快照，头像不是：列表沿用当前照片。
  assert.equal(db.getMatch('m1').players[0].picture, PICTURE);
  assert.equal(db.getMatch('m1').players[1].picture, undefined);

  // 注销把照片一起清掉，注销后不再留任何可寻址的图。
  db.eraseIdentity('A7K2M9QX');
  assert.equal(db.getPlayer('A7K2M9QX'), undefined);
  assert.equal(db.getMatch('m1').players[0].picture, undefined);
});

test('内存实现与 SQLite 语义一致：可存照片、对局列表带照片、注销后清空', (t) => {
  const db = createMemoryDb();
  t.after(() => db.close());
  db.createPlayer('A7K2M9QX', '甲');
  assert.equal(db.getPlayer('A7K2M9QX').picture, null);
  db.setPicture('A7K2M9QX', PICTURE);
  assert.equal(db.getProfile('A7K2M9QX').picture, PICTURE);
  db.saveMatch(match);
  assert.equal(db.getMatch('m1').players[0].picture, PICTURE);
  assert.equal(db.getMatch('m1').players[1].picture, undefined);
  db.eraseIdentity('A7K2M9QX');
  assert.equal(db.getMatch('m1').players[0].picture, undefined);
});
