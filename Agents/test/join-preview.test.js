import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parseRoomCode } from '../../public/room-code.js';
import { isInsaneMode, joinRoomModeMarkup, playerItemMarkup, shellMarkup } from '../../public/render.js';

const source = readFileSync(new URL('../../public/app.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const check = source.match(/async function checkJoinInput\([\s\S]*?\n}\n/)[0];

function setup(value, response, initialDataset = {}) {
  const messages = [], number = { textContent: '' }, host = { innerHTML: '' };
  const input = { value, isConnected: true, closest: () => null };
  const calls = [];
  const modal = { dataset: { ...initialDataset }, removeAttribute: () => calls.push('enable'), classList: { add: () => calls.push('open') }, querySelector: () => ({ focus: () => calls.push('focus') }) };
  const elements = { '#join-modal': modal, '#join-host': host, '#join-room-number .room-code-display > span': number, '#join-room-mode': { innerHTML: '' } };
  const context = { markInvalid() {}, MOCK: false, app: { querySelector: (key) => elements[key] }, state: { room: null }, profileOpen: false, pendingJoin: null, pendingConfirm: null, renameOpen: false, inviteTrigger: null, joinCheckVersion: 1, parseRoomCode, isInsaneMode, joinRoomModeMarkup, playerItemMarkup, hydrateAvatars: () => {}, syncModalScrollLock: () => {}, fetch: async () => response };
  context.toast = (message) => messages.push(message);
  runInNewContext(check, context);
  return { context, input, modal, messages, number, host, calls };
}

test('房间预览有效时显示房号、模式与房主，尚未加入，且仅狂意模式写入 data-room-mode', async () => {
  const host = { uid: 'HOST', name: '<房主>', picture: 'https://id.xlumi.cn/api/avatars/u_0123456789abcdef', seat: 0, connected: true };
  const s = setup('http://example.com/?r=12345', { ok: true, json: async () => ({ host, mode: 'impostor' }) });
  await s.context.checkJoinInput(s.input, 1);
  assert.equal(s.number.textContent, '房号 12345');
  assert.match(s.host.innerHTML, /class="player status-host is-host/);
  assert.match(s.host.innerHTML, /&lt;房主&gt;/);
  // 房主有照片时预览就用照片，没有照片才是字母。
  assert.match(s.host.innerHTML, /data-avatar-picture="https:\/\/id\.xlumi\.cn\/api\/avatars\/u_0123456789abcdef"/);
  assert.match(s.context.app.querySelector('#join-room-mode').innerHTML, /思维卧底/);
  assert.equal(s.modal.dataset.roomMode, 'impostor');
  assert.equal(s.context.pendingJoin.code, '12345');
  assert.equal(s.context.pendingJoin.mode, 'impostor');
  assert.deepEqual(s.calls, ['enable', 'open', 'focus']);
  assert.match(shellMarkup(), /data-action="confirm-join"/);
  assert.match(shellMarkup(), /id="join-room-number"><span class="room-code-display"/);
  assert.match(shellMarkup(), /id="join-room-mode" aria-live="polite"/);

  const classic = setup('12345', { ok: true, json: async () => ({ host, mode: 'free' }) }, { roomMode: 'impostor' });
  await classic.context.checkJoinInput(classic.input, 1);
  assert.equal('roomMode' in classic.modal.dataset, false);
});

test('五种狂意房间模式复用各自字标与双圆几何图标，经典模式使用简洁徽标', () => {
  const modes = [
    ['shiritori', '接龙', 'Shiritori'], ['livonym', '即时竞猜', 'Livonym'],
    ['impostor', '思维卧底', 'Impostor'], ['blitz', '极速闪电', 'Blitz'],
    ['bridge', '语义搭桥', 'Bridge']
  ];
  for (const [mode, label, english] of modes) {
    const markup = joinRoomModeMarkup(mode);
    assert.match(markup, new RegExp(`data-mode="${mode}"`));
    assert.ok(markup.includes(label));
    assert.ok(markup.includes(english));
    assert.match(markup, new RegExp(`class="insane-mark insane-mark--${mode}"`));
    assert.match(markup, /join-room-mode-wordmark/);
    assert.ok(markup.indexOf('join-room-mode-wordmark') < markup.indexOf(`<strong>${label}</strong>`));
  }
  assert.match(joinRoomModeMarkup('free'), /join-room-mode--classic[\s\S]*join-room-mode-wordmark--classic[\s\S]*Free[\s\S]*<strong>自由<\/strong>/);
  assert.match(joinRoomModeMarkup('theme'), /join-room-mode--classic[\s\S]*join-room-mode-wordmark--classic[\s\S]*Theme[\s\S]*<strong>主题<\/strong>/);
});

test('无效输入、房间错误和过期查询不会弹出确认框', async () => {
  const invalid = setup('abc', null);
  await invalid.context.checkJoinInput(invalid.input, 1);
  assert.match(invalid.messages[0], /5 位房号/);
  const missing = setup('12345', { ok: false, json: async () => ({ error: '房间已满' }) });
  await missing.context.checkJoinInput(missing.input, 1);
  assert.equal(missing.messages[0], '房间已满');
  const stale = setup('12345', { ok: true, json: async () => ({ host: { uid: 'a' } }) });
  stale.context.joinCheckVersion = 2;
  await stale.context.checkJoinInput(stale.input, 1);
  assert.equal(stale.context.pendingJoin, null);
  assert.deepEqual(stale.calls, []);
});

test('只有点击确认才发送加入请求，取消不发送', async () => {
  const branch = source.match(/if \(button\.dataset\.action === 'cancel-join'\)[\s\S]*?(?=  if \(button\.dataset\.action === 'paste-invite'\))/)[0];
  for (const action of ['cancel-join', 'confirm-join']) {
    const sent = [];
    const context = { app: { querySelector: () => ({ value: '' }) }, button: { dataset: { action } }, pendingJoin: { code: '12345' }, closeJoin() {}, enqueueWrite: (message) => sent.push(message) };
    await runInNewContext(`(async () => {${branch}})()`, context);
    assert.equal(sent.length, action === 'confirm-join' ? 1 : 0);
    if (sent.length) { assert.equal(sent[0].type, 'joinRoom'); assert.equal(sent[0].code, '12345'); }
  }
});

test('输入满五位或粘贴后立即检测，不因停顿检测未完成的房号', () => {
  const fn = source.match(/function checkJoinOnInput\([\s\S]*?\n}\n/)[0];
  const calls = [];
  const context = { joinCheckVersion: 0, parseRoomCode, checkJoinInput: (input, version) => calls.push([input.value, version]) };
  runInNewContext(fn, context);
  context.checkJoinOnInput({ value: '1234' });
  assert.deepEqual(calls, []);
  context.checkJoinOnInput({ value: '12345' });
  context.checkJoinOnInput({ value: 'https://example.com/?r=63068' }, true);
  context.checkJoinOnInput({ value: '错误链接' }, true);
  assert.deepEqual(calls.map(([value]) => value), ['12345', 'https://example.com/?r=63068', '错误链接']);
  assert.equal(context.joinCheckVersion, 4);
});

test('输入错误使用顶部提示，不保留框下错误区域', () => {
  assert.doesNotMatch(source, /#join-error|#join-hint/);
  assert.doesNotMatch(shellMarkup(), /id="join-error"/);
  const branch = source.match(/if \(button\.dataset\.action === 'confirm-join'\)[\s\S]*?(?=  if \(button\.dataset\.action === 'join-recent-room'\))/)[0];
  const messages = [];
  let marked = false;
  const context = { button: { dataset: { action: 'confirm-join' } }, pendingJoin: { code: '12345', passwordEnabled: true }, app: { querySelector: () => ({ value: '12', focus() {} }) }, toast: (message) => messages.push(message), markInvalid: () => { marked = true; }, enqueueWrite: () => assert.fail('非法密码不能提交') };
  runInNewContext(`(() => {${branch}})()`, context);
  assert.deepEqual(messages, ['请输入 6 位数字密码']);
  assert.equal(marked, true);
});
