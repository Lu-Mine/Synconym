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
    maxRounds: 12,
    outcome: 'exact',
    blitz: {
      blitzStartedAt: 1000,
      writeSeconds: 8,
      revealSeconds: 3,
      maxRounds: 12,
      durationMs: 14600,
      grade: { tier: 'S', label: 'S 级 · 心灵感应' },
      blackout: false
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
        modeDetails: { durationMs: 14600, grade: 'S', rounds: 4, blitzStartedAt: 1000 }
      }
    ],
    ...overrides
  };
}

function blackoutRoom() {
  const rounds = Array.from({ length: 12 }, (_, index) => ({
    n: index + 1,
    words: { u1: `甲${index + 1}`, u2: `乙${index + 1}` },
    marks: { u1: 'none', u2: 'none' },
    outcome: 'miss',
    ...(index === 11 ? { modeDetails: { durationMs: 132000, grade: 'D', label: '极速断电', blackout: true, rounds: 12 } } : {})
  }));
  return blitzRoom({
    round: 12,
    outcome: 'none',
    blitz: {
      blitzStartedAt: 1000,
      writeSeconds: 8,
      revealSeconds: 3,
      maxRounds: 12,
      durationMs: 132000,
      grade: { tier: 'D', label: '极速断电' },
      blackout: true
    },
    history: rounds
  });
}

test('结算页：评级徽章、成绩条、逐轮回顾与重赛区，且不出现投票记录', () => {
  const room = blitzRoom();
  assert.equal(resultSummary(room), '第 4 轮撞上同一个词 · 用时 14.6 秒');

  const html = resultMarkup({ room, uid: 'u1' });
  assert.match(html, /class="page result-page blitz-result-page" data-screen="result"/);
  assert.match(html, /第 4 轮撞上同一个词 · 用时 14\.6 秒/);
  assert.match(html, /<span class="blitz-grade-badge" data-grade="S">[\s\S]*?icon-sparkles[\s\S]*?S 级 · 心灵感应/);
  // 成绩条：轮数 / 用时 / 评级
  assert.match(html, /class="surface-block blitz-result-board"/);
  assert.match(html, /<span>消耗轮数<\/span><\/dt><dd>4 \/ 12 轮<\/dd>/);
  assert.match(html, /<span>总用时<\/span><\/dt><dd>14\.6 秒<\/dd>/);
  assert.match(html, /<span>评级<\/span><\/dt><dd>S 级 · 心灵感应<\/dd>/);
  // 逐轮回顾：一轮一页 + 翻页器
  assert.match(html, /<details class="surface-block result-votes blitz-review" open>/);
  assert.match(html, /data-review-carousel/);
  assert.equal(html.match(/class="insane-review-page blitz-review-page"/g).length, 4);
  assert.match(html, /data-review-step="-1" aria-label="上一轮" disabled/);
  assert.match(html, /data-review-count aria-live="polite">1 \/ 4</);
  assert.match(html, /第 4 轮<\/span><span class="blitz-review-verdict is-hit">[\s\S]*?撞上了/);
  assert.match(html, /class="blitz-review-verdict">[\s\S]*?未相遇/);
  assert.match(html, /id="result-rematch"/);
  assert.doesNotMatch(html, /投票记录|result-vote-records|result-path/);
  // 名字与词都转义
  assert.doesNotMatch(html, /<script>|<tag>/);
  assert.match(html, /甲&lt;script&gt;/);
  assert.match(html, /黎明&lt;tag&gt;/);
  for (const [, attrs] of html.matchAll(/<button\b([^>]*)>/g)) assert.match(attrs, /\btype="button"/);
  assert.doesNotMatch(html, /<path\b/i);
});

test('结算页：打满 12 轮断电时给出断电文案与 D 档徽章', () => {
  const room = blackoutRoom();
  assert.equal(resultSummary(room), '打满 12 轮仍未相遇，本局极速断电。');
  const html = resultMarkup({ room, uid: 'u1' });
  assert.match(html, /极速断电/);
  assert.match(html, /data-grade="D"/);
  assert.match(html, /<span>消耗轮数<\/span><\/dt><dd>12 \/ 12 轮<\/dd>/);
  assert.match(html, /<span>评级<\/span><\/dt><dd>极速断电<\/dd>/);
});

test('结算页：rematch 阶段保留评级与重赛投票区', () => {
  const html = resultMarkup({
    room: blitzRoom({
      phase: 'rematch',
      rematchDeadline: Date.now() + 30000,
      rematchEligibleUids: ['u1', 'u2'],
      rematchVotes: { u1: 'rematch' }
    }),
    uid: 'u1'
  });
  assert.match(html, /data-screen="rematch"/);
  assert.match(html, /blitz-grade-badge/);
  assert.doesNotMatch(html, /result-vote-records/);
});

test('结算页：缺 modeDetails 时按轮数回算评级，用时缺失显示占位', () => {
  for (const [rounds, tier, label] of [
    [1, 'S', 'S 级 · 心灵感应'],
    [3, 'S', 'S 级 · 心灵感应'],
    [4, 'A', 'A 级 · 默契闪现'],
    [6, 'B', 'B 级 · 渐入佳境'],
    [9, 'C', 'C 级 · 终成正果'],
    [12, 'C', 'C 级 · 终成正果']
  ]) {
    const history = Array.from({ length: rounds }, (_, index) => ({
      n: index + 1,
      words: { u1: '星', u2: '星' },
      marks: {},
      outcome: index === rounds - 1 ? 'exact' : 'miss'
    }));
    const html = resultMarkup({
      room: blitzRoom({
        round: rounds,
        blitz: { blitzStartedAt: 1000, writeSeconds: 8, revealSeconds: 3, maxRounds: 12, durationMs: null, grade: null },
        history
      }),
      uid: 'u1'
    });
    assert.doesNotMatch(html, /NaN|undefined/);
    assert.match(html, new RegExp(`data-grade="${tier}"[\\s\\S]*?${label}`));
    assert.match(html, /<span>总用时<\/span><\/dt><dd>–<\/dd>/);
  }
});

test('档案条：极速闪电字标 + 评级胶囊 + 轮次文案', () => {
  const html = profileMatchMarkup({
    id: 'm-blitz',
    roomCode: '12345',
    mode: 'blitz',
    outcome: 'exact',
    totalRounds: 5,
    convergedRound: 5,
    startedAt: Date.now() - 120000,
    blitz: { grade: 'A', label: 'A 级 · 默契闪现', durationMs: 9300, blitzStartedAt: 1000 },
    players: [{ name: '乙玩家', deleted: false }]
  });
  assert.match(html, /class="profile-match profile-match--insane" data-mode="blitz"/);
  assert.match(html, /5 轮相遇/);
  assert.match(html, /class="profile-match-mode-tag" aria-label="极速闪电"[\s\S]*?insane-mark--blitz[\s\S]*?wm-blitz/);
  assert.match(html, /class="blitz-grade-chip" data-grade="A"/);
  assert.match(html, /12345/);
  assert.doesNotMatch(html, /<path\b/i);

  const blackout = profileMatchMarkup({
    id: 'm-bz-out',
    roomCode: '12345',
    mode: 'blitz',
    outcome: 'none',
    totalRounds: 12,
    startedAt: Date.now() - 120000,
    blitz: { grade: 'D', label: '极速断电', durationMs: 132000, blackout: true },
    players: [{ name: '乙玩家', deleted: false }]
  });
  assert.match(blackout, /12 轮极速断电/);
  assert.match(blackout, /class="blitz-grade-chip" data-grade="D"/);
});

test('历史详情：深色英雄区、成绩条与逐轮回顾，模式格标注评级', () => {
  const detail = {
    match: {
      id: 'm-bz-detail',
      roomCode: '24680',
      mode: 'blitz',
      maxRounds: 12,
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
  assert.match(html, /class="page match-detail-page match-detail-page--insane match-detail-page--blitz" data-screen="match-detail" data-mode="blitz" data-insane="1"/);
  assert.match(html, /class="insane-history-hero blitz-history-hero" data-mode="blitz">\s*<canvas class="insane-history-hero-canvas"/);
  assert.match(html, /class="insane-history-subtitle">A 级 · 默契闪现 · 用时 36\.2 秒 · 9 轮相遇</);
  assert.match(html, /<span>消耗轮数<\/span><\/dt><dd>9 \/ 12 轮<\/dd>/);
  assert.match(html, /<span>轮次<\/span><\/dt><dd>9 \/ 12 轮<\/dd>/);
  assert.doesNotMatch(html, /9 \/ 0/);
  assert.match(html, /has-note">[\s\S]*?极速闪电[\s\S]*?match-fact-note">A 级 · 默契闪现<\/span>/);
  assert.match(html, /<details class="surface-block result-votes blitz-review" open>/);
  assert.doesNotMatch(html, /逐轮投票记录|result-vote-records/);
  assert.match(html, /已注销/);

  // 仅从 rounds.modeDetails 读取（无顶层 match.blitz 时）也能还原评级与用时
  const rawOnly = structuredClone(detail);
  delete rawOnly.match.blitz;
  const rawHtml = matchDetailMarkup(rawOnly);
  assert.match(rawHtml, /A 级 · 默契闪现/);
  assert.match(rawHtml, /用时 36\.2 秒/);
});

test('样式表：极速闪电与狂意详情共用一套深色令牌', () => {
  const css = readFileSync(new URL('../../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.blitz-grade-badge\s*\{/);
  assert.match(css, /body\[data-insane\] \.blitz-grade-badge/);
  assert.match(css, /body:has\(\.match-detail-page\[data-insane\]\)\s*\{[^}]*color-scheme:\s*dark/);
  assert.match(css, /body:has\(\.match-detail-page\[data-mode="blitz"\]\)\s*\{[^}]*--mode-a:\s*#f9d483/);
  assert.match(css, /\.blitz-word-grid\s*\{/);
  assert.match(css, /\.blitz-word-card\.is-hit\s*\{/);
  assert.match(css, /\.profile-match--insane\[data-mode="blitz"\]\s*\{/);
  assert.match(css, /\.profile-match--insane \.blitz-grade-chip\s*\{/);
  assert.match(css, /\.insane-review-pages\s*\{/);
});
