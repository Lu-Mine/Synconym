import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { insaneMarkup } from '../../public/insane.js';
import { motionTarget, sceneMotion } from '../../public/motion.js';
import {
  blitzMarkup,
  canStartRoom,
  lobbyPlayersMarkup,
  modeWordmarkMarkup,
  roomCapacity,
  settingValueText,
  settingsMarkup,
  stageProgressMarkup
} from '../../public/render.js';

function blitzState(phase = 'bzPlay', extraRoom = {}) {
  return {
    uid: 'u1',
    room: {
      code: '24680',
      mode: 'blitz',
      phase,
      round: 1,
      phaseDeadline: Date.now() + 8000,
      blitz: {
        blitzStartedAt: Date.now() - 1000,
        writeSeconds: 8,
        revealSeconds: 3,
        durationMs: null,
        grade: null
      },
      players: [
        { uid: 'u1', name: '甲玩家', seat: 0, connected: true, typing: false },
        { uid: 'u2', name: '乙玩家', seat: 1, connected: true, typing: true }
      ],
      history: [],
      ...extraRoom
    }
  };
}

test('狂意页已开放极速闪电创建房间，且大厅限制为固定 2 人', () => {
  const insaneSrc = readFileSync(new URL('../../public/insane.js', import.meta.url), 'utf8');
  assert.match(insaneSrc, /id:\s*'blitz'[^\n]*ready:\s*true/);

  const html = insaneMarkup();
  const card = html.match(/<article class="insane-card insane-card--blitz">[\s\S]*?<\/article>/)?.[0];
  assert.ok(card, '缺少 blitz 卡片');
  assert.doesNotMatch(card, /暂未开放/);
  assert.match(card, /<button class="insane-create" type="button" data-action="create-insane-room" data-mode="blitz"/);

  assert.equal(roomCapacity('blitz'), 2);
  const lobby = lobbyPlayersMarkup({
    mode: 'blitz',
    hostUid: 'u1',
    players: [{ uid: 'u1', name: '甲玩家', seat: 0, connected: true, ready: false }]
  }, 'u1');
  assert.match(lobby, /2 人即可开玩/);
  assert.equal(canStartRoom({
    mode: 'blitz',
    hostUid: 'u1',
    players: [
      { uid: 'u1', name: '甲', seat: 0, connected: true, ready: false },
      { uid: 'u2', name: '乙', seat: 1, connected: true, ready: true }
    ]
  }, 'u1'), true);
});

test('motion.js 将 bzPlay 与 bzReveal 纳入 PHASES，转场方向正确', () => {
  const motionSrc = readFileSync(new URL('../../public/motion.js', import.meta.url), 'utf8');
  const phases = motionSrc.match(/const PHASES = \[([^\]]+)\]/)?.[1] || '';
  assert.ok(phases.indexOf("'countdown'") < phases.indexOf("'bzPlay'"));
  assert.ok(phases.indexOf("'bzPlay'") < phases.indexOf("'bzReveal'"));
  assert.ok(phases.indexOf("'bzReveal'") < phases.indexOf("'result'"));

  assert.equal(sceneMotion(motionTarget('countdown'), motionTarget('bzPlay'))?.direction, 1);
  assert.equal(sceneMotion(motionTarget('bzPlay'), motionTarget('bzReveal'))?.direction, 1);
  assert.equal(sceneMotion(motionTarget('bzReveal'), motionTarget('result'))?.direction, 1);
  assert.equal(sceneMotion(motionTarget('bzPlay'), motionTarget('lobby'))?.direction, -1);
});

test('blitz 房间设置展示极速闪电字标、只读规则与密码行，隐藏经典四项设置', () => {
  assert.equal(settingValueText('mode', { mode: 'blitz' }), '极速闪电');

  for (const editable of [true, false]) {
    const html = settingsMarkup({ mode: 'blitz', passwordEnabled: false, password: '' }, editable);
    assert.match(html, /data-mode="blitz"/);
    assert.ok(html.includes(`<span class="insane-mode-row" role="img" aria-label="极速闪电">${modeWordmarkMarkup('blitz')}</span>`));
    assert.match(html, /固定 2 人 · 每轮 8 秒 · 揭晓 3 秒 · 12 轮未相遇即断电/);
    assert.match(html, /password-setting-row/);
    assert.doesNotMatch(html, /id="rounds"|data-segmented="writeSeconds"|data-segmented="prepareSeconds"|data-setting="banRepeat"|描述时限|每人轮数/);
  }
});

test('stageProgressMarkup 对 bzPlay 与 bzReveal 返回两步 写词 → 揭晓', () => {
  const playSteps = stageProgressMarkup('bzPlay');
  assert.deepEqual([...playSteps.matchAll(/<span class="stage-step-label">([^<]+)<\/span>/g)].map((m) => m[1]), ['写词', '揭晓']);
  assert.match(playSteps, /<span class="stage-step is-current" aria-current="step">[\s\S]*?写词/);

  const revealSteps = stageProgressMarkup('bzReveal');
  assert.deepEqual([...revealSteps.matchAll(/<span class="stage-step-label">([^<]+)<\/span>/g)].map((m) => m[1]), ['写词', '揭晓']);
  assert.match(revealSteps, /<span class="stage-step is-current" aria-current="step">[\s\S]*?揭晓/);
});

test('blitzMarkup 在 bzPlay 渲染 8 秒进度条、轮次上限、无提交按钮且保留状态与上一轮', () => {
  const html = blitzMarkup(blitzState('bzPlay'), { draft: '流星' });
  assert.match(html, /class="page writing-page blitz-page" data-role="racer" data-screen="bzPlay" data-room="24680" data-round="1"/);
  assert.match(html, /<section class="writing-stage">[\s\S]*?<div class="blitz-timer-bar"[^>]*role="progressbar"/);
  assert.match(html, /<span class="stage-round">第 1 \/ 12 轮<\/span>/);
  assert.match(html, /id="countdown"/);
  assert.match(html, /id="game-status"/);
  assert.match(html, /id="previous-words"/);
  assert.match(html, /<h1>写下此刻想到的词<\/h1>/);
  assert.match(html, /双方同时写，8 秒后一起揭晓；写一样的词就撞上了。/);
  // 双方状态只报「正在输入」，不泄露对方文本
  assert.match(html, /乙玩家[\s\S]*?正在输入/);
  assert.doesNotMatch(html, /class="blitz-word-value">\S+<\/strong>[\s\S]*?previous-words/);

  const form = html.match(/<form id="word-form"[\s\S]*?<\/form>/)?.[0];
  assert.ok(form, '缺少 #word-form');
  assert.match(form, /<label for="word-input">/);
  assert.match(form, /<input id="word-input"[^>]*value="流星"/);
  assert.match(form, /边打边存，不用回车；8 秒一到自动揭晓。/);
  assert.doesNotMatch(form, /<button/i, 'bzPlay 表单内不允许渲染提交按钮');

  // 不再提供「思考路径」入口：上一轮的词就在场上
  assert.doesNotMatch(html, /data-action="open-path"/);
  const buttons = [...html.matchAll(/<button\b([^>]*)>/g)];
  assert.ok(buttons.length >= 1);
  for (const [, attrs] of buttons) assert.match(attrs, /\btype="button"/);
  assert.doesNotMatch(html, /<path\b/i);
  assert.match(html, /\/icons\.svg#icon-/);

  // 上一轮词卡按座位色渲染，双方各一张
  const round2 = blitzMarkup(blitzState('bzPlay', {
    round: 2,
    history: [{ n: 1, words: { u1: '星光', u2: '月光' }, marks: {}, outcome: 'miss' }]
  }));
  assert.match(round2, /上一轮<\/span><\/h2><span class="blitz-previous-verdict">未相遇<\/span>/);
  assert.match(round2, /class="blitz-word-card is-mine" data-uid="u1"[\s\S]*?星光/);
  assert.match(round2, /class="blitz-word-card" data-uid="u2"[\s\S]*?月光/);
  assert.doesNotMatch(round2, /data-action="open-path"/);
});

test('blitzMarkup 在 bzReveal 展示本轮词卡与 3 秒自动下一轮提示，无投票或准备按钮', () => {
  const html = blitzMarkup(blitzState('bzReveal', {
    round: 2,
    words: { u1: '火箭', u2: '[未提交]' },
    marks: { u2: 'empty' },
    history: [
      { n: 1, words: { u1: '星光', u2: '月光' }, marks: {}, outcome: 'miss' },
      { n: 2, words: { u1: '火箭', u2: '[未提交]' }, marks: { u2: 'empty' }, outcome: 'miss' }
    ]
  }));
  assert.match(html, /data-screen="bzReveal"/);
  assert.doesNotMatch(html, /class="blitz-timer-bar"/);
  assert.doesNotMatch(html, /id="word-form"/);
  assert.match(html, /<h1>还没撞上<\/h1>/);
  assert.match(html, /未相遇，3 秒后自动开始下一轮。/);
  assert.match(html, /class="surface-block blitz-reveal-block"[\s\S]*?火箭[\s\S]*?\[未提交\]/);
  assert.match(html, /id="game-status"/);
  assert.doesNotMatch(html, /id="previous-words"/);
  assert.doesNotMatch(html, /vote-yes|vote-no|break-yes|break-no|game-ready|准备下一轮/);

  // 最后一轮揭晓：提示打满 12 轮即断电
  const lastRound = blitzMarkup(blitzState('bzReveal', {
    round: 12,
    history: Array.from({ length: 12 }, (_, index) => ({
      n: index + 1,
      words: { u1: `甲${index + 1}`, u2: `乙${index + 1}` },
      marks: {},
      outcome: 'miss'
    }))
  }));
  assert.match(lastRound, /打满 12 轮仍未相遇，本局到此断电。/);
  assert.match(lastRound, /第 12 \/ 12 轮/);

  // 对手已离开时不再提示下一轮
  const alone = blitzMarkup(blitzState('bzReveal', {
    round: 2,
    players: [{ uid: 'u1', name: '甲玩家', seat: 0, connected: true }],
    history: [{ n: 2, words: { u1: '火箭' }, marks: {}, outcome: 'miss' }]
  }));
  assert.match(alone, /对手已断开，本轮不计为相遇。/);
});

test('app.js 与 styles.css 实现狂意建房、150ms 节流、保焦点 patch、静默拦截 submit 与进度条样式', () => {
  const app = readFileSync(new URL('../../public/app.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../../public/styles.css', import.meta.url), 'utf8');

  // create-insane-room 对 blitz 沿用统一的建房 payload 并走 insaneTransition
  assert.match(app, /if\s*\(isInsaneMode\(mode\)\)\s*\{\s*insaneTransition\.start\(\{\s*mode,\s*card\s*\}\);/);
  assert.match(app, /if\s*\(\['bzPlay',\s*'bzReveal'\]\.includes\(screen\)\)\s*return blitzMarkup\(state,\s*gameUi\);/);

  // replaceScene 自动聚焦 #word-input
  assert.match(app, /if\s*\(nextScreen === 'bzPlay'\)[\s\S]*?stage\.querySelector\('#word-input'\)[\s\S]*?input\.focus\(\)/);

  // #word-form submit 在 bzPlay 静默返回，compositionend 传入 force
  assert.match(app, /event\.target\.id === 'word-form'[\s\S]*?if\s*\(state\.room\?\.phase === 'bzPlay'\)\s*return;/);
  assert.match(app, /if\s*\(event\.target\.id === 'word-input'\)\s*acceptWordInput\(event\.target,\s*state\.room\?\.phase === 'bzPlay'\);/);

  // styles.css 包含 .blitz-timer-bar、#f9d483 / #ff9f8d 与 reduced-motion 规则
  assert.match(css, /\.blitz-timer-bar\s*\{/);
  assert.match(css, /\.blitz-timer-fill\s*\{[\s\S]*#f9d483[\s\S]*#ff9f8d/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.blitz-timer-fill\s*\{\s*transition:\s*none;\s*\}/);

  // 运行时验证 sendTyping(bzPlay 150ms + force) 与 patchSameScene(不重建 #word-input)
  const sendTypingMatch = app.match(/function sendTyping\(force = false\)[\s\S]*?\n\}/);
  const patchSameSceneMatch = app.match(/function patchSameScene\(stage, nextScreen\)[\s\S]*?\n\}/);
  const updateCountdownMatch = app.match(/function updateCountdown\(\)[\s\S]*?\n\}/);
  assert.ok(sendTypingMatch && patchSameSceneMatch && updateCountdownMatch);

  const sent = [];
  const scheduled = [];
  let now = 1000;
  let cleared = 0;

  const oldStatus = { innerHTML: 'old-status' };
  const oldPrevious = { innerHTML: 'old-prev' };
  const wordInput = { id: 'word-input', value: '星' };
  const pageNode = {
    dataset: { screen: 'bzPlay', room: '24680', round: '1' },
    querySelector(sel) {
      if (sel === '#game-status') return oldStatus;
      if (sel === '#previous-words') return oldPrevious;
      if (sel === '#word-input') return wordInput;
      return null;
    }
  };
  const stageNode = {
    querySelector(sel) {
      return sel === '.blitz-page' ? pageNode : null;
    }
  };
  const patchedNodes = [];
  const barAttrs = new Map();
  const barClasses = new Set();
  const barStyle = new Map();
  const countdownEl = { textContent: '', parentElement: { classList: { toggle() {} } } };
  const barEl = {
    style: { setProperty: (k, v) => barStyle.set(k, v) },
    setAttribute: (k, v) => barAttrs.set(k, v),
    classList: { toggle: (k, on) => (on ? barClasses.add(k) : barClasses.delete(k)) }
  };

  const sandbox = {
    state: blitzState('bzPlay', { phaseDeadline: 5000 }),
    gameUi: { draft: '星', submitted: false },
    typingTimer: null,
    lastTypingAt: 0,
    countdownTimer: null,
    finalTypingSent: false,
    lastRenderedScreen: 'bzPlay',
    WebSocket: { OPEN: 1 },
    socket: { ws: { readyState: 1 }, send: (msg) => sent.push(msg) },
    Date: { now: () => now },
    setTimeout: (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; },
    clearTimeout: () => { cleared += 1; },
    setInterval: () => 1,
    clearInterval: () => {},
    gameNow: () => now,
    countdownState: () => ({ seconds: 4, grace: false, urgent: false }),
    updateStartCountdown: () => {},
    blitzMarkup: () => '<div class="blitz-page"><ul id="game-status">new-status</ul><div id="previous-words">new-prev</div><form id="word-form"><input id="word-input"></form></div>',
    patchMarkup: (target, html) => { patchedNodes.push(target); target.innerHTML = html; },
    hydrateAvatars: () => {},
    document: {
      createElement() {
        return {
          _html: '',
          set innerHTML(v) { this._html = v; },
          get content() {
            return {
              querySelector(sel) {
                if (sel === '#game-status') return { innerHTML: 'new-status' };
                if (sel === '#previous-words') return { innerHTML: 'new-prev' };
                return null;
              }
            };
          }
        };
      },
      querySelector(sel) {
        if (sel === '#countdown') return countdownEl;
        if (sel === '.blitz-timer-bar') return barEl;
        return null;
      }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(`${sendTypingMatch[0]}\n${patchSameSceneMatch[0]}\n${updateCountdownMatch[0]}`, sandbox);

  // 1) 初次输入立即发送，50ms 内再次输入触发 150ms 尾随节流（剩余 100ms），compositionend(force=true) 在 105ms 边界后立即发
  sandbox.sendTyping(false);
  assert.equal(sent.length, 1);
  now += 50;
  sandbox.gameUi.draft = '星河';
  sandbox.sendTyping(false);
  assert.equal(sent.length, 1);
  assert.equal(scheduled.at(-1).ms, 100);
  now += 60; // 共经过 110ms > 105ms，模拟中文输入法选词上屏
  sandbox.gameUi.draft = '银河';
  sandbox.sendTyping(true);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].word, '银河');

  // 2) patchSameScene 只更新 #game-status 与 #previous-words，绝不碰 #word-input 或 stage 整页
  const ok = sandbox.patchSameScene(stageNode, 'bzPlay');
  assert.equal(ok, true);
  assert.deepEqual(patchedNodes, [oldStatus, oldPrevious]);
  assert.equal(oldStatus.innerHTML, 'new-status');
  assert.equal(oldPrevious.innerHTML, 'new-prev');
  assert.equal(stageNode.querySelector('.blitz-page').querySelector('#word-input'), wordInput);

  // 3) updateCountdown 按服务端 phaseDeadline 同步更新 .blitz-timer-bar 与 #countdown
  now = 3000; // deadline = 5000, remaining = 2000 / 8000 = 0.25
  sandbox.updateCountdown();
  assert.equal(countdownEl.textContent, '4 秒');
  assert.equal(barStyle.get('--blitz-progress'), '0.2500');
  assert.equal(barAttrs.get('aria-valuenow'), '25');
  assert.ok(cleared >= 0);
});
