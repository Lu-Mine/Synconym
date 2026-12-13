import { normalizeWord, validateWord, BLITZ_MAX_ROUNDS } from './rules.js';

export const BLITZ_LIMITS = Object.freeze({ minPlayers: 2, maxPlayers: 2 });
export const BLITZ_PHASES = Object.freeze(['bzPlay', 'bzReveal']);
export const BLITZ_PLAY_SECONDS = 8;
export const BLITZ_REVEAL_SECONDS = 3;
export { BLITZ_MAX_ROUNDS };
export const BLITZ_TIMINGS = Object.freeze({
  writeSeconds: BLITZ_PLAY_SECONDS,
  revealSeconds: BLITZ_REVEAL_SECONDS
});
export const BLITZ_TYPING_INTERVAL_MS = 100;

// 评级只看「消耗轮数」：每轮 8 秒写词 + 3 秒揭晓是硬时限，耗时由轮数唯一决定，
// 单独再拿耗时设门槛只会被掉线重连喂出假成绩。
export const BLITZ_GRADES = Object.freeze([
  Object.freeze({ tier: 'S', maxRounds: 3, label: 'S 级 · 心灵感应' }),
  Object.freeze({ tier: 'A', maxRounds: 5, label: 'A 级 · 默契闪现' }),
  Object.freeze({ tier: 'B', maxRounds: 8, label: 'B 级 · 渐入佳境' }),
  Object.freeze({ tier: 'C', maxRounds: BLITZ_MAX_ROUNDS, label: 'C 级 · 终成正果' })
]);

// 打满 12 轮仍未相遇：不再继续拖时间，直接断电结束。
export const BLITZ_BLACKOUT = Object.freeze({ tier: 'D', label: '极速断电' });

export function blitzGrade(rounds) {
  if (!Number.isInteger(rounds) || rounds < 1) return null;
  const entry = BLITZ_GRADES.find((item) => rounds <= item.maxRounds);
  return entry ? { tier: entry.tier, label: entry.label } : null;
}

export function blitzDurationMs(playStartedAt, endedAt = Date.now()) {
  if (!Number.isFinite(playStartedAt) || !Number.isFinite(endedAt)) return 0;
  return Math.max(0, endedAt - playStartedAt);
}

// 结算单轮 Blitz：不禁止重复词（banRepeat = false），仅在双方在线且归一化非空一致时精确相遇。
export function evaluateBlitzRound(round, participants = []) {
  const words = {};
  const marks = {};
  const activeUids = [];
  for (const participant of participants) {
    const uid = participant.uid;
    if (participant.connected !== false) activeUids.push(uid);
    const raw = participant.connected !== false ? (participant.draft ?? '') : '';
    if (typeof raw !== 'string' || !raw.trim()) {
      words[uid] = '[未提交]';
      marks[uid] = 'empty';
      continue;
    }
    try {
      validateWord(raw, [], false);
      words[uid] = raw;
      marks[uid] = 'none';
    } catch {
      words[uid] = '[非法答案]';
      marks[uid] = 'invalid';
    }
  }
  const matched = activeUids.length >= BLITZ_LIMITS.minPlayers
    && activeUids.every((uid) => marks[uid] === 'none'
      && normalizeWord(words[uid]) === normalizeWord(words[activeUids[0]]));
  return {
    matched,
    record: { n: round, words, marks, outcome: matched ? 'exact' : 'miss' }
  };
}
