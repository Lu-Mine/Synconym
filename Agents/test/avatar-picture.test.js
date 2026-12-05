import test from 'node:test';
import assert from 'node:assert/strict';
import { avatarMarkup, profileMarkup, playerItemMarkup } from '../../public/render.js';
import { hydrateAvatars, avatarImageUrl } from '../../public/avatar.js';

// 头像填充只依赖最小 DOM 协议：一个画布和一批 img 节点，无需浏览器运行时。
const PICTURE = 'https://id.xlumi.cn/api/avatars/u_0123456789abcdef';

function stubDocument() {
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      beginPath() {},
      roundRect() {},
      fill() {},
      fillText() {},
      measureText: () => ({ actualBoundingBoxLeft: 0, actualBoundingBoxRight: 10, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 0 })
    }),
    toDataURL: () => 'data:image/png;base64,LETTER'
  };
  return { createElement: () => canvas };
}

function avatarNode(dataset) {
  return { dataset: { ...dataset }, src: '', onerror: null };
}

function hydrate(node) {
  globalThis.document = stubDocument();
  hydrateAvatars({ querySelectorAll: () => [node] });
}

test('带 picture 的玩家输出 data-avatar-picture，且地址经过转义', () => {
  assert.match(avatarMarkup('甲', 'header-avatar', { picture: PICTURE }), /data-avatar-picture="https:\/\/id\.xlumi\.cn\/api\/avatars\/u_0123456789abcdef"/);
  const html = avatarMarkup('甲', '', { picture: 'https://id.xlumi.cn/a?x=1&y="2"' });
  assert.match(html, /data-avatar-picture="https:\/\/id\.xlumi\.cn\/a\?x=1&amp;y=&quot;2&quot;"/);
});

test('没有 picture 的玩家标记与之前一致，不带照片属性', () => {
  const html = avatarMarkup('乙', 'game-status-avatar');
  assert.doesNotMatch(html, /data-avatar-picture/);
  assert.match(html, /data-avatar-name="乙"/);
});

test('已注销的身份不带照片，只留灰底斜杠', () => {
  const html = avatarMarkup('注销用户', '', { deleted: true, picture: PICTURE });
  assert.match(html, /data-avatar-deleted="true"/);
  assert.doesNotMatch(html, /data-avatar-picture/);
});

test('玩家列表与档案把 picture 一路带到标记里', () => {
  const lobby = playerItemMarkup({ uid: 'A7K2M9QX', name: '甲', seat: 0, picture: PICTURE }, { hostUid: 'A7K2M9QX', phase: 'lobby', players: [] }, 'A7K2M9QX', 0);
  assert.match(lobby, new RegExp(`data-avatar-picture="${PICTURE}"`));
  const profile = profileMarkup({ profile: { user: { uid: 'A7K2M9QX', name: '甲', picture: PICTURE, createdAt: 1 }, nameHistory: [], matches: [], page: 1, pageSize: 10, total: 0 } });
  assert.match(profile, new RegExp(`class="avatar profile-avatar" data-avatar-name="甲" data-avatar-tone="[0-3]" data-avatar-picture="${PICTURE}"`));
});

test('hydrate 优先用照片地址，换图后不会被渲染缓存挡住', () => {
  const node = avatarNode({ avatarName: '甲', avatarPicture: PICTURE });
  hydrate(node);
  assert.equal(node.src, PICTURE);

  // 同一个节点的照片换了地址：缓存 key 带 picture，必须重新赋值。
  const next = 'https://id.xlumi.cn/api/avatars/u_fedcba9876543210';
  node.dataset.avatarPicture = next;
  globalThis.document = stubDocument();
  hydrateAvatars({ querySelectorAll: () => [node] });
  assert.equal(node.src, next);
});

test('照片加载失败回退到 canvas 首字母，不留破图', () => {
  const node = avatarNode({ avatarName: '甲', avatarPicture: PICTURE });
  hydrate(node);
  assert.equal(typeof node.onerror, 'function');
  node.onerror();
  assert.match(node.src, /^data:image\/png;base64,/);
});

test('没有照片时仍走 canvas 首字母，且与 avatarImageUrl 一致', () => {
  globalThis.document = stubDocument();
  const node = avatarNode({ avatarName: '乙' });
  hydrateAvatars({ querySelectorAll: () => [node] });
  assert.match(node.src, /^data:image\/png;base64,/);
  assert.equal(node.src, avatarImageUrl('乙', false));
  assert.equal(node.onerror, null);
});
