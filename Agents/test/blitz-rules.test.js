import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLITZ_LIMITS, BLITZ_PHASES, BLITZ_PLAY_SECONDS, BLITZ_REVEAL_SECONDS, BLITZ_MAX_ROUNDS, BLITZ_BLACKOUT,
  BLITZ_TIMINGS, BLITZ_TYPING_INTERVAL_MS, BLITZ_GRADES,
  blitzGrade, blitzDurationMs, evaluateBlitzRound
} from '../../server/blitz.js';
import { MODE_CAPACITY, modeCapacity, validateSettings, validateWord } from '../../server/rules.js';

test('Blitz 常量、人数上限与阶段定义符合规格', () => {
  assert.deepEqual(BLITZ_LIMITS, { minPlayers: 2, maxPlayers: 2 });
  assert.equal(MODE_CAPACITY.blitz, 2);
  assert.equal(modeCapacity('blitz'), 2);
  assert.deepEqual(BLITZ_PHASES, ['bzPlay', 'bzReveal']);
  assert.equal(BLITZ_PLAY_SECONDS, 8);
  assert.equal(BLITZ_REVEAL_SECONDS, 3);
  assert.equal(BLITZ_MAX_ROUNDS, 12);
  assert.deepEqual(BLITZ_TIMINGS, { writeSeconds: 8, revealSeconds: 3 });
  assert.equal(BLITZ_TYPING_INTERVAL_MS, 100);
  assert.equal(BLITZ_GRADES.length, 4);
  assert.deepEqual(BLITZ_GRADES.map((item) => [item.tier, item.maxRounds]), [['S', 3], ['A', 5], ['B', 8], ['C', 12]]);
  assert.deepEqual(BLITZ_BLACKOUT, { tier: 'D', label: '极速断电' });
});

test('blitzGrade 纯按轮次划分 S/A/B/C，不看耗时', () => {
  assert.deepEqual(blitzGrade(1), { tier: 'S', label: 'S 级 · 心灵感应' });
  assert.deepEqual(blitzGrade(3), { tier: 'S', label: 'S 级 · 心灵感应' });
  assert.deepEqual(blitzGrade(4), { tier: 'A', label: 'A 级 · 默契闪现' });
  assert.deepEqual(blitzGrade(5), { tier: 'A', label: 'A 级 · 默契闪现' });
  assert.deepEqual(blitzGrade(6), { tier: 'B', label: 'B 级 · 渐入佳境' });
  assert.deepEqual(blitzGrade(8), { tier: 'B', label: 'B 级 · 渐入佳境' });
  assert.deepEqual(blitzGrade(9), { tier: 'C', label: 'C 级 · 终成正果' });
  assert.deepEqual(blitzGrade(12), { tier: 'C', label: 'C 级 · 终成正果' });
  // 打满上限即断电，不再有更高的档位
  assert.equal(blitzGrade(13), null);
  assert.deepEqual(blitzGrade(3, 999999), { tier: 'S', label: 'S 级 · 心灵感应' });

  for (const invalid of [0, -1, 1.5, NaN, Infinity, null, undefined, '3']) {
    assert.equal(blitzGrade(invalid), null);
  }
});

test('blitzDurationMs 计算耗时并兜底非负', () => {
  assert.equal(blitzDurationMs(1000, 9500), 8500);
  assert.equal(blitzDurationMs(5000, 4000), 0);
  assert.equal(blitzDurationMs(null, 5000), 0);
});

test('validateSettings 支持 blitz 并强制固定 banRepeat、maxRounds 与 themeId', () => {
  const defaults = validateSettings({ mode: 'blitz' });
  assert.equal(defaults.mode, 'blitz');
  assert.equal(defaults.maxRounds, BLITZ_MAX_ROUNDS);
  assert.equal(defaults.banRepeat, false);
  assert.equal(defaults.themeId, null);
  assert.equal(defaults.passwordEnabled, false);
  assert.equal(defaults.password, '');

  // 即使外部传入冲突配置也强制覆写轮次与重复词
  const overridden = validateSettings({
    mode: 'blitz', maxRounds: 16, banRepeat: true, themeId: 'ocean',
    passwordEnabled: true, password: '001234'
  });
  assert.equal(overridden.mode, 'blitz');
  assert.equal(overridden.maxRounds, BLITZ_MAX_ROUNDS);
  assert.equal(overridden.banRepeat, false);
  assert.equal(overridden.themeId, null);
  assert.equal(overridden.passwordEnabled, true);
  assert.equal(overridden.password, '001234');

  // 合并已有 blitz 房间状态（含固定轮次）再次校验应放行
  const merged = validateSettings({ ...defaults, passwordEnabled: true, password: '654321' });
  assert.equal(merged.maxRounds, BLITZ_MAX_ROUNDS);
  assert.equal(merged.banRepeat, false);
  assert.equal(merged.themeId, null);
  assert.equal(merged.password, '654321');

  assert.throws(() => validateSettings({ mode: 'blitz', passwordEnabled: true, password: '123' }), /6 位数字/);
  assert.throws(() => validateSettings({ mode: 'free', maxRounds: 0 }), /轮次上限/);
});

test('Blitz 词校验允许重复词且严格按归一化判定精确相遇', () => {
  assert.equal(validateWord('苹果', ['苹果'], false), '苹果');
  assert.equal(validateWord('臺灣', ['台湾'], false), '台湾');

  // 繁简、全角、大小写、空格归一化一致 -> 精确相遇
  const exact = evaluateBlitzRound(1, [
    { uid: 'u1', connected: true, draft: '臺灣' },
    { uid: 'u2', connected: true, draft: '台湾' }
  ]);
  assert.equal(exact.matched, true);
  assert.deepEqual(exact.record, {
    n: 1,
    words: { u1: '臺灣', u2: '台湾' },
    marks: { u1: 'none', u2: 'none' },
    outcome: 'exact'
  });

  const widthCase = evaluateBlitzRound(2, [
    { uid: 'u1', connected: true, draft: ' iOS ' },
    { uid: 'u2', connected: true, draft: 'ｉｏｓ' }
  ]);
  assert.equal(widthCase.matched, true);
  assert.equal(widthCase.record.outcome, 'exact');

  // 不一致 -> miss
  const miss = evaluateBlitzRound(3, [
    { uid: 'u1', connected: true, draft: '苹果' },
    { uid: 'u2', connected: true, draft: '香蕉' }
  ]);
  assert.equal(miss.matched, false);
  assert.equal(miss.record.outcome, 'miss');
});

test('Blitz 单轮结算处理空词、非法词、掉线及双空不相遇', () => {
  const emptyAndInvalid = evaluateBlitzRound(4, [
    { uid: 'u1', connected: true, draft: '   ' },
    { uid: 'u2', connected: true, draft: '非法!' }
  ]);
  assert.equal(emptyAndInvalid.matched, false);
  assert.deepEqual(emptyAndInvalid.record, {
    n: 4,
    words: { u1: '[未提交]', u2: '[非法答案]' },
    marks: { u1: 'empty', u2: 'invalid' },
    outcome: 'miss'
  });

  // 双方都为空或都为非法也不得算作精确相遇
  const bothEmpty = evaluateBlitzRound(5, [
    { uid: 'u1', connected: true, draft: '' },
    { uid: 'u2', connected: true, draft: '' }
  ]);
  assert.equal(bothEmpty.matched, false);
  assert.equal(bothEmpty.record.outcome, 'miss');

  // 一方暂时掉线即使原本有草稿也视为未提交，且不能单人相遇
  const disconnected = evaluateBlitzRound(6, [
    { uid: 'u1', connected: true, draft: '苹果' },
    { uid: 'u2', connected: false, draft: '苹果' }
  ]);
  assert.equal(disconnected.matched, false);
  assert.deepEqual(disconnected.record, {
    n: 6,
    words: { u1: '苹果', u2: '[未提交]' },
    marks: { u1: 'none', u2: 'empty' },
    outcome: 'miss'
  });
});
