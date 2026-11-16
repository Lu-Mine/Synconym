import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  matchDetailMarkup,
  profileMatchMarkup,
  resultMarkup,
  resultSummary
} from '../../public/render.js';

function blitzRoom(overrides = {}) {
  return {
    code: '24680',
    mode: 'blitz',
    phase: 'result',
    round: 4,
    outcome: 'exact',
    blitz: {
      blitzStartedAt: 1000,
      writeSeconds: 8,
      revealSeconds: 3,
      durationMs: 14600,
      grade: { tier: 'S', label: 'S 级 · 心灵感应' }
    },
    players: [
      { uid: 'u1', name: '甲<script>', seat: 0, connected: true },
      { uid: 'u2', name: '乙玩家', seat: 1, connected: true }
    ],
    resultPlayers: [
      { uid: 'u1', name: '甲<script>', seat: 0, connected: true },
      { uid: 'u2', name: '乙玩家', seat: 1, connected: true }
    ],
    history: [
      { n: 1, words: { u1: '太阳', u2: '月亮' }, marks: {}, outcome: 'miss' },
      { n: 2, words: { u1: '白天', u2: '黑夜' }, marks: {}, outcome: 'miss' },
      { n: 3, words: { u1: '清晨', u2: '黄昏' }, marks: {}, outcome: 'miss' },
      {
        n: 4,
        words: { u1: '黎明<tag>', u2: '黎明<tag>' },
        marks: {},
        outcome: 'exact',
        modeDetails: { durationMs: 14600, grade: 'S', blitzStartedAt: 1000 }
      }
    ],
    ...overrides
  };
}

test('resultMarkup 与 resultSummary 对 blitz 展示用时、评级徽章、展开词路径且隐藏投票记录', () => {
  const room = blitzRoom();
  assert.equal(resultSummary(room), '第 4 轮闪电相遇 · 用时 14.6 秒');

  const html = resultMarkup({ room, uid: 'u1' });
  assert.match(html, /第 4 轮闪电相遇 · 用时 14\.6 秒/);
  assert.match(html, /<span class="blitz-grade-badge" data-grade="S">[\s\S]*?icon-sparkles[\s\S]*?S 级 · 心灵感应/);
  assert.match(html, /<details class="surface-block result-votes result-path" open>/);
  assert.match(html, /id="result-rematch"/);
  assert.doesNotMatch(html, /投票记录|result-vote-records/);
  assert.doesNotMatch(html, /<script>|<tag>/);
  assert.match(html, /黎明&lt;tag&gt;/);

  // rematch 阶段保留评级与重赛投票区
  const rematchHtml = resultMarkup({
    room: blitzRoom({ phase: 'rematch', rematchDeadline: Date.now() + 30000, rematchEligibleUids: ['u1', 'u2'], rematchVotes: { u1: 'rematch' } }),
    uid: 'u1'
  });
  assert.match(rematchHtml, /data-screen="rematch"/);
  assert.match(rematchHtml, /blitz-grade-badge/);
  assert.doesNotMatch(rematchHtml, /result-vote-records/);

  // 全部四个评级档位与 durationMs 为 null 兜底
  for (const [round, tier, label] of [
    [1, 'S', 'S 级 · 心灵感应'],
    [8, 'A', 'A 级 · 默契闪现'],
    [15, 'B', 'B 级 · 渐入佳境'],
    [22, 'C', 'C 级 · 终成正果']
  ]) {
    const fallback = resultMarkup({
      room: blitzRoom({
        round,
        blitz: { blitzStartedAt: 1000, writeSeconds: 8, revealSeconds: 3, durationMs: null, grade: null },
        history: [{ n: round, words: { u1: '星', u2: '星' }, marks: {}, outcome: 'exact' }]
      }),
      uid: 'u1'
    });
    assert.match(fallback, new RegExp(`第 ${round} 轮闪电相遇`));
    assert.doesNotMatch(fallback, /NaN|undefined/);
    assert.match(fallback, new RegExp(`data-grade="${tier}"[\\s\\S]*?${label}`));
  }

  for (const [, attrs] of html.matchAll(/<button\b([^>]*)>/g)) assert.match(attrs, /\btype="button"/);
  assert.doesNotMatch(html, /<path\b/i);
});

test('profileMatchMarkup 对 blitz 显示第 N 轮相遇与极速闪电标记', () => {
  const html = profileMatchMarkup({
    id: 'm-blitz',
    roomCode: '12345',
    mode: 'blitz',
    outcome: 'exact',
    totalRounds: 5,
    convergedRound: 5,
    startedAt: Date.now() - 120000,
    blitz: { grade: 'S', label: 'S 级 · 心灵感应', durationMs: 9300, blitzStartedAt: 1000 },
    players: [{ name: '乙玩家', deleted: false }]
  });
  assert.match(html, /第 5 轮相遇/);
  assert.match(html, /profile-match-mode" data-mode="blitz"[\s\S]*?icon-sparkles[\s\S]*?极速闪电/);
  assert.match(html, /12345/);
  assert.doesNotMatch(html, /<path\b/i);
});

test('matchFactsMarkup 按 match.mode 映射模式，blitz 轮次不显示 N / 0 且带评级', () => {
  const base = {
    id: 'm1',
    roomCode: '12345',
    outcome: 'exact',
    totalRounds: 4,
    convergedRound: 4,
    maxRounds: 12,
    startedAt: 1700000000000,
    endedAt: 1700000025000,
    players: [
      { uid: 'u1', seat: 0, name: '甲' },
      { uid: 'u2', seat: 1, name: '乙' }
    ],
    rounds: [{ n: 4, words: { u1: '风', u2: '风' }, marks: {}, outcome: 'exact' }]
  };

  for (const [mode, expected] of [
    ['free', '自由'],
    ['theme', '主题'],
    ['livonym', '即时竞猜'],
    ['blitz', '极速闪电']
  ]) {
    const html = matchDetailMarkup({
      match: {
        ...base,
        mode,
        themeName: mode === 'theme' ? '宇宙' : null,
        maxRounds: mode === 'blitz' ? 0 : 12,
        blitz: mode === 'blitz' ? { grade: 'S', label: 'S 级 · 心灵感应', durationMs: 12500 } : undefined
      }
    });
    const modeCell = html.match(/<span>模式<\/span><\/dt><dd>[\s\S]*?<\/dd>/)?.[0] || '';
    assert.ok(modeCell.includes(expected), `${mode} 应映射为 ${expected}`);
  }
});

test('matchDetailMarkup 对 blitz 展示评级与用时、默认展开词路径且隐藏投票记录', () => {
  const detail = {
    match: {
      id: 'm-bz-detail',
      roomCode: '24680',
      mode: 'blitz',
      maxRounds: 0,
      totalRounds: 9,
      convergedRound: 9,
      outcome: 'exact',
      startedAt: 1700000000000,
      endedAt: 1700000041200,
      blitz: { grade: 'A', label: 'A 级 · 默契闪现', durationMs: 36200, blitzStartedAt: 1700000005000 },
      players: [
        { uid: 'u1', seat: 0, name: '甲玩家' },
        { uid: 'u2', seat: 1, name: '注销用户', deleted: true }
      ],
      rounds: [
        { n: 1, words: { u1: '星', u2: null }, marks: { u2: null }, outcome: 'miss' },
        { n: 9, words: { u1: '月', u2: null }, marks: { u2: null }, outcome: 'exact', modeDetails: { durationMs: 36200, grade: 'A' } }
      ]
    }
  };
  const html = matchDetailMarkup(detail);
  assert.match(html, /<h1>第 9 轮相遇<\/h1>/);
  assert.match(html, /<p class="blitz-detail-meta">[\s\S]*?<span class="blitz-grade-badge" data-grade="A">[\s\S]*?A 级 · 默契闪现[\s\S]*?用时 36\.2 秒/);
  assert.match(html, /<span>轮次<\/span><\/dt><dd>共 9 轮<\/dd>/);
  assert.doesNotMatch(html, /9 \/ 0/);
  assert.match(html, /<span>模式<\/span><\/dt><dd>极速闪电<span class="match-fact-note">A 级 · 默契闪现<\/span><\/dd>/);
  assert.match(html, /<details class="surface-block result-votes result-path" open>/);
  assert.doesNotMatch(html, /逐轮投票记录|result-vote-records/);
  assert.match(html, /已注销/);

  // 仅从 rounds.modeDetails 读取（无顶层 match.blitz 时）也能还原评级与用时
  const rawOnly = structuredClone(detail);
  delete rawOnly.match.blitz;
  const rawHtml = matchDetailMarkup(rawOnly);
  assert.match(rawHtml, /A 级 · 默契闪现/);
  assert.match(rawHtml, /用时 36\.2 秒/);

  // 样式表包含 .blitz-grade-badge 与暗色场景覆盖
  const css = readFileSync(new URL('../../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.blitz-grade-badge\s*\{/);
  assert.match(css, /body\[data-insane\] \.blitz-grade-badge\s*\{/);
});
