import { normalizeWord, validateWord } from './rules.js';

export const BLITZ_LIMITS = Object.freeze({ minPlayers: 2, maxPlayers: 2 });
export const BLITZ_PHASES = Object.freeze(['bzPlay', 'bzReveal']);
export const BLITZ_PLAY_SECONDS = 8;
export const BLITZ_REVEAL_SECONDS = 3;
export const BLITZ_TIMINGS = Object.freeze({
  writeSeconds: BLITZ_PLAY_SECONDS,
  revealSeconds: BLITZ_REVEAL_SECONDS
});
export const BLITZ_TYPING_INTERVAL_MS = 100;

export const BLITZ_GRADES = Object.freeze([
  Object.freeze({ tier: 'S', minRounds: 1, maxRounds: 6, label: 'S 级 · 心灵感应' }),
  Object.freeze({ tier: 'A', minRounds: 7, maxRounds: 12, label: 'A 级 · 默契闪现' }),
  Object.freeze({ tier: 'B', minRounds: 13, maxRounds: 20, label: 'B 级 · 渐入佳境' }),
  Object.freeze({ tier: 'C', minRounds: 21, maxRounds: Infinity, label: 'C 级 · 终成正果' })
]);

// 纯按消耗轮次评级，耗时仅作展示记录，不参与评级门槛。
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
