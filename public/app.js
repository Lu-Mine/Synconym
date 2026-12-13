import { historyQuery, historyFilter, historyHref, parseHistoryTime } from './match-history.js';
import { matchDetailMarkup } from './render.js';
import { Socket } from './ws.js';
import { observeStoryMotion } from './story-motion.js';
import { countdownState, updateStartCountdown, showLaunchCurtain, clearLaunchCurtain, fadeFirstRound } from './countdown.js';
import { motionTarget, sceneMotion, createNavHistory } from './motion.js';
import { patchMarkup } from './dom.js';
import { copyText, readClipboardText } from './clipboard.js';
import { parseRoomCode, sanitizeRoomInput, sanitizeNumericInput } from './room-code.js';
import { observeJoinPlaceholder } from './join-placeholder.js';
import { refreshPlayingCount } from './playing.js';
import { insaneMarkup, INSANE_DEFAULT_MODE, insanePreviewBodyMarkup } from './insane.js';
import { createInsaneBackground } from './insane-background.js';
import { createInsaneTransitionController } from './insane-transition.js';
import { observeInsaneCardMotion } from './insane-card-motion.js';
import { createUpdateWatcher, canApplyNow, updateUrl } from './update-check.js';
import { collectDeviceProfile } from './device.js';
import {
  avatarDetails,
  deviceClaimHint,
  deviceClaimItemsMarkup,
  escapeHtml,
  homeEntryMarkup,
  homeMarkup,
  icon,
  isInsaneMode,
  joinRoomModeMarkup,
  lobbyMarkup,
  lobbyPlayersMarkup,
  playerIdentityMarkup,
  playerItemMarkup,
  privacyMarkup,
  profileMarkup,
  qaMarkup,
  rematchMarkup,
  resultMarkup,
  settingValueMarkup,
  settingsBlockMarkup,
  settingsSummaryText,
  shellMarkup,
  startCountdownMarkup,
  thoughtPathMarkup,
  themeMarkup,
  writingMarkup,
  blitzMarkup,
  livonymMarkup,
  livonymGuessedRowsMarkup,
  roomCapacity,
  canStartRoom
} from './render.js';
import { hydrateAvatars } from './avatar.js';
import { DESCRIBE_LIMIT, cleanDescribe, describeContainsSecret, guessPoints } from './livonym.js';

const MOCK = Boolean(window.__SYNCONYM_MOCK__);
const APP_ROOT = MOCK ? '/__mock/play' : '/';
function syncMockLocation() {
  if (MOCK) window.dispatchEvent(new CustomEvent('synconym-mock-route', { detail: { search: location.search } }));
}
syncMockLocation();
const NUMERIC_SETTINGS = new Set(['maxRounds', 'writeSeconds', 'prepareSeconds', 'describeSeconds', 'roundsPerPlayer']);
const WRITE_COOLDOWN_MS = 520;
// 与 server/livonym.js 的 LIVONYM_GUESS_COOLDOWN_MS 一致：猜错只锁输入框，不扣分。
const GUESS_COOLDOWN_MS = 1500;

const app = document.querySelector('#app');
const toastElement = document.querySelector('#toast');

// 折射层脱离滚动面板，跟随可见入口，不拦截任何交互。
const insaneDistortion = document.createElement('div');
insaneDistortion.className = 'insane-distortion';
insaneDistortion.hidden = true;
insaneDistortion.setAttribute('aria-hidden', 'true');
insaneDistortion.innerHTML = '<svg class="insane-distortion-filter" focusable="false"><filter id="insane-refraction" x="-30%" y="-50%" width="160%" height="200%" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency="0.025 0.075" numOctaves="2" seed="8" result="noise"/><feDisplacementMap in="SourceGraphic" in2="noise" scale="24" xChannelSelector="R" yChannelSelector="G"/></filter></svg><i class="insane-portal-pixels"></i>';
document.body.append(insaneDistortion);
const reducedInsaneMotion = matchMedia('(prefers-reduced-motion: reduce)');
const insaneBackground = createInsaneBackground();
let pendingInsaneReveal = null;
let pendingInsaneReturn = false;
const insaneTransition = createInsaneTransitionController({
  onReveal() {
    if (pendingInsaneReturn) {
      render({ forceFull: true, skipTransition: true });
      return;
    }
    if (!pendingInsaneReveal) return;
    const { initialSync } = pendingInsaneReveal;
    pendingInsaneReveal = null;
    render({ forceFull: true, initialSync, skipTransition: true });
  },
  onDone() {
    pendingInsaneReveal = null;
    pendingInsaneReturn = false;
  }
});
let distortedPortal = null;
function syncInsaneDistortion() {
  const portal = [...document.querySelectorAll('.insane-portal')].find((element) => {
    if (element.closest('[inert]') || !element.getClientRects().length) return false;
    const rect = element.getBoundingClientRect();
    const clip = element.closest('.drawer-inner')?.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight
      && (!clip || (rect.top >= clip.top && rect.bottom <= clip.bottom));
  });
  const visible = portal && !reducedInsaneMotion.matches;
  insaneDistortion.hidden = !visible;
  if (distortedPortal && (!visible || distortedPortal !== portal)) distortedPortal.classList.remove('is-distorting');
  distortedPortal = visible ? portal : null;
  if (visible) {
    const phase = performance.now() % 6400;
    const elapsed = phase - 3800;
    const intensity = Math.max(0, Math.min(1, elapsed / 100, (1400 - elapsed) / 100));
    const active = intensity > 0;
    insaneDistortion.style.setProperty('--distortion-intensity', intensity);
    portal.style.setProperty('--distortion-intensity', intensity);
    insaneDistortion.classList.toggle('is-active', active);
    portal.classList.toggle('is-distorting', active);
    const rect = portal.getBoundingClientRect();
    Object.assign(insaneDistortion.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    requestAnimationFrame(syncInsaneDistortion);
  } else {
    setTimeout(syncInsaneDistortion, 150);
  }
}
syncInsaneDistortion();

// 阻止浏览器将界面图片或导航链接作为拖拽对象，保留输入文字拖放。
document.addEventListener('dragstart', (event) => {
  if (event.target instanceof Element && event.target.closest('img, svg, a')) event.preventDefault();
});

let state = { room: null, profile: null, deviceCandidates: null, removed: null };
let awaitingRemoved = false;
// 狂意页的「创建房间」按钮直接开局，用它固定的房间配置。
const INSANE_ROOM_SETTINGS = Object.freeze({
  mode: 'livonym', maxRounds: 12, writeSeconds: 45, prepareSeconds: 30, banRepeat: true,
  describeSeconds: 45, roundsPerPlayer: 1, passwordEnabled: false, password: ''
});

// 狂意页与狂意系列玩法的房间属于同一个狂意场景：共用深色视觉与背景画布。
function isInsaneScene(screen) {
  return screen === 'insane' || isInsaneMode(state.room?.mode);
}

function syncInsaneTheme(nextScreen) {
  const insane = isInsaneScene(nextScreen);
  const mode = state.room?.mode;
  if (insane) document.body.dataset.insane = '';
  else delete document.body.dataset.insane;
  if (insane && isInsaneMode(mode)) document.body.dataset.insaneMode = mode;
  else delete document.body.dataset.insaneMode;
  insaneBackground.setActive(insane);
  insaneBackground.setMode?.(insane && isInsaneMode(mode) ? mode : '', {
    immediate: insaneTransition.isActive() || !currentInsaneScene
  });
  insaneBackground.setGlitch?.(nextScreen === 'insane');
  return insane;
}

function insaneCardMode(card) {
  return card?.className.match(/\binsane-card--([\w-]+)/)?.[1] || '';
}

function syncInsanePreviewDOM(root = app) {
  const layout = root.querySelector('.insane-layout');
  if (!layout) return;
  const previewMode = insaneHoveredMode || insaneSelectedMode || INSANE_DEFAULT_MODE;
  layout.dataset.selected = insaneSelectedMode;
  layout.dataset.preview = previewMode;
  for (const card of layout.querySelectorAll('.insane-card')) {
    const mode = insaneCardMode(card);
    const selected = mode === insaneSelectedMode;
    card.classList.toggle('is-selected', selected);
    card.querySelector('.insane-card-row')?.setAttribute('aria-current', selected ? 'true' : 'false');
  }
  const preview = layout.querySelector('.insane-preview');
  if (!preview || preview.dataset.mode === previewMode) return;
  stopPreviewStoryMotion();
  stopPreviewStoryMotion = () => {};
  const previewCanvas = preview.querySelector(':scope > .insane-preview-canvas');
  preview.className = `insane-preview insane-preview--${previewMode}`;
  preview.dataset.mode = previewMode;
  preview.innerHTML = insanePreviewBodyMarkup(previewMode);
  if (previewCanvas) preview.prepend(previewCanvas);
  hydrateAvatars(preview);
  stopPreviewStoryMotion = observeStoryMotion(preview);
}

let settings = {
  mode: 'free',
  maxRounds: 12,
  writeSeconds: 45,
  prepareSeconds: 30,
  banRepeat: true,
  describeSeconds: 45,
  roundsPerPlayer: 1
};
let homeSettingsOpen = false;
let renameOpen = false;
let profileOpen = new URLSearchParams(location.search).has('me');
let privacyOpen = new URLSearchParams(location.search).has('privacy');
let qaOpen = new URLSearchParams(location.search).has('qa');
let insaneOpen = new URLSearchParams(location.search).has('insane');
let insaneSelectedMode = INSANE_DEFAULT_MODE;
let insaneHoveredMode = null;
// 隐私、Q&A、档案在站内点开时记录逻辑返回栈，「返回」按层级与来源回退（不从 ?me 退回详情）；直接打开链接时退回首页。
function currentNonRoomNavScreen() {
  if (privacyOpen) return 'privacy';
  if (qaOpen) return 'qa';
  if (insaneOpen) return 'insane';
  if (profileOpen) return historyQuery(location.search).id ? 'match-detail' : 'profile';
  return 'home';
}
const navHistory = createNavHistory(currentNonRoomNavScreen());
let navBackInFlight = false;
let navBackTimer;
function stampCurrentHistoryState() {
  history.replaceState(navHistory.stamp(history.state), '', location.href);
}
function pushNavScreen(screen) {
  navHistory.push(screen);
  stampCurrentHistoryState();
}
function syncNavOnPopstate() {
  navBackInFlight = false;
  clearTimeout(navBackTimer);
  const synced = navHistory.syncPop(history.state, currentNonRoomNavScreen());
  if (!synced.known) stampCurrentHistoryState();
}
stampCurrentHistoryState();
let pathOpen = false;
let pathTrigger = null;
let startOpen = false;
let startTrigger = null;
let startBorrowed = null;
let startCleanupTimer;
let stopStartPlaceholder = () => {};
let pendingTransfer = null;
let pendingConfirm = null;
let pendingJoin = null;
let joinCheckVersion = 0;
let inviteTrigger = null;
let toastTimer;
let previousRoomCode = '';
let currentScreen = '';
// 上一帧的狂意场景状态：普通场景与狂意场景互换时播侵蚀过场。
let currentInsaneScene = false;
// 每次渲染自增：用于丢弃 view transition 里尚未执行的过期快照。
let renderGeneration = 0;
let activeSceneTransition;
let currentMotionTarget;
let pendingMotionTarget;
let deferredSceneRender = false;
let deferredForceFull = false;
// 123 的排名位移每次结算只播一次：记住上一次渲染的屏幕与这次结算的分数快照。
let lastScoreRankKey = '';
let lastRenderedScreen = '';
let timeOffset = 0;
const gameNow = () => MOCK && Number.isFinite(state.mockPausedAt ?? state.room?.mockPausedAt) ? (state.mockPausedAt ?? state.room.mockPausedAt) : Date.now() + timeOffset;
let countdownTimer;
let recentRoomTimer;
let idleCountdownTimer;
let idleFlashTimer;
let lastIdleDeadline = 0;
let idleRollTimer;
let stepperAnimation;
let lastWriteAt = 0;
let writeDrainTimer;
const writeQueue = [];
let pendingLobbySettings = null;
let gameUi = { draft: '', submitted: false, voted: false, ready: false };
let typingTimer;
let lastTypingAt = 0;
let finalTypingSent = false;

// 即时竞猜的本地状态：描述草稿、最近被接受的文本、流式文本与抢答结果。
function emptyLivonymUi() {
  return {
    describeText: '', acceptedText: '', describeBlocked: false, describeOver: false,
    guessText: '', guessedOrder: 0, guessPoints: 0, guessCooldownUntil: 0, guessWrong: false,
    guessedWords: [], spectatingUid: null,
    streamText: '', streamRev: 0
  };
}
let livonymUi = emptyLivonymUi();
let describeTimer;
let lastDescribeSentAt = 0;
let guessCooldownTimer;

function livonymPointsFor(order, totalPlayers = 3) {
  return guessPoints(order, totalPlayers);
}

// 快照比本地流式更新新时才回填，避免把刚推送的新文本覆盖成旧值。
function syncLivonymFromState(room) {
  const livonym = room?.livonym;
  if (!livonym) return;
  const rev = livonym.streamRev ?? 0;
  if (rev > livonymUi.streamRev) {
    livonymUi.streamRev = rev;
    livonymUi.streamText = livonym.streamText || '';
  }
  const totalPlayers = livonym.roundGuesserCount ? (livonym.roundGuesserCount + 1) : (room.players?.length || 3);
  const mine = (livonym.guessed || []).find((item) => item.uid === state.uid);
  if (mine) {
    livonymUi.guessedOrder = mine.order;
    livonymUi.guessPoints = livonymPointsFor(mine.order, totalPlayers);
  }
  if (livonym.wrongGuesses && Array.isArray(livonym.wrongGuesses[state.uid])) {
    for (const w of livonym.wrongGuesses[state.uid]) {
      if (!livonymUi.guessedWords.includes(w)) livonymUi.guessedWords.push(w);
    }
  }
  const isDescriber = livonym.describerUid === state.uid;
  if (isDescriber && room.phase === 'lvPlay') {
    const guessedCount = livonym.guessed?.length || 0;
    const guesserCount = livonym.guesserCount ?? (livonym.roundGuesserCount ?? 0);
    const isLocked = Boolean(livonym.locked || (guesserCount > 0 && guessedCount >= guesserCount - 1));
    if (isLocked) {
      const input = app.querySelector('#describe-input');
      if (input && !input.disabled) {
        input.disabled = true;
        input.readOnly = true;
        input.classList.add('is-locked');
      }
      app.querySelector('#describe-form')?.classList.add('is-locked');
      const hint = app.querySelector('#describe-hint .describe-hint-text');
      if (hint) hint.textContent = guessedCount >= guesserCount ? '全员已猜中，描述已锁定' : '只剩一个没猜中了，等等 TA';
    }
  }
}
let roomHistoryGuard = false;

let stopJoinPlaceholder = () => {};
let stopStoryMotion = () => {};
let stopPreviewStoryMotion = () => {};
let stopHowStoryMotion = () => {};
let insaneHowMode = '';
let insaneHowTrigger = null;
let insaneHowCloseTimer;
let stopInsaneCardMotion = () => {};
let awaitingRoomRestore = false;
let restoreStatusTimer;

function finishRoomRestore() {
  awaitingRoomRestore = false;
  clearTimeout(restoreStatusTimer);
}
let connectionStatus = 'connecting';
let pendingRevision = '';

// 发现新版本先记下来：大厅和结算直接换地址重进，对局中留到这一局结束。
function applyPendingUpdate() {
  if (!pendingRevision || !canApplyNow(state.room)) return;
  location.replace(updateUrl(pendingRevision));
}

function noteUpdate(revision) {
  if (pendingRevision) return;
  pendingRevision = revision;
  syncConnectionUI();
  applyPendingUpdate();
}

function syncConnectionUI() {
  const notice = connectionStatus === 'replaced' ? '此身份已在其他页面连接，本页已停止重连。'
    : connectionStatus === 'auth-failed' ? '身份验证失败，已停止重连。请检查本地身份数据。'
    : connectionStatus === 'uid-in-use' ? '此身份仍在其他页面连接，正在等待连接释放并重试。'
    : connectionStatus === 'connected' || connectionStatus === 'connecting' ? ''
    : '连接中断，正在重连。席位按当前阶段保留；重连前暂停操作。';
  const banner = document.querySelector('#connection-status');
  if (banner) {
    banner.textContent = notice || (pendingRevision ? '游戏已更新，本局结束后自动刷新' : '');
    banner.hidden = !banner.textContent;
  }
  app.querySelector('#stage')?.toggleAttribute('inert', connectionStatus !== 'connected');
}

function syncRecentRoomDOM() {
  clearTimeout(recentRoomTimer);
  const button = app.querySelector('#recent-room');
  const recent = state.recentRoom;
  const remaining = Number(recent?.expiresAt) - gameNow();
  if (!button) return;
  button.hidden = !recent || remaining <= 0;
  if (button.hidden) return;
  button.querySelector('strong').textContent = recent.code;
  recentRoomTimer = setTimeout(syncRecentRoomDOM, remaining);
}

function closeConfirm(accepted = false) {
  if (!pendingConfirm) return;
  const { resolve, trigger, cleanup } = pendingConfirm;
  pendingConfirm = null;
  cleanup?.();
  const modal = app.querySelector('#confirm-modal');
  modal?.classList.remove('is-open');
  modal?.setAttribute('inert', '');
  syncModalScrollLock();
  if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  resolve(accepted);
}

function openInvite(url, trigger) {
  const modal = app.querySelector('#invite-modal');
  const input = app.querySelector('#invite-link');
  if (!modal || !input) return;
  inviteTrigger = trigger;
  input.value = url;
  modal.removeAttribute('inert');
  modal.classList.add('is-open');
  syncModalScrollLock();
  input.focus();
  input.select();
}

function closeInvite() {
  if (!inviteTrigger) return;
  const trigger = inviteTrigger;
  inviteTrigger = null;
  const modal = app.querySelector('#invite-modal');
  modal?.classList.remove('is-open');
  modal?.setAttribute('inert', '');
  syncModalScrollLock();
  if (trigger.isConnected) trigger.focus({ preventScroll: true });
}

function closeJoin() {
  if (!pendingJoin) return;
  const trigger = pendingJoin.trigger;
  pendingJoin = null;
  const modal = app.querySelector('#join-modal');
  modal?.classList.remove('is-open');
  modal?.setAttribute('inert', '');
  syncModalScrollLock();
  if (trigger?.isConnected) trigger.focus({ preventScroll: true });
}

// 顶栏「开始游戏」弹窗：首页把现成的入口区借进来，其他页面按当前设置现渲一份
function openStartEntry(trigger) {
  if (startOpen || state.room) return;
  clearStartEntry();
  const modal = app.querySelector('#start-modal');
  const body = app.querySelector('#start-entry');
  if (!modal || !body) return;
  const featured = app.querySelector('#stage .home-page .home-entry');
  if (featured) {
    startBorrowed = { node: featured, parent: featured.parentNode, next: featured.nextSibling };
    body.replaceChildren(featured);
  } else {
    body.innerHTML = homeEntryMarkup(settings, homeSettingsOpen);
    stopStartPlaceholder = observeJoinPlaceholder(body);
    syncRecentRoomDOM();
    refreshPlayingCount(body.querySelector('#playing-count'));
  }
  startOpen = true;
  startTrigger = trigger;
  modal.removeAttribute('inert');
  modal.classList.add('is-open');
  syncModalScrollLock();
  requestAnimationFrame(() => body.querySelector('.create-submit')?.focus({ preventScroll: true }));
}

// 清空弹窗内容。收起草稿时等淡出结束再调用，卡片才不会先塌掉再消失。
function clearStartEntry() {
  clearTimeout(startCleanupTimer);
  startCleanupTimer = undefined;
  stopStartPlaceholder();
  stopStartPlaceholder = () => {};
  app.querySelector('#start-entry')?.replaceChildren();
}

function closeStartEntry({ focus = true, immediate = false } = {}) {
  if (!startOpen) return;
  startOpen = false;
  const modal = app.querySelector('#start-modal');
  const body = app.querySelector('#start-entry');
  modal?.classList.remove('is-open');
  modal?.setAttribute('inert', '');
  // 借来的入口区立即归位，弹窗里留一份快照供淡出使用
  if (startBorrowed) {
    const { node, parent, next } = startBorrowed;
    startBorrowed = null;
    body?.replaceChildren(node.cloneNode(true));
    if (parent?.isConnected) parent.insertBefore(node, next?.isConnected ? next : null);
    else node.remove();
  }
  syncModalScrollLock();
  if (immediate) clearStartEntry();
  else startCleanupTimer = setTimeout(clearStartEntry, 320);
  const trigger = startTrigger;
  startTrigger = null;
  if (focus && trigger?.isConnected) trigger.focus({ preventScroll: true });
}

function markInvalid(input) {
  if (!input) return;
  input.setAttribute('aria-invalid', 'true');
  input.classList.remove('input-shake');
  void input.offsetWidth;
  input.classList.add('input-shake');
}

async function checkJoinInput(input, version) {
  // 顶栏「开始游戏」弹窗里的输入也要能查房，此时 profileOpen 只影响页面本身
  const inStartEntry = Boolean(input.closest('#start-entry'));
  if (!input.isConnected || state.room || (profileOpen && !inStartEntry) || pendingJoin || pendingConfirm || renameOpen || inviteTrigger) return;
  const value = input.value.trim();
  if (!value) return;
  const code = parseRoomCode(value);
  if (!code) { toast('请输入 5 位房号或有效的邀请链接'); markInvalid(input); return; }
  try {
    const response = await fetch(`${MOCK ? '/__mock' : ''}/api/rooms/${code}`, { cache: 'no-store' });
    const data = await response.json();
    if (version !== joinCheckVersion || !input.isConnected || input.value.trim() !== value || state.room || (profileOpen && !inStartEntry) || pendingJoin || pendingConfirm || renameOpen || inviteTrigger) return;
    if (!response.ok) { toast(data.error || '房间不存在或无法加入'); markInvalid(input); return; }
    const modal = app.querySelector('#join-modal');
    const host = app.querySelector('#join-host');
    if (!modal || !host || !data.host) return;
    app.querySelector('#join-room-number .room-code-display > span').textContent = `房号 ${code}`;
    app.querySelector('#join-room-mode').innerHTML = joinRoomModeMarkup(data.mode);
    if (isInsaneMode(data.mode)) modal.dataset.roomMode = data.mode;
    else delete modal.dataset.roomMode;
    host.innerHTML = playerItemMarkup(data.host, { hostUid: data.host.uid, phase: 'lobby' }, '');
    hydrateAvatars(host);
    pendingJoin = { code, trigger: input, passwordEnabled: Boolean(data.passwordEnabled), mode: data.mode || 'free' };
    modal.querySelector('#join-password-fields').hidden = !data.passwordEnabled;
    modal.querySelector('#join-password').value = '';
    modal.removeAttribute('inert');
    modal.classList.add('is-open');
    syncModalScrollLock();
    modal.querySelector(data.passwordEnabled ? '#join-password' : '.button[data-action="cancel-join"]').focus({ preventScroll: true });
  } catch {
    if (version === joinCheckVersion && input.isConnected && !state.room && !profileOpen) toast('无法查询房间，请稍后重试');
  }
}

function requestJoin(code) {
  const input = app.querySelector('#room-code');
  if (!input) return;
  input.value = code;
  checkJoinOnInput(input, true);
}

function checkJoinOnInput(input, pasted = false) {
  const version = ++joinCheckVersion;
  const value = input.value.trim();
  if (pasted || parseRoomCode(value) || (/^[0-9０-９]+$/.test(value) && value.length > 5)) checkJoinInput(input, version);
}

// 档案里的危险操作：都在前台二次确认，文案直接说明后果。
const CONFIRM_COPY = Object.freeze({
  deleteMatch: {
    title: '从我的记录里移除这一局？',
    description: '只从你的档案里移除，同局其他玩家的记录不受影响。之后可以在「已移除的记录」里恢复。',
    accept: '移除这一局'
  },
  clearHistory: {
    title: '清空我的对局记录？',
    description: '所有对局都会从你的档案里移除，同局其他玩家的记录不受影响。之后可以在「已移除的记录」里恢复。',
    accept: '清空记录'
  },
  leaveIdentity: {
    title: '脱离当前身份？',
    description: '这台设备会换成新的 UID 与随机名字。旧身份仍留在服务器上，别的浏览器还能认回它，记录原样保留。',
    accept: '换新身份'
  }
});

function confirmAction(kind) {
  if (pendingConfirm) return Promise.resolve(false);
  const copy = CONFIRM_COPY[kind];
  if (!state.room && !copy) return Promise.resolve(false);
  const modal = app.querySelector('#confirm-modal');
  if (!modal) return Promise.resolve(false);
  const result = state.room ? ['result', 'rematch'].includes(state.room.phase) : false;
  const lobby = state.room?.phase === 'lobby';
  const breaking = kind === 'break';
  modal.querySelector('#confirm-title').textContent = copy ? copy.title
    : breaking ? '确定选择玩崩了？' : result ? '回到主页？' : '退出房间？';
  modal.querySelector('#confirm-description').textContent = copy ? copy.description
    : breaking
      ? '达到半数选择玩崩了，本局将立即结束，且对局记录不会保存。选择后不能更改。'
      : result ? '你将退出本房间，移除重赛资格和已有选择。其他玩家可以继续，不会关闭他们的房间。'
        : lobby ? '你将离开当前房间并回到主页。其他玩家仍可继续留在房间。'
          : '你将主动退出本局并回到主页，席位和参与资格立即移除，不能恢复到已开始的本局。';
  // 多步确认可能把按钮留在禁用态，普通确认要复位。
  const acceptButton = modal.querySelector('[data-action="accept-confirm"]');
  acceptButton.disabled = false;
  modal.querySelector('#confirm-step').hidden = true;
  acceptButton.querySelector('span').textContent = copy ? copy.accept
    : breaking ? '确认玩崩了' : result ? '退出并回主页' : '退出房间';
  const trigger = document.activeElement;
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  pendingConfirm = { resolve, promise, trigger };
  modal.removeAttribute('inert');
  modal.classList.add('is-open');
  syncModalScrollLock();
  modal.querySelector('.button[data-action="cancel-confirm"]').focus({ preventScroll: true });
  return promise;
}

function confirmLeave() { return confirmAction('leave'); }
function confirmBreakVote() { return confirmAction('break'); }

// 这台设备是唯一入口时，脱离等于注销，不可恢复：两次说明 + 一次最终确认，三步各等 3 秒。
const LEAVE_FINAL_STEPS = Object.freeze([
  {
    title: '脱离当前身份？',
    description: '这台设备是当前身份唯一的入口。脱离后没有人能再认回它，它会一并注销：名字变成「注销用户」，你写过的词、标记与投票不再展示，头像变灰，内容显示为 /。这个操作不能撤销。',
    accept: '我明白，继续',
    wait: 3
  },
  {
    title: '真的要这么做吗？',
    description: '没有撤销，没有找回，也没有副本。换过去之后，现在的名字与记录都不再属于你。',
    accept: '仍然继续',
    wait: 3
  },
  {
    title: '最后一次确认',
    description: '按下按钮立即执行。你会以一个新身份重新开始。',
    accept: '脱离并换新身份',
    wait: 3
  }
]);

// 依次走完 steps；任何一步取消都算整个流程被否决。
function confirmSequence(steps) {
  if (pendingConfirm) return Promise.resolve(false);
  const modal = app.querySelector('#confirm-modal');
  if (!modal || !steps.length) return Promise.resolve(false);
  const title = modal.querySelector('#confirm-title');
  const description = modal.querySelector('#confirm-description');
  const stepHint = modal.querySelector('#confirm-step');
  const cancelButton = modal.querySelector('.button[data-action="cancel-confirm"]');
  const acceptButton = modal.querySelector('[data-action="accept-confirm"]');
  const acceptLabel = acceptButton.querySelector('span');
  let index = 0;
  let timer = null;
  const stopWait = () => { if (timer) clearInterval(timer); timer = null; };
  const paint = () => {
    const step = steps[index];
    title.textContent = step.title;
    description.textContent = step.description;
    stepHint.hidden = false;
    stepHint.textContent = `第 ${index + 1} 步，共 ${steps.length} 步`;
    stopWait();
    let left = step.wait || 0;
    acceptButton.disabled = left > 0;
    acceptLabel.textContent = left > 0 ? `请等待 ${left} 秒` : step.accept;
    if (left <= 0) return;
    timer = setInterval(() => {
      left -= 1;
      if (left > 0) { acceptLabel.textContent = `请等待 ${left} 秒`; return; }
      stopWait();
      acceptButton.disabled = false;
      acceptLabel.textContent = step.accept;
    }, 1000);
  };
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  pendingConfirm = {
    resolve, promise, trigger: document.activeElement,
    // 前几步只往下走，最后一步才算同意。
    next: () => {
      if (index < steps.length - 1) { index += 1; paint(); return; }
      closeConfirm(true);
    },
    cleanup: () => { stopWait(); acceptButton.disabled = false; }
  };
  paint();
  modal.removeAttribute('inert');
  modal.classList.add('is-open');
  syncModalScrollLock();
  cancelButton.focus({ preventScroll: true });
  return promise;
}

function confirmLeaveIdentityFinal() { return confirmSequence(LEAVE_FINAL_STEPS); }

window.addEventListener('popstate', async () => {
  closeWrongPopovers();
  if (!state.room) {
    if (typeof insaneTransition !== 'undefined' && insaneTransition.isActive()) {
      pendingInsaneReveal = null;
      pendingInsaneReturn = false;
      insaneTransition.cancel();
    }
    profileOpen = new URLSearchParams(location.search).has('me');
    privacyOpen = new URLSearchParams(location.search).has('privacy');
    qaOpen = new URLSearchParams(location.search).has('qa');
    insaneOpen = new URLSearchParams(location.search).has('insane');
    state.profile = null;
    state.removed = null;
    if (typeof syncNavOnPopstate === 'function') syncNavOnPopstate();
    if (typeof syncMockLocation === 'function') syncMockLocation();
    if (profileOpen && socket.ready) requestProfile(historyQuery(location.search).page);
    render();
    return;
  }
  if (!roomHistoryGuard) return;
  // 先恢复当前历史保护项，再异步确认；取消不导航，确认通过服务端退出。
  history.pushState({ roomGuard: true }, '', location.href);
  if (await confirmLeave()) enqueueWrite({ type: 'leave' });
});

function cleanWord(value) {
  let count = 0;
  let result = '';
  for (const char of value.normalize('NFC')) {
    if (/\s/u.test(char)) { if (result.length < 256) result += ' '; continue; }
    if (!/[\p{Script=Han}\p{L}\p{N}]/u.test(char)) continue;
    const length = [...char.normalize('NFKC')].length;
    if (count + length > 12) continue;
    count += length;
    result += char;
  }
  return result;
}

function sendTyping(force = false) {
  clearTimeout(typingTimer);
  const phase = state.room?.phase;
  if ((phase !== 'writing' && phase !== 'bzPlay') || gameUi.submitted) return;
  const interval = phase === 'bzPlay' ? 150 : 320;
  const minInterval = phase === 'bzPlay' ? 105 : 305;
  const wait = (force ? minInterval : interval) - (Date.now() - lastTypingAt);
  if (wait > 0) { typingTimer = setTimeout(() => sendTyping(force), wait); return; }
  lastTypingAt = Date.now();
  if (socket.ws.readyState === WebSocket.OPEN) socket.send({ type: 'typing', word: gameUi.draft });
}

function acceptWordInput(input, force = false) {
  const before = input.value;
  const cursor = input.selectionStart ?? before.length;
  const cleaned = cleanWord(before);
  if (before !== cleaned) {
    input.value = cleaned;
    const position = cleanWord(before.slice(0, cursor)).length;
    input.setSelectionRange(position, position);
  }
  gameUi.draft = cleaned;
  sendTyping(force);
}

// ── 即时竞猜的输入 ──

function syncDescribeHeight(input) {
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
}

// 字数计数与超限提示：写满后继续打字时整行提示与输入框一起转红。
function syncDescribeMeter(input) {
  if (!input) return;
  const count = app.querySelector('#describe-count');
  if (count) count.textContent = `${[...input.value].length}/${DESCRIBE_LIMIT}`;
  input.closest('.livonym-describe-form')?.classList.toggle('is-over', livonymUi.describeOver);
}

// 描述流：80ms 尾随节流只发最新文本；写谜底本地先拦一次，零延迟也不占带宽。
function sendDescribe(force = false) {
  clearTimeout(describeTimer);
  const room = state.room;
  const livonym = room?.livonym;
  if (!livonym || room.phase !== 'lvPlay') return;
  const guessedCount = livonym.guessed?.length || 0;
  const guesserCount = livonym.guesserCount ?? (livonym.roundGuesserCount ?? 0);
  if (livonym.locked || (guesserCount > 0 && guessedCount >= guesserCount - 1)) return;
  const text = livonymUi.describeText;
  const blocked = describeContainsSecret(text, livonym.secret);
  livonymUi.describeBlocked = blocked;
  app.querySelector('#describe-input')?.classList.toggle('is-blocked', blocked);
  const hint = app.querySelector('#describe-hint');
  const hintText = app.querySelector('#describe-hint .describe-hint-text');
  hint?.classList.toggle('is-blocked', blocked);
  if (hintText) {
    hintText.classList.toggle('is-blocked', blocked);
    hintText.textContent = blocked ? '描述中不能包含秘密词或其变体' : '写出谜底会被拦下；可以分行。';
  }
  if (blocked) return;
  if (text === livonymUi.acceptedText) return;
  const wait = 80 - (Date.now() - lastDescribeSentAt);
  if (!force && wait > 0) {
    describeTimer = setTimeout(() => sendDescribe(), wait);
    return;
  }
  lastDescribeSentAt = Date.now();
  livonymUi.acceptedText = text;
  socket.send({ type: 'livonymStream', text });
}

function acceptDescribeInput(input) {
  const livonym = state.room?.livonym;
  const guessedCount = livonym?.guessed?.length || 0;
  const guesserCount = livonym?.guesserCount ?? (livonym?.roundGuesserCount ?? 0);
  if (livonym?.locked || (guesserCount > 0 && guessedCount >= guesserCount - 1)) return;
  const value = input.value;
  const rawLength = [...cleanDescribe(value, Infinity)].length;
  const cleaned = cleanDescribe(value);
  if (cleaned !== value) {
    const cursor = input.selectionStart ?? value.length;
    const position = cleanDescribe(value.slice(0, cursor)).length;
    input.value = cleaned;
    input.setSelectionRange(position, position);
  }
  // 顶到上限后继续打字置红，删回上限（<=50）立刻恢复。
  livonymUi.describeOver = rawLength > DESCRIBE_LIMIT;
  livonymUi.describeText = cleaned;
  syncDescribeHeight(input);
  syncDescribeMeter(input);
  sendDescribe();
}

// 结束冷却：进度条与计时器一起收掉，换阶段或猜中时都必须走这里。
function clearGuessCooldown() {
  clearTimeout(guessCooldownTimer);
  livonymUi.guessCooldownUntil = 0;
  const form = app.querySelector('#guess-form');
  if (!form) return;
  form.classList.remove('is-cooling');
  form.style.removeProperty('--guess-cooldown');
}

function markGuessAccepted() {
  clearGuessCooldown();
  const form = app.querySelector('#guess-form');
  const input = app.querySelector('#guess-input');
  const button = app.querySelector('#guess-form button');
  const hint = app.querySelector('#guess-hint');
  form?.classList.add('is-correct');
  if (input) input.disabled = true;
  if (button) {
    button.disabled = true;
    button.classList.add('is-correct');
    const label = button.querySelector('span');
    const glyph = button.querySelector('.icon');
    if (label) label.textContent = '正确！';
    // 图标排到文字前面，和站点其它确认按钮保持一致。
    if (glyph && label) button.insertBefore(glyph, label);
  }
  if (hint) hint.textContent = `第 ${livonymUi.guessedOrder} 个猜中，本轮 +${livonymUi.guessPoints} 分`;
}

let pendingGuessInputFocus = false;

function isAnyModalOpen() {
  return Boolean(
    document.querySelector('.rename-modal.is-open, dialog[open], .modal.is-open, [role="dialog"].is-open, .is-modal-open, .confirm-modal')
    || renameOpen || profileOpen || privacyOpen || qaOpen || insaneOpen || Boolean(pendingTransfer)
  );
}

function restorePendingGuessFocus() {
  if (!pendingGuessInputFocus) return;
  if (state.room?.phase !== 'lvPlay' || livonymUi.guessedOrder) {
    pendingGuessInputFocus = false;
    return;
  }
  const input = app.querySelector('#guess-input');
  if (input && !input.disabled && !isAnyModalOpen()) {
    pendingGuessInputFocus = false;
    input.focus();
  }
}

function renderGuessedTags() {
  const container = app.querySelector('#guessed-tags');
  if (!container) return;
  container.innerHTML = (livonymUi.guessedWords || [])
    .map((word) => `<span class="badge tag">${escapeHtml(word)}</span>`)
    .join('');
}

let danmuTrackIndex = 0;
function renderDanmuItem(message) {
  const container = app.querySelector('#livonym-danmu-container, .livonym-danmu-container');
  if (!container || !message?.text) return;
  const isMine = Boolean(message.uid && state.uid && message.uid === state.uid);
  const item = document.createElement('div');
  item.className = isMine ? 'livonym-danmu-item is-mine' : 'livonym-danmu-item';
  danmuTrackIndex = (danmuTrackIndex + 1) % 3;
  item.style.setProperty('--track', danmuTrackIndex);
  if (message.name) {
    const author = document.createElement('span');
    author.innerHTML = playerIdentityMarkup(message.name, { className: 'livonym-danmu-author', picture: message.picture });
    const identity = author.firstElementChild;
    if (identity) item.appendChild(identity);
    const sep = document.createElement('span');
    sep.className = 'livonym-danmu-sep';
    sep.textContent = ':';
    item.appendChild(sep);
  }
  const text = document.createElement('span');
  text.className = 'livonym-danmu-text';
  text.textContent = message.text;
  item.appendChild(text);
  hydrateAvatars(item);
  container.appendChild(item);
  item.addEventListener('animationend', () => item.remove());
  setTimeout(() => item.remove(), 11000);
}

// 猜错冷却 1.5 秒，弹幕冷却 1 秒，不扣分也不计数：整张抢答卡变成从右往左收缩的进度条。
function startGuessCooldown(cooldownMs = GUESS_COOLDOWN_MS) {
  const form = app.querySelector('#guess-form');
  const input = app.querySelector('#guess-input');
  const button = app.querySelector('#guess-form button');
  if (!form || !input) return;
  clearGuessCooldown();
  input.disabled = true;
  if (button) button.disabled = true;
  livonymUi.guessCooldownUntil = Date.now() + cooldownMs;
  form.style.setProperty('--guess-cooldown', `${cooldownMs}ms`);
  // 连续猜错时重启动画，避免第二次沿用上一轮已经播完的进度。
  void form.offsetWidth;
  form.classList.add('is-cooling');
  guessCooldownTimer = setTimeout(() => {
    livonymUi.guessCooldownUntil = 0;
    const currentForm = app.querySelector('#guess-form');
    currentForm?.classList.remove('is-cooling');
    currentForm?.style.removeProperty('--guess-cooldown');
    if (state.room?.phase !== 'lvPlay' || livonymUi.guessedOrder) return;
    const current = app.querySelector('#guess-input');
    const currentButton = app.querySelector('#guess-form button');
    if (currentButton) currentButton.disabled = false;
    if (current) {
      current.disabled = false;
      if (isAnyModalOpen()) {
        pendingGuessInputFocus = true;
      } else {
        pendingGuessInputFocus = false;
        current.focus();
      }
    }
  }, cooldownMs);
}


function coerceSettingValue(key, rawValue, currentTarget) {
  if (key === 'banRepeat') return !currentTarget.banRepeat;
  if (NUMERIC_SETTINGS.has(key)) return Number(rawValue);
  return String(rawValue);
}

function toast(message) {
  clearTimeout(toastTimer);
  toastElement.textContent = message;
  toastElement.classList.add('visible');
  toastTimer = setTimeout(() => toastElement.classList.remove('visible'), 2500);
}

function updateCountdown() {
  clearInterval(countdownTimer);
  if (state.room?.phase === 'lobby' || !state.room) return;
  const tick = () => {
    const phase = state.room?.phase;
    const deadline = Number(state.room?.phaseDeadline);
    const { seconds, grace, urgent } = countdownState(state.room, gameNow());
    if ((phase === 'writing' || phase === 'bzPlay') && deadline > 0 && !finalTypingSent && deadline - gameNow() <= 500) {
      finalTypingSent = true;
      sendTyping(true);
    }
    const element = document.querySelector('#countdown');
    if (element) {
      if (phase === 'countdown') updateStartCountdown(element, seconds, deadline > 0 ? deadline - gameNow() : 5000);
      else element.textContent = seconds === null ? '–' : `${seconds} 秒`;
      element.parentElement?.classList.toggle('urgent', urgent);
      element.parentElement?.classList.toggle('reconnect-grace', grace);
      const hint = document.querySelector('#prepare-grace-hint');
      if (hint) hint.hidden = !grace;
    }
    const bar = document.querySelector('.blitz-timer-bar');
    if (bar) {
      const totalMs = (Number(state.room?.blitz?.writeSeconds) || 8) * 1000;
      const ratio = deadline > 0 ? Math.max(0, Math.min(1, (deadline - gameNow()) / totalMs)) : 0;
      bar.style.setProperty('--blitz-progress', ratio.toFixed(4));
      bar.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
      bar.classList.toggle('is-urgent', urgent);
    }
  };
  tick();
  countdownTimer = setInterval(tick, state.room?.phase === 'bzPlay' ? 100 : 250);
}

function formatClock(seconds) {
  const total = Math.max(0, seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function idleClockText(idleDeadline) {
  const seconds = Math.max(0, Math.ceil((idleDeadline - gameNow()) / 1000));
  return seconds > 0 ? formatClock(seconds) : '即将关闭';
}

// 房间有活动时服务端会顺延 idleDeadline，倒计时借此轻微发光提示"有人动过"
function flashIdleClock(clock) {
  if (!clock) return;
  clearTimeout(idleFlashTimer);
  clock.classList.remove('is-pulsing');
  void clock.offsetWidth; // 强制回流，连续活动时也能重播这次发光
  clock.classList.add('is-pulsing');
  idleFlashTimer = setTimeout(() => clock.classList.remove('is-pulsing'), 1000);
}

const IDLE_DIGIT_CELLS = 3; // 每位只有"上一格 / 当前 / 下一格"，因此永远只滚一格
const IDLE_DIGIT_REST = 1;

function idleDigitOffset(index) {
  return `translateY(${(-index * 100 / IDLE_DIGIT_CELLS).toFixed(4)}%)`;
}

function idleDigitMarkup() {
  const cells = Array.from({ length: IDLE_DIGIT_CELLS }, () => '<span></span>').join('');
  return `<span class="idle-digit" aria-hidden="true"><span class="idle-digit-strip">${cells}</span></span>`;
}

function placeIdleDigit(slot, digit) {
  const strip = slot.querySelector('.idle-digit-strip');
  strip.children[IDLE_DIGIT_REST].textContent = String(digit);
  strip.style.transform = idleDigitOffset(IDLE_DIGIT_REST);
  slot.dataset.digit = String(digit);
}

// 就近翻一位：数值变大就从下方翻上来，变小就从上方翻下来，不滚过中间的数字
function rollIdleDigit(slot, nextDigit, order, animate) {
  if (!slot) return 0;
  const strip = slot.querySelector('.idle-digit-strip');
  const current = Number(slot.dataset.digit || 0);
  if (current === nextDigit) return 0;
  const cells = strip.children;
  strip.getAnimations().forEach((animation) => animation.cancel());
  placeIdleDigit(slot, current); // 打断上一次滚动时先归位到已知数字
  slot.dataset.digit = String(nextDigit);
  if (!animate) {
    placeIdleDigit(slot, nextDigit);
    return 0;
  }
  const forward = (nextDigit - current + 10) % 10;
  const backward = (current - nextDigit + 10) % 10;
  const target = forward <= backward ? IDLE_DIGIT_REST + 1 : IDLE_DIGIT_REST - 1;
  cells[target].textContent = String(nextDigit);
  const delay = order * 70;
  const animation = strip.animate(
    [{ transform: idleDigitOffset(IDLE_DIGIT_REST) }, { transform: idleDigitOffset(target) }],
    { duration: 260, delay, easing: 'cubic-bezier(.3, .7, .25, 1)', fill: 'backwards' }
  );
  animation.onfinish = () => {
    placeIdleDigit(slot, nextDigit);
    animation.cancel();
  };
  return delay + 260;
}

// animate=true 时逐位回滚，返回最后一位滚完所需毫秒数；false 时直接落到新数值
function paintIdleCountdown(element, text, animate) {
  const chars = [...text];
  const digits = chars.filter((ch) => ch >= '0' && ch <= '9');
  // 轮盘上的数字对读屏隐藏；用 aria-label 给它一个正常读数
  element.closest('.idle-clock')
    ?.setAttribute('aria-label', digits.length ? `房间空闲倒计时 ${text}` : `房间空闲${text}`);
  if (!digits.length) {
    element.textContent = text;
    element.dataset.layout = 'text';
    return 0;
  }
  const layout = chars.map((ch) => (ch >= '0' && ch <= '9' ? 'd' : ':')).join('');
  const fresh = element.dataset.layout !== layout;
  if (fresh) {
    element.dataset.layout = layout;
    element.innerHTML = chars.map((ch) => (ch >= '0' && ch <= '9'
      ? idleDigitMarkup()
      : '<span class="idle-sep" aria-hidden="true">:</span>')).join('');
  }
  const slots = element.querySelectorAll('.idle-digit');
  const rolling = animate && !fresh && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let elapsed = 0;
  digits.forEach((ch, index) => {
    if (fresh) placeIdleDigit(slots[index], Number(ch));
    else elapsed = Math.max(elapsed, rollIdleDigit(slots[index], Number(ch), digits.length - 1 - index, rolling));
  });
  return rolling ? elapsed : 0;
}

function updateIdleCountdown() {
  clearInterval(idleCountdownTimer);
  const element = document.querySelector('#idle-countdown');
  const idleDeadline = state.room?.idleDeadline;
  if (!element || !idleDeadline) {
    lastIdleDeadline = 0;
    return;
  }
  const clock = element.closest('.idle-clock');
  if (lastIdleDeadline && idleDeadline - lastIdleDeadline > 200) {
    flashIdleClock(clock);
    const rollMs = paintIdleCountdown(element, idleClockText(idleDeadline), true);
    clearTimeout(idleRollTimer);
    if (rollMs) {
      element.dataset.rolling = 'true';
      idleRollTimer = setTimeout(() => delete element.dataset.rolling, rollMs + 60);
    }
  }
  lastIdleDeadline = idleDeadline;
  const tick = () => {
    const seconds = Math.max(0, Math.ceil((idleDeadline - gameNow()) / 1000));
    // 逐位回滚进行中不刷新数字，避免打断滚动
    if (element.dataset.rolling !== 'true') {
      paintIdleCountdown(element, seconds > 0 ? formatClock(seconds) : '即将关闭', false);
    }
    clock?.classList.toggle('urgent', seconds <= 30);
  };
  tick();
  idleCountdownTimer = setInterval(tick, 500);
}

function refreshTimers() {
  updateCountdown();
  updateIdleCountdown();
}

function animateStepperValue(nextNumber, direction = 1) {
  const output = app.querySelector('#rounds');
  if (!output) return;
  const prevNumber = Number(output.dataset.value || output.textContent);
  if (prevNumber === nextNumber) return;

  stepperAnimation?.cancel();
  output.textContent = String(nextNumber);
  output.dataset.value = String(nextNumber);
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !output.animate) return;
  const distance = direction >= 0 ? 7 : -7;
  stepperAnimation = output.animate([
    { opacity: 0, transform: `translateY(${distance}px)` },
    { opacity: 1, transform: 'translateY(0)' }
  ], { duration: 360, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
}

function patchSettingsDOM(values, editable) {
  for (const group of app.querySelectorAll('.insane-card [data-segmented]')) {
    const name = group.dataset.segmented;
    if (!values[name]) continue;
    const buttons = [...group.querySelectorAll('.segment')];
    const selectedIndex = buttons.findIndex((btn) => String(btn.dataset.value) === String(values[name]));
    if (selectedIndex >= 0) group.style.setProperty('--selected', String(selectedIndex));
    buttons.forEach((btn, idx) => {
      const selected = idx === selectedIndex;
      btn.classList.toggle('selected', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
  }

  const section = app.querySelector('.settings');
  if (!section || section.dataset.editable !== String(editable)
    || section.dataset.mode !== String(values.mode)) return false;
  section.dataset.editable = String(editable);

  for (const group of section.querySelectorAll('[data-segmented]')) {
    const name = group.dataset.segmented;
    const buttons = [...group.querySelectorAll('.segment')];
    const selectedIndex = buttons.findIndex((btn) => String(btn.dataset.value) === String(values[name]));
    if (selectedIndex >= 0) group.style.setProperty('--selected', String(selectedIndex));
    buttons.forEach((btn, idx) => {
      const selected = idx === selectedIndex;
      btn.classList.toggle('selected', selected);
      btn.setAttribute('aria-pressed', String(selected));
      btn.disabled = !editable;
    });
  }

  const output = section.querySelector('#rounds');
  if (output) {
    const currentShown = Number(output.dataset.value || output.textContent);
    if (currentShown !== values.maxRounds) {
      animateStepperValue(values.maxRounds, values.maxRounds > currentShown ? 1 : -1);
    }
  }
  const minusBtn = section.querySelector('[data-step="-1"]');
  const plusBtn = section.querySelector('[data-step="1"]');
  if (minusBtn) minusBtn.disabled = !editable || values.maxRounds <= 4;
  if (plusBtn) plusBtn.disabled = !editable || values.maxRounds >= 20;

  const switchBtn = section.querySelector('#banRepeat');
  if (switchBtn) {
    switchBtn.setAttribute('aria-checked', String(Boolean(values.banRepeat)));
    switchBtn.disabled = !editable;
  }
  const passwordInput = section.querySelector('#room-password');
  if (passwordInput && document.activeElement !== passwordInput) passwordInput.value = values.password || '';

  for (const node of section.querySelectorAll('[data-setting-value]')) {
    const markup = settingValueMarkup(node.dataset.settingValue, values, node.dataset.control);
    if (node.outerHTML !== markup) node.outerHTML = markup;
  }

  const themeHint = section.querySelector('[data-theme-setting-hint]');
  if (themeHint) themeHint.hidden = values.mode !== 'theme';

  const summary = app.querySelector('#settings-summary');
  if (summary) summary.textContent = settingsSummaryText(values);
  return true;
}

function syncHomeDrawerDOM() {
  const drawer = app.querySelector('#home-settings-drawer');
  const trigger = drawer?.querySelector('[data-action="toggle-settings"]');
  const panel = app.querySelector('#home-settings-panel');
  if (!drawer || !trigger || !panel) return;
  drawer.classList.toggle('is-open', homeSettingsOpen);
  panel.classList.toggle('is-open', homeSettingsOpen);
  trigger.setAttribute('aria-expanded', String(homeSettingsOpen));
  panel.toggleAttribute('inert', !homeSettingsOpen);
}

function syncModalScrollLock() {
  document.documentElement.classList.toggle('is-modal-open', renameOpen || Boolean(pendingTransfer) || Boolean(pendingConfirm) || Boolean(pendingJoin) || Boolean(inviteTrigger) || pathOpen || startOpen);
  if (insaneHowMode) document.documentElement.classList.add('is-modal-open');
  if (!isAnyModalOpen()) {
    restorePendingGuessFocus();
  }
}

function closeInsaneHowModal({ focus = true, immediate = false } = {}) {
  clearTimeout(insaneHowCloseTimer);
  stopHowStoryMotion();
  stopHowStoryMotion = () => {};
  const trigger = insaneHowTrigger;
  insaneHowMode = '';
  insaneHowTrigger = null;
  syncModalScrollLock();
  const modal = app.querySelector('#insane-how-modal');
  if (modal) {
    modal.classList.remove('is-open');
    const finish = () => {
      if (insaneHowMode) return;
      modal.hidden = true;
      modal.setAttribute('inert', '');
      const howBody = modal.querySelector('.insane-how-content');
      if (howBody) howBody.innerHTML = '';
      const dialog = modal.querySelector('.insane-how-dialog');
      if (dialog) dialog.style.height = '';
    };
    if (immediate) finish();
    else insaneHowCloseTimer = setTimeout(finish, 220);
  }
  if (focus && trigger?.isConnected) trigger.focus();
}

const INSANE_HOW_MAX_HINTS = {
  livonym: '第 1 名 +3 分，第 2 名 +2 分；猜错冷却 1.5 秒'
};

function syncInsaneHowDialogHeight(dialog, mode = insaneHowMode) {
  if (!dialog) return;
  dialog.style.height = '';
  const body = dialog.querySelector('.insane-preview-body');
  const hint = dialog.querySelector('[data-demo-hint]');
  const prevHint = hint ? hint.textContent : '';
  const maxHint = INSANE_HOW_MAX_HINTS[mode] || hint?.dataset.demoMaxHint;
  if (hint && maxHint) hint.textContent = maxHint;
  const overflow = body ? Math.max(0, body.scrollHeight - body.clientHeight) : 0;
  const maxHeight = Math.ceil(dialog.getBoundingClientRect().height + overflow);
  if (hint) hint.textContent = prevHint;
  if (maxHeight > 0) dialog.style.height = `${maxHeight}px`;
}

function openInsaneHowModal(mode, trigger = null) {
  const modal = app.querySelector('#insane-how-modal');
  const dialog = modal?.querySelector('.insane-how-dialog');
  const howBody = modal?.querySelector('.insane-how-content');
  if (!modal || !dialog || !howBody || !mode) return;
  clearTimeout(insaneHowCloseTimer);
  stopHowStoryMotion();
  stopHowStoryMotion = () => {};
  insaneHowMode = mode;
  insaneHowTrigger = trigger || document.activeElement;
  dialog.className = `rename-dialog insane-how-dialog insane-preview insane-preview--${mode}`;
  dialog.dataset.mode = mode;
  howBody.innerHTML = insanePreviewBodyMarkup(mode);
  hydrateAvatars(dialog);
  modal.hidden = false;
  modal.removeAttribute('inert');
  syncModalScrollLock();
  syncInsaneHowDialogHeight(dialog, mode);
  requestAnimationFrame(() => modal.classList.add('is-open'));
  stopHowStoryMotion = observeStoryMotion(dialog);
  modal.querySelector('.insane-how-close')?.focus();
}

window.matchMedia('(min-width: 1000px)').addEventListener('change', (event) => {
  if (event.matches && insaneHowMode) closeInsaneHowModal({ focus: false, immediate: true });
});
window.addEventListener('resize', () => {
  if (!insaneHowMode) return;
  syncInsaneHowDialogHeight(app.querySelector('#insane-how-modal .insane-how-dialog'), insaneHowMode);
});

function syncRenameModalDOM(focusInput = false) {
  syncModalScrollLock();
  const modal = app.querySelector('#rename-modal');
  if (!modal) return;
  modal.classList.toggle('is-open', renameOpen);
  modal.toggleAttribute('inert', !renameOpen);
  const input = modal.querySelector('#player-name');
  if (input && state.user && document.activeElement !== input) input.value = state.user.name;
  if (renameOpen && focusInput && input) {
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  }
}

function syncTransferModalDOM() {
  syncModalScrollLock();
  const modal = app.querySelector('#transfer-modal');
  if (!modal) return;
  modal.classList.toggle('is-open', Boolean(pendingTransfer));
  modal.toggleAttribute('inert', !pendingTransfer);
  const nameEl = modal.querySelector('#transfer-target-name');
  if (nameEl) nameEl.textContent = pendingTransfer?.name || '';
  if (pendingTransfer) {
    requestAnimationFrame(() => modal.querySelector('[data-action="cancel-transfer"].button')?.focus());
  }
}

// 设备确认浮层：同一台设备上有别的身份、且不该静默沿用时才出现。
function syncDeviceClaim() {
  const modal = app.querySelector('#device-claim-modal');
  if (!modal) return;
  const candidates = state.deviceCandidates?.candidates || [];
  const open = candidates.length > 0 && !state.room;
  modal.classList.toggle('is-open', open);
  modal.toggleAttribute('inert', !open);
  syncModalScrollLock();
  if (!open) return;
  const context = modal.querySelector('#device-claim-context');
  if (context) context.textContent = deviceClaimHint(state.deviceCandidates.reason);
  const list = modal.querySelector('#device-claim-list');
  if (list) { patchMarkup(list, deviceClaimItemsMarkup(candidates)); hydrateAvatars(list); }
  requestAnimationFrame(() => modal.querySelector('[data-action="device-claim-yes"]')?.focus());
}

function syncPathModalDOM(focusClose = false) {
  syncModalScrollLock();
  const modal = app.querySelector('#path-modal');
  if (!modal) return;
  modal.classList.toggle('is-open', pathOpen);
  modal.toggleAttribute('inert', !pathOpen);
  const content = modal.querySelector('#path-content');
  if (pathOpen && content && state.room) { patchMarkup(content, thoughtPathMarkup(state.room)); hydrateAvatars(content); }
  if (pathOpen && focusClose) requestAnimationFrame(() => modal.querySelector('.rename-dialog [data-action="close-path"]')?.focus());
}

function closePath() {
  pathOpen = false;
  syncPathModalDOM();
  if (pathTrigger?.isConnected) pathTrigger.focus();
  else app.querySelector('[data-action="open-path"]')?.focus();
  pathTrigger = null;
}

// 输入框内右侧的“按 … 匹配”只在输入能解析成时间时出现。
function syncHistoryTimeBadge() {
  const input = document.getElementById('history-search-input');
  const box = input?.closest('.history-search-box');
  if (!input || !box) return;
  const time = parseHistoryTime(input.value);
  box.classList.toggle('has-time', Boolean(time));
  const current = document.getElementById('history-search-time');
  if (!time) { current?.remove(); input.style.removeProperty('padding-right'); return; }
  const badge = current || document.createElement('span');
  // 用外层容器宽度判断：输入框宽度会被自己上一次留下的内边距影响
  const boxWidth = box.clientWidth || input.clientWidth;
  // 窄屏收起年份，避免徽标把输入内容挤没
  badge.textContent = `按 ${boxWidth < 360 ? time.short : time.label} 匹配`;
  badge.title = `按 ${time.label} 匹配`;
  badge.id = 'history-search-time';
  badge.className = 'history-search-time';
  badge.style.maxWidth = `${Math.max(96, Math.round(boxWidth * 0.55))}px`;
  if (!current) box.append(badge);
  // 按徽标实际宽度留出内边距，避免长区间被输入内容盖住
  input.style.paddingRight = `${badge.offsetWidth + 24}px`;
}

// 宽度变化时重新选一次徽标文案与留白
window.addEventListener('resize', () => {
  closeWrongPopovers();
  if (app.querySelector('.profile-page')) syncHistoryTimeBadge();
});
window.addEventListener('hashchange', () => closeWrongPopovers());

// 输入即搜：不跳转页面，改完地址后直接向服务端要第一页结果。
let historySearchTimer;
function scheduleHistorySearch(value) {
  clearTimeout(historySearchTimer);
  historySearchTimer = setTimeout(() => {
    const raw = String(value ?? '').trim();
    const params = new URLSearchParams({ me: '' });
    if (raw) params.set('q', raw);
    history.replaceState(navHistory.stamp(history.state), '', `${APP_ROOT}?${params}`);
    syncMockLocation();
    if (socket.ready) requestProfile(1);
    else render();
  }, 240);
}

function requestProfile(page = 1) {
  state.profileError = null;
  const query = historyQuery(location.search);
  if (query.id) { socket.send({ type: 'openMatch', id: query.id }, true); return; }
  query.page = page;
  state.historyQuery = query;
  history.replaceState(navHistory.stamp(history.state), '', `${APP_ROOT}${historyHref(query)}`);
  syncMockLocation();
  socket.send({ type: 'openProfile', page: query.page, filter: historyFilter(query) }, true);
}

function resetToHome() {
  navBackInFlight = false;
  clearTimeout(navBackTimer);
  socket.roomCode = '';
  previousRoomCode = '';
  profileOpen = false;
  privacyOpen = false;
  qaOpen = false;
  insaneOpen = false;
  insaneSelectedMode = INSANE_DEFAULT_MODE;
  insaneHoveredMode = null;
  state.profile = null;
  state.removed = null;
  awaitingRemoved = false;
  if (location.search) history.replaceState(null, '', APP_ROOT);
  navHistory.reset('home');
  stampCurrentHistoryState();
  syncMockLocation();
  render();
}

function goBack() {
  if (navBackInFlight) return;
  const delta = navHistory.backDelta();
  if (delta < 0) {
    navBackInFlight = true;
    clearTimeout(navBackTimer);
    navBackTimer = setTimeout(() => { navBackInFlight = false; }, 500);
    history.go(delta);
    return;
  }
  resetToHome();
}

function openProfile() {
  if (state.room) return;
  const query = historyQuery(location.search);
  if (profileOpen && !query.id) {
    if (!query.raw && query.page <= 1) return;
    history.replaceState(navHistory.stamp(history.state), '', `${APP_ROOT}?me`);
    syncMockLocation();
    requestProfile(1);
    render();
    return;
  }
  privacyOpen = false;
  qaOpen = false;
  insaneOpen = false;
  profileOpen = true;
  state.profile = null;
  state.removed = null;
  awaitingRemoved = false;
  history.pushState({ profile: true }, '', `${APP_ROOT}?me`);
  pushNavScreen('profile');
  syncMockLocation();
  requestProfile(1);
  render();
}

function requestTransfer(player) {
  if (!player || !state.room || state.room.hostUid !== state.uid) return;
  pendingTransfer = { uid: player.uid, name: player.name };
  syncTransferModalDOM();
}

function patchHeaderDOM(inRoom) {
  const user = state.user;
  const headerUser = app.querySelector('#header-user');
  if (headerUser) {
    headerUser.classList.toggle('is-visible', Boolean(user));
    const avatar = headerUser.querySelector('.header-avatar');
    const name = headerUser.querySelector('#header-user-name');
    if (avatar) {
      const userName = user?.name || '';
      const picture = user?.picture || '';
      const details = avatarDetails(userName);
      if (avatar.dataset.avatarName !== userName || (avatar.dataset.avatarPicture || '') !== picture) {
        avatar.dataset.avatarName = userName;
        if (picture) avatar.dataset.avatarPicture = picture;
        else delete avatar.dataset.avatarPicture;
        avatar.removeAttribute('data-rendered-name');
      }
      avatar.dataset.avatarTone = String(details.tone);
      hydrateAvatars(headerUser);
    }
    if (name) name.textContent = user?.name || '';
  }
  const uid = app.querySelector('#rename-uid');
  if (uid) uid.textContent = `UID：${user?.uid || ''}`;
  syncRenameModalDOM(false);
}

function syncSpectateChrome() {
  if (!state.room || state.room.mode !== 'livonym') {
    app.querySelector('#livonym-danmu-container')?.replaceChildren();
  }
  const spectatedPlayer = (state.room?.phase === 'lvPlay' && livonymUi.guessedOrder > 0 && livonymUi.spectatingUid && livonymUi.spectatingUid !== state.uid)
    ? (state.room.players || []).find((p) => p.uid === livonymUi.spectatingUid)
    : null;
  app.querySelector('#spectate-ambient')?.classList.toggle('is-active', Boolean(spectatedPlayer));
  const bar = app.querySelector('#header-spectate-bar');
  if (!bar) return;
  if (spectatedPlayer) {
    const target = bar.querySelector('#header-spectate-target');
    if (target && (target.dataset.uid !== spectatedPlayer.uid || target.dataset.name !== spectatedPlayer.name
      || (target.dataset.picture || '') !== (spectatedPlayer.picture || ''))) {
      target.dataset.uid = spectatedPlayer.uid;
      target.dataset.name = spectatedPlayer.name;
      target.dataset.picture = spectatedPlayer.picture || '';
      target.innerHTML = playerIdentityMarkup(spectatedPlayer.name, { className: 'header-spectate-player', picture: spectatedPlayer.picture });
      hydrateAvatars(bar);
    }
    bar.setAttribute('aria-hidden', 'false');
    bar.classList.add('is-active');
  } else {
    bar.classList.remove('is-active');
    bar.setAttribute('aria-hidden', 'true');
  }
}

function patchLobbyDOM(nextState) {
  const { room, uid } = nextState;
  const page = app.querySelector('.lobby-page');
  if (!page || page.dataset.room !== room.code) return false;

  const host = room.hostUid === uid;
  const me = room.players.find((player) => player.uid === uid);
  const canStart = canStartRoom(room, uid);

  const codeEl = page.querySelector('#lobby-room-code');
  if (codeEl) codeEl.textContent = room.code;

  const countEl = page.querySelector('#player-count');
  if (countEl) countEl.textContent = `${room.players.length} / ${roomCapacity(room.mode)}`;

  // 先量旧位置，再动其它区块，换位动画才能把设置区高度变化也算进去
  const list = page.querySelector('#player-list');
  const firstRects = new Map();
  const departingPlayers = [];
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (list) {
    const nextUids = new Set(room.players.map((player) => player.uid));
    for (const item of list.querySelectorAll('.player[data-uid]')) {
      const rect = item.getBoundingClientRect();
      firstRects.set(item.dataset.uid, rect);
      if (!reducedMotion && !nextUids.has(item.dataset.uid)) departingPlayers.push({ item, rect });
    }
  }
  const activeElementId = document.activeElement?.id;

  // 房主身份变化会改变设置板块结构（可编辑控件 / 只读取值）：就地重建这一块，
  // 不走整页重渲染，玩家列表才能继续用换位动画。
  const settingsBlock = page.querySelector('.settings-block');
  const settingsEditable = settingsBlock?.querySelector('.settings')?.dataset.editable === 'true';
  if (settingsBlock && settingsEditable !== host) {
    settingsBlock.outerHTML = settingsBlockMarkup(room, host);
  }

  const actions = page.querySelector('#lobby-actions');
  if (actions) {
    const primaryAction = actions.querySelector('[data-action="ready"], [data-action="start"]');
    if (host) {
      if (primaryAction?.dataset.action !== 'start') {
        primaryAction?.remove();
        actions.insertAdjacentHTML('afterbegin', `<button class="button primary start-button" type="button" data-action="start" ${canStart ? '' : 'disabled'}>${icon('play')}<span>开始</span></button>`);
      } else {
        primaryAction.disabled = !canStart;
      }
    } else if (primaryAction?.dataset.action !== 'ready') {
      primaryAction?.remove();
      actions.insertAdjacentHTML('afterbegin', `<button class="button ${me?.ready ? 'secondary' : 'primary'} ready-button" type="button" data-action="ready">${me?.ready ? `<span>取消准备</span>${icon('x')}` : `<span>准备</span>${icon('check')}`}</button>`);
    } else if (me) {
      primaryAction.className = `button ${me.ready ? 'secondary' : 'primary'} ready-button`;
      patchMarkup(primaryAction, me.ready ? `<span>取消准备</span>${icon('x')}` : `<span>准备</span>${icon('check')}`);
    }
  }

  if (list) {
    patchMarkup(list, lobbyPlayersMarkup(room, uid));
    hydrateAvatars(list);
    for (const { item, rect } of departingPlayers) {
      const ghost = item.cloneNode(true);
      ghost.removeAttribute('data-uid');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.setAttribute('inert', '');
      Object.assign(ghost.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, margin: '0', zIndex: '11', pointerEvents: 'none' });
      document.body.append(ghost);
      const animation = ghost.animate([
        { opacity: 1, transform: 'translateY(0)' },
        { opacity: 0, transform: 'translateY(8px)' }
      ], { duration: 360, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
      const cleanup = () => ghost.remove();
      setTimeout(cleanup, 600);
      animation.finished.then(cleanup, cleanup);
    }

    for (const item of list.querySelectorAll('.player[data-uid]')) {
      const prev = firstRects.get(item.dataset.uid);
      if (!prev && !reducedMotion) {
        item.classList.add('player-enter');
        requestAnimationFrame(() => requestAnimationFrame(() => item.classList.remove('player-enter')));
      } else if (prev && !reducedMotion) {
        const next = item.getBoundingClientRect();
        const dy = prev.top - next.top;
        if (Math.abs(dy) > 1) {
          item.animate(
            [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
            { duration: 360, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
          );
        }
      }
    }
    if (activeElementId) document.getElementById(activeElementId)?.focus();
  }

  const nameInput = app.querySelector('#player-name');
  if (nameInput && me && document.activeElement !== nameInput) {
    nameInput.value = me.name;
  }

  const effectiveSettings = pendingLobbySettings && host ? pendingLobbySettings : room;
  if (!patchSettingsDOM(effectiveSettings, host)) return false;

  return true;
}

function screenKeyFor(nextState) {
  if (!nextState.room) return privacyOpen ? 'privacy' : qaOpen ? 'qa' : profileOpen ? 'profile' : insaneOpen ? 'insane' : 'home';
  return nextState.room.phase || 'writing';
}

function buildScreenMarkup(screen) {
  if (screen === 'home') return homeMarkup(settings, homeSettingsOpen);
  if (screen === 'profile') return historyQuery(location.search).id ? matchDetailMarkup(state.matchDetail, historyQuery(location.search), state.uid) : profileMarkup({ ...state, historyQuery: historyQuery(location.search) });
  if (screen === 'privacy') return privacyMarkup();
  if (screen === 'qa') return qaMarkup();
  if (screen === 'insane') return insaneMarkup();
  if (screen === 'lobby') return lobbyMarkup(state, renameOpen);
  if (screen === 'countdown') return startCountdownMarkup(state.room);
  if (screen === 'result' || screen === 'rematch' || screen === 'interrupted') return resultMarkup(state);
  if (['lvIntro', 'lvPlay', 'lvScore'].includes(screen)) return livonymMarkup(state, livonymUi);
  if (['bzPlay', 'bzReveal'].includes(screen)) return blitzMarkup(state, gameUi);
  return writingMarkup(state, gameUi);
}

function ensureShell(inRoom) {
  let stage = app.querySelector('#stage');
  // 顶栏的可点区域只在首页出现：进出房间时整块外壳跟着重建一次
  if (!stage || app.querySelector('#site-header')?.dataset.inRoom !== String(inRoom)) {
    app.innerHTML = shellMarkup(inRoom, state.user, renameOpen);
    stage = app.querySelector('#stage');
  }
  patchHeaderDOM(inRoom);
  return stage;
}

function patchSameScene(stage, nextScreen) {
  const resultPage = stage.querySelector('.result-page');
  if (['result', 'rematch'].includes(nextScreen) && resultPage?.dataset.room === state.room?.code) {
    const theme = resultPage.querySelector('#current-theme');
    if (theme) patchMarkup(theme, themeMarkup(state.room));
    const panel = resultPage.querySelector('#result-rematch');
    if (panel) {
      const focusedAction = panel.contains(document.activeElement) ? document.activeElement.dataset.action : null;
      patchMarkup(panel, rematchMarkup(state));
      if (focusedAction) panel.querySelector(`[data-action="${focusedAction}"]:not(:disabled)`)?.focus({ preventScroll: true });
      resultPage.dataset.screen = nextScreen;
      return true;
    }
  }
  // 全量快照不能重建开场舞台，否则会重放动画、闪回数字 5。
  if (nextScreen === 'countdown' && stage.querySelector('.start-countdown')?.dataset.room === state.room?.code) return true;
  if (nextScreen === 'profile' && stage.querySelector('.profile-page')) {
    patchMarkup(stage, buildScreenMarkup('profile'));
    hydrateAvatars(stage);
    syncHistoryTimeBadge();
    return true;
  }
  if (nextScreen === 'home' && stage.querySelector('.home-page') && patchSettingsDOM(settings, true)) {
    syncHomeDrawerDOM();
    syncRecentRoomDOM();
    return true;
  }
  if (nextScreen === 'lobby' && patchLobbyDOM(state)) {
    syncRenameModalDOM(false);
    syncTransferModalDOM();
    return true;
  }
  // lvPlay 期间保留描述框与抢答框节点：只增量更新猜中列表与流式文本。
  if (nextScreen === 'lvPlay') {
    const page = stage.querySelector('.livonym-page');
    if (page?.dataset.screen === 'lvPlay' && page.dataset.room === state.room?.code
      && page.dataset.round === String(state.room.round)) {
      const livonym = state.room.livonym || {};
      const list = page.querySelector('#livonym-guessed');
      const spectateHint = page.querySelector('#livonym-spectate-hint');
      if (spectateHint) spectateHint.hidden = !livonymUi.guessedOrder;
      if (list) {
        list.classList.toggle('is-spectatable', Boolean(livonymUi.guessedOrder));
        // 名次变化会换位：先量旧位置，改写快照后让每一行从原处滑到新处。
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const firstRects = new Map();
        if (!reducedMotion) {
          for (const item of list.querySelectorAll('.livonym-guessed-item[data-uid]')) {
            firstRects.set(item.dataset.uid, item.getBoundingClientRect());
          }
        }
        patchMarkup(list, livonymGuessedRowsMarkup(livonym, state.uid, livonymUi?.spectatingUid, state.room?.players));
        hydrateAvatars(list);
        if (firstRects.size) {
          for (const item of list.querySelectorAll('.livonym-guessed-item[data-uid]')) {
            const prev = firstRects.get(item.dataset.uid);
            if (!prev) {
              item.animate([
                { opacity: 0, transform: 'translateY(8px)' },
                { opacity: 1, transform: 'translateY(0)' }
              ], { duration: 360, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
              continue;
            }
            const dy = prev.top - item.getBoundingClientRect().top;
            if (Math.abs(dy) > 1) {
              item.animate(
                [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
                { duration: 360, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
              );
            }
          }
        }
      }
      // 刷新或重连后快照里可能已经有自己的猜中名次，补上同一套答对反馈，并同步旁观视图。
      if (livonymUi.guessedOrder) {
        const guessForm = page.querySelector('#guess-form');
        if (guessForm) {
          const tpl = document.createElement('template');
          tpl.innerHTML = livonymMarkup(state, livonymUi);
          const freshForm = tpl.content.querySelector('#guess-form');
          if (freshForm) {
            patchMarkup(guessForm, freshForm.innerHTML);
            guessForm.className = freshForm.className;
            hydrateAvatars(guessForm);
          }
        }
        if (!livonymUi.spectatingUid) markGuessAccepted();
        else clearGuessCooldown();
      }
      const describeForm = page.querySelector('#describe-form');
      if (describeForm) {
        const guessedCount = livonym.guessed?.length || 0;
        const guesserCount = livonym.guesserCount ?? (livonym.roundGuesserCount ?? 0);
        const locked = Boolean(livonym.locked || (guesserCount > 0 && guessedCount >= guesserCount - 1));
        if (locked) {
          const tpl = document.createElement('template');
          tpl.innerHTML = livonymMarkup(state, livonymUi);
          const freshDescribe = tpl.content.querySelector('#describe-form');
          if (freshDescribe) {
            describeForm.className = freshDescribe.className;
            const input = describeForm.querySelector('#describe-input');
            if (input) {
              input.disabled = true;
              input.readOnly = true;
              input.classList.add('is-locked');
            }
            describeForm.querySelector('.livonym-lock-banner')?.remove();
            const hintText = describeForm.querySelector('#describe-hint .describe-hint-text');
            const freshHintText = freshDescribe.querySelector('#describe-hint .describe-hint-text');
            if (hintText && freshHintText) hintText.textContent = freshHintText.textContent;
          }
        }
      }
      const count = page.querySelector('#livonym-guessed-count');
      if (count) count.textContent = String((livonym.guessed || []).length);
      const stream = page.querySelector('#livonym-stream-text');
      if (stream && stream.textContent !== livonymUi.streamText) stream.textContent = livonymUi.streamText;
      return true;
    }
  }
  if (nextScreen === 'voting' || nextScreen === 'prepare') {
    const page = stage.querySelector('.writing-page');
    if (page?.dataset.room === state.room?.code && page.dataset.round === String(state.room.round)) {
      patchMarkup(stage, writingMarkup(state, gameUi));
      hydrateAvatars(stage);
      return true;
    }
  }
  if (nextScreen === 'writing' && stage.querySelector('.writing-page')?.dataset.round === String(state.room.round)) {
    const page = stage.querySelector('.writing-page');
    const template = document.createElement('template');
    template.innerHTML = writingMarkup(state, gameUi);
    const fresh = template.content;
    const theme = page?.querySelector('#current-theme');
    if (theme) patchMarkup(theme, themeMarkup(state.room));
    const oldStatus = page?.querySelector('#game-status');
    const newStatus = fresh.querySelector('#game-status');
    if (oldStatus && newStatus) { patchMarkup(oldStatus, newStatus.innerHTML); hydrateAvatars(oldStatus); }
    const oldPrevious = page?.querySelector('#previous-words');
    const newPrevious = fresh.querySelector('#previous-words');
    if (oldPrevious && newPrevious && oldPrevious.innerHTML !== newPrevious.innerHTML) {
      patchMarkup(oldPrevious, newPrevious.innerHTML);
      hydrateAvatars(oldPrevious);
    }
    const input = page?.querySelector('#word-input');
    const button = page?.querySelector('#word-form button');
    const submitted = Boolean(state.room.players?.find((player) => player.uid === state.uid)?.submitted || gameUi.submitted);
    if (input) input.disabled = submitted;
    if (button) { button.disabled = submitted; button.querySelector('span').textContent = submitted ? '已提交，等待其他玩家' : '提交'; }
    return true;
  }
  if (nextScreen === 'bzPlay') {
    const page = stage.querySelector('.blitz-page');
    if (page?.dataset.screen === 'bzPlay' && page.dataset.room === state.room?.code && page.dataset.round === String(state.room.round)) {
      const template = document.createElement('template');
      template.innerHTML = blitzMarkup(state, gameUi);
      const fresh = template.content;
      const oldStatus = page.querySelector('#game-status');
      const newStatus = fresh.querySelector('#game-status');
      if (oldStatus && newStatus) { patchMarkup(oldStatus, newStatus.innerHTML); hydrateAvatars(oldStatus); }
      const oldPrevious = page.querySelector('#previous-words');
      const newPrevious = fresh.querySelector('#previous-words');
      if (oldPrevious && newPrevious && oldPrevious.innerHTML !== newPrevious.innerHTML) {
        patchMarkup(oldPrevious, newPrevious.innerHTML);
        hydrateAvatars(oldPrevious);
      }
      return true;
    }
  }
  if (nextScreen === 'bzReveal') {
    const page = stage.querySelector('.blitz-page');
    if (page?.dataset.screen === 'bzReveal' && page.dataset.room === state.room?.code && page.dataset.round === String(state.room.round)) {
      patchMarkup(stage, blitzMarkup(state, gameUi));
      hydrateAvatars(stage);
      return true;
    }
  }
  const currentPage = stage.querySelector('[data-screen]');
  if (nextScreen === lastRenderedScreen && currentPage
      && (nextScreen === 'profile' || currentPage.dataset.screen === nextScreen)
      && (!state.room || (currentPage.dataset.room === state.room.code
        && (!currentPage.dataset.round || currentPage.dataset.round === String(state.room.round))))) {
    patchMarkup(stage, buildScreenMarkup(nextScreen));
    hydrateAvatars(stage);
    if (nextScreen === 'insane') syncInsanePreviewDOM(stage);
    return true;
  }
  return false;
}

// 123 出现时比较上一轮的排名：按旧名次算出每行原来的位置，让它们从那里滑到新名次。
// 同一次结算可能因快照乱序重画一次，用分数快照做键去重；名次真的变了分数必然不同。
function animateLivonymScoreRank(stage) {
  const list = stage.querySelector('#livonym-scores');
  if (!list) return;
  // 结算页里再重画（快照乱序）不重播：屏幕没变或分数没变都算同一场结算
  const key = `${state.room?.code ?? ''}:${JSON.stringify(state.room?.livonym?.scores || {})}`;
  if (lastRenderedScreen === 'lvScore' || key === lastScoreRankKey) return;
  lastScoreRankKey = key;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const rows = [...list.querySelectorAll('.livonym-score-row[data-uid]')];
  if (rows.length < 2) return;
  const gap = Number.parseFloat(getComputedStyle(list).rowGap) || 0;
  const prevRank = (row) => Number(row.dataset.prevRank) || 0;
  const heights = new Map(rows.map((row) => [row, row.getBoundingClientRect().height]));
  // 上一轮的堆叠位置：同样的一批行按旧名次重新落位
  const offsets = new Map();
  let offset = 0;
  for (const row of [...rows].sort((a, b) => prevRank(a) - prevRank(b))) {
    offsets.set(row, offset);
    offset += heights.get(row) + gap;
  }
  const origin = rows[0].getBoundingClientRect().top;
  for (const row of rows) {
    const dy = origin + offsets.get(row) - row.getBoundingClientRect().top;
    if (Math.abs(dy) > 1) {
      row.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
        { duration: 360, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
      );
    }
  }
}

function replaceScene(stage, nextScreen, generation) {
  closeWrongPopovers();
  const html = buildScreenMarkup(nextScreen);
  if (generation !== renderGeneration) return;
  closeInsaneHowModal({ focus: false, immediate: true });
  stopPreviewStoryMotion();
  stopPreviewStoryMotion = () => {};
  stopStoryMotion();
  stopJoinPlaceholder();
  stopInsaneCardMotion();
  stopInsaneCardMotion = () => {};
  stage.innerHTML = html;
  if (nextScreen === 'home') syncRecentRoomDOM();
  stopJoinPlaceholder = observeJoinPlaceholder(stage);
  if (nextScreen === 'home') refreshPlayingCount(stage.querySelector('#playing-count'));
  stopStoryMotion = observeStoryMotion(stage);
  const storyPages = stage.querySelector('.home-story-pages');
  if (storyPages) syncStoryPagination(storyPages);
  hydrateAvatars(stage);
  syncTransferModalDOM();
  syncDeviceClaim();
  if (nextScreen === 'lvPlay') {
    const input = stage.querySelector('#describe-input');
    if (input) {
      syncDescribeHeight(input);
      syncDescribeMeter(input);
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }
  if (nextScreen === 'bzPlay') {
    const input = stage.querySelector('#word-input');
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }
  if (nextScreen === 'insane') {
    syncInsanePreviewDOM(stage);
    stopInsaneCardMotion = observeInsaneCardMotion(stage);
  } else {
    insaneHoveredMode = null;
    if (stage.querySelector('.insane-history-hero')) {
      stopInsaneCardMotion = observeInsaneCardMotion(stage);
    }
  }
  refreshTimers();
}

function render({ forceFull = false, initialSync = false } = {}) {
  // 重渲染会重建舞台内容，先把借给弹窗的入口区放回原位并清掉淡出快照
  closeStartEntry({ focus: false, immediate: true });
  clearStartEntry();
  if (!state.room || state.room.phase === 'lobby') pathOpen = false;
  const nextScreen = screenKeyFor(state);
  const previousScreen = currentScreen;
  const nextInsaneScene = isInsaneScene(nextScreen);
  const query = historyQuery(location.search);
  const nextMotionTarget = motionTarget(nextScreen, {
    detail: query.id || '', page: state.profile?.page || 1, query: query.q || ''
  });
  // 同一目标的网络回包不能取消捕获或露出未完成的快照；收尾时合并刷新。
  if (activeSceneTransition && !initialSync && !sceneMotion(pendingMotionTarget, nextMotionTarget)) {
    deferredSceneRender = true;
    deferredForceFull ||= forceFull;
    return;
  }
  deferredSceneRender = false;
  deferredForceFull = false;
  const motion = sceneMotion(currentMotionTarget, nextMotionTarget);
  if (nextScreen === 'home' && currentScreen !== 'home') homeSettingsOpen = false;
  syncModalScrollLock();
  const launch = !initialSync && previousScreen === 'countdown' && nextScreen === 'writing';
  if (previousScreen !== nextScreen) clearLaunchCurtain();
  const skipTransition = Boolean(arguments[0]?.skipTransition);
  const shouldTransition = Boolean(
    !skipTransition && !launch && !initialSync && motion && document.startViewTransition
      && !document.documentElement.classList.contains('is-modal-open')
      && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  const generation = ++renderGeneration;
  const applyDOM = () => {
    if (generation !== renderGeneration) return;
    currentMotionTarget = nextMotionTarget;
    const stage = ensureShell(Boolean(state.room));
    syncSpectateChrome();
    if (previousScreen !== nextScreen) closeWrongPopovers();
    if (shouldTransition) document.documentElement.dataset.sceneSnapshot = 'new';
    syncConnectionUI();
    applyPendingUpdate();
    syncPathModalDOM();
    document.body.dataset.scene = nextScreen;

    currentInsaneScene = syncInsaneTheme(nextScreen);
    const patched = !forceFull && patchSameScene(stage, nextScreen);
    if (patched) refreshTimers();
    else replaceScene(stage, nextScreen, generation);
    if (!currentInsaneScene && stage.querySelector?.('.match-detail-page[data-insane]')) {
      const detailPage = stage.querySelector('.match-detail-page[data-insane]');
      insaneBackground.setActive(true);
      insaneBackground.setMode?.(detailPage.dataset.mode || '', { immediate: true });
      insaneBackground.setGlitch?.(false);
    }
    // 123 的排名位移：函数内部去重，结算页里的重画不会重播
    if (nextScreen === 'lvScore') animateLivonymScoreRank(stage);
    lastRenderedScreen = nextScreen;
    if (motion) {
      window.scrollTo(0, 0);
      app.scrollTo(0, 0);
    }
  };
  currentScreen = nextScreen;
  if (!shouldTransition) {
    activeSceneTransition?.skipTransition();
    activeSceneTransition = null;
    delete document.documentElement.dataset.sceneMotion;
    delete document.documentElement.dataset.sceneDirection;
    delete document.documentElement.dataset.sceneSnapshot;
    pendingMotionTarget = null;
    if (launch) showLaunchCurtain();
    applyDOM();
    if (launch) fadeFirstRound(app.querySelector('.writing-page'));
    return;
  }
  activeSceneTransition?.skipTransition();
  const insaneSwitch = nextInsaneScene !== currentInsaneScene;
  document.documentElement.dataset.sceneMotion = insaneSwitch ? 'erosion' : motion.kind;
  document.documentElement.dataset.sceneDirection = motion.direction > 0 ? 'forward' : 'backward';
  document.documentElement.dataset.sceneSnapshot = 'old';
  pendingMotionTarget = nextMotionTarget;
  const transition = document.startViewTransition(applyDOM);
  activeSceneTransition = transition;
  // 被下一次切换 skipTransition 打断时 ready 会 reject，吞掉以免留下未处理的 promise 错误。
  transition.ready.catch(() => {});
  const finish = () => {
    if (activeSceneTransition !== transition) return;
    activeSceneTransition = null;
    delete document.documentElement.dataset.sceneMotion;
    delete document.documentElement.dataset.sceneDirection;
    delete document.documentElement.dataset.sceneSnapshot;
    pendingMotionTarget = null;
    if (deferredSceneRender) {
      const full = deferredForceFull;
      deferredSceneRender = false;
      deferredForceFull = false;
      render({ forceFull: full });
    }
  };
  transition.finished.then(finish, finish);
}

function flushWriteQueue() {
  clearTimeout(writeDrainTimer);
  if (!socket.ready && writeQueue[0]?.type !== 'leave') { writeQueue.length = 0; return; }
  if (!writeQueue.length) return;
  const elapsed = Date.now() - lastWriteAt;
  if (elapsed < WRITE_COOLDOWN_MS) {
    writeDrainTimer = setTimeout(flushWriteQueue, WRITE_COOLDOWN_MS - elapsed);
    return;
  }
  const nextMessage = writeQueue.shift();
  if (nextMessage.type === 'updateSettings') {
    pendingLobbySettings = null;
  }
  lastWriteAt = Date.now();
  socket.send(nextMessage);
  if (writeQueue.length) {
    writeDrainTimer = setTimeout(flushWriteQueue, WRITE_COOLDOWN_MS);
  }
}

function enqueueWrite(message) {
  if (!socket.ready && message.type === 'joinRoom') { socket.send(message); return; }
  if (!socket.ready && !['leave', 'joinRoom'].includes(message.type)) { toast('连接尚未恢复，请稍后重试'); return; }
  if (message.type === 'leave') {
    writeQueue.length = 0;
    pendingLobbySettings = null;
  }
  const coalesceIndex = (message.type === 'updateSettings' || message.type === 'setReady')
    ? writeQueue.findIndex((item) => item.type === message.type)
    : -1;
  if (coalesceIndex >= 0) {
    writeQueue[coalesceIndex] = message;
  } else {
    writeQueue.push(message);
  }
  flushWriteQueue();
}

function scheduleLobbySettingsSync(nextSettings) {
  pendingLobbySettings = nextSettings;
  patchSettingsDOM(nextSettings, true);
  if (nextSettings.passwordEnabled && !/^[0-9]{6}$/.test(nextSettings.password || '')) return;
  enqueueWrite({
    type: 'updateSettings',
    mode: nextSettings.mode,
    maxRounds: nextSettings.maxRounds,
    writeSeconds: nextSettings.writeSeconds,
    prepareSeconds: nextSettings.prepareSeconds,
    banRepeat: nextSettings.banRepeat,
    describeSeconds: nextSettings.describeSeconds,
    roundsPerPlayer: nextSettings.roundsPerPlayer,
    passwordEnabled: Boolean(nextSettings.passwordEnabled), password: nextSettings.password || ''
  });
}

// 先采设备特征再连接：服务端据此认出同一台设备上的其他浏览器。
const deviceProfile = await collectDeviceProfile();
const socket = new Socket({
  device: deviceProfile,
  onConnection(status) {
    connectionStatus = status;
    if (status !== 'connected') {
      closeConfirm(false);
      clearTimeout(typingTimer);
      clearTimeout(describeTimer);
      clearTimeout(writeDrainTimer);
      writeQueue.length = 0;
      pendingLobbySettings = null;
      gameUi.submitted = false; gameUi.voted = false; gameUi.ready = false;
      if (insaneTransition.isActive() && insaneTransition.phase() !== 'sweeping-out') {
        pendingInsaneReveal = null;
        pendingInsaneReturn = false;
        insaneTransition.cancel();
      }
    }
    if (['replaced', 'auth-failed'].includes(status) && awaitingRoomRestore) {
      finishRoomRestore();
      render({ forceFull: true, initialSync: true });
    }
    syncConnectionUI();
  },
  onHello(message) {
    if (message.reborn) toast('原来那个身份已经不在了，给你换了个新身份');
    const code = socket.roomCode;
    if (code && !message.restored) {
      if (awaitingRoomRestore) {
        finishRoomRestore();
        render({ forceFull: true, initialSync: true });
      }
      requestJoin(code);
    }
  },
  onDeviceCandidates(candidates) {
    // 同一台设备上还有别的身份：只在不该静默沿用的时候才会走到这里。
    state.deviceCandidates = candidates;
    syncDeviceClaim();
  },
  onRemovedMatches(removed) {
    if (!profileOpen || historyQuery(location.search).id || (!state.removed && !awaitingRemoved)) return;
    awaitingRemoved = false;
    state.removed = removed;
    render();
  },
  onProfile(profile) {
    if (!profileOpen || historyQuery(location.search).id) return;
    state.profile = profile;
    const query = historyQuery(location.search);
    query.page = profile.page;
    history.replaceState(navHistory.stamp(history.state), '', `${APP_ROOT}${historyHref(query)}`);
    syncMockLocation();
    render();
  },
  onMatchDetail(detail) {
    if (!profileOpen || historyQuery(location.search).id !== detail.id) return;
    state.matchDetail = detail;
    render({ forceFull: true });
  },
  onIdentity(message) {
    state.profile = null;
    state.removed = null;
    awaitingRemoved = false;
    state.deviceCandidates = null;
    syncDeviceClaim();
    if (message?.switched && profileOpen) {
      toast(`已切换至 ${message.name || message.uid}`);
      requestProfile(1);
      return;
    }
    // 换身份后当前页已经是别人的档案了，直接回首页：旧身份若没人认得回来，提示里说清楚。
    profileOpen = false;
    if (location.search) history.replaceState(null, '', APP_ROOT);
    navHistory.reset('home');
    stampCurrentHistoryState();
    syncMockLocation();
    toast(message?.orphaned ? '已脱离旧身份，它没有别的入口，已一并注销' : '已换成新身份');
    render({ forceFull: true, initialSync: true });
    return;
  },
  onState(next, { initialSync = false } = {}) {
    const previous = state.room;
    const nextRoom = next.room;
    const phaseChanged = previous?.code !== nextRoom?.code || previous?.phase !== nextRoom?.phase || previous?.round !== nextRoom?.round;
    if (phaseChanged) {
      closeConfirm(false);
      closeJoin();
      closeInvite();
      clearTimeout(typingTimer);
      clearTimeout(describeTimer);
      clearGuessCooldown();
      livonymUi = emptyLivonymUi();
      writeQueue.splice(0, writeQueue.length, ...writeQueue.filter((item) => !['submitWord', 'vote', 'breakVote', 'ready', 'setReady', 'livonymGuess'].includes(item.type)));
      gameUi = { draft: '', submitted: false, voted: false, ready: false };
      finalTypingSent = false;
      if (previous?.phase === 'voting' && nextRoom && nextRoom.phase !== 'voting') {
        const outcome = nextRoom.outcome || nextRoom.history?.at(-1)?.outcome;
        if (outcome === 'voted') toast('全票通过');
        else if (outcome === 'miss' || nextRoom.phase === 'prepare') toast('未通过');
      }
    }
    const profile = state.profile;
    state = { ...next, profile, matchDetail: state.matchDetail, deviceCandidates: state.deviceCandidates, removed: state.removed };
    if (nextRoom) { profileOpen = false; privacyOpen = false; qaOpen = false; insaneOpen = false; state.profile = null; state.removed = null; awaitingRemoved = false; }
    timeOffset = Number.isFinite(next.serverNow) ? next.serverNow - Date.now() : 0;
    if (next.room) {
      socket.roomCode = next.room.code;
      if (previousRoomCode !== next.room.code) {
        renameOpen = false;
        pendingTransfer = null;
        pendingLobbySettings = null;
        lastIdleDeadline = 0;
        history.replaceState(null, '', `${APP_ROOT}?r=${next.room.code}`);
        syncMockLocation();
        history.pushState({ roomGuard: true }, '', location.href);
        navHistory.advanceRoomGuard();
        roomHistoryGuard = true;
        previousRoomCode = next.room.code;
      }
    } else {
      socket.roomCode = '';
      roomHistoryGuard = false;
      previousRoomCode = '';
      renameOpen = false;
      pendingTransfer = null;
      pendingLobbySettings = null;
      if (previous?.code && isInsaneMode(previous.mode)) {
        insaneOpen = true;
        profileOpen = false;
        state.profile = null;
        history.replaceState({ insane: true }, '', `${APP_ROOT}?insane`);
        navHistory.reset('insane');
        stampCurrentHistoryState();
        syncMockLocation();
        pendingInsaneReturn = insaneTransition.start({ mode: previous.mode, returning: true });
      } else {
        if (previous?.code) insaneOpen = false;
        if (!insaneOpen && !profileOpen && !privacyOpen && !qaOpen && location.search) history.replaceState(null, '', APP_ROOT);
        if (previous?.code) {
          navHistory.reset(currentNonRoomNavScreen());
          stampCurrentHistoryState();
        }
        syncMockLocation();
      }
    }
    syncLivonymFromState(nextRoom);
    if (MOCK) window.dispatchEvent(new CustomEvent('synconym-mock-state', { detail: { room: next.room, uid: next.uid, mockPausedAt: next.mockPausedAt } }));
    finishRoomRestore();
    if (insaneTransition.isActive() && next.room?.mode === insaneTransition.mode()) {
      const transitionPhase = insaneTransition.phase();
      if (transitionPhase === 'sweeping-in' || transitionPhase === 'waiting') {
        pendingInsaneReveal = { initialSync };
        insaneTransition.notifyRoomReady();
      } else {
        render({ initialSync, skipTransition: true });
      }
    } else if (insaneTransition.isActive() && pendingInsaneReturn && !nextRoom) {
      // 过场覆盖旧页面后由控制器回调渲染狂意大厅。
    } else {
      if (insaneTransition.isActive()) {
        pendingInsaneReveal = null;
        pendingInsaneReturn = false;
        insaneTransition.cancel();
      }
      render({ initialSync });
    }
    // 名字或身份变了：档案页跟着刷新一次
    if (profileOpen) requestProfile(state.profile?.page || historyQuery(location.search).page);
  },
  onError(message) {
    if (pendingJoin) {
      if (message.includes('密码')) {
        pendingJoin.passwordEnabled = true;
        app.querySelector('#join-password-fields').hidden = false;
        app.querySelector('#join-password').focus();
      }
    }
    if (profileOpen && !state.room && !historyQuery(location.search).id) {
      state.profileError = message;
      render();
    }
    pendingLobbySettings = null;
    gameUi.submitted = false;
    gameUi.voted = false;
    gameUi.ready = false;
    if (insaneTransition.isActive()) {
      pendingInsaneReveal = null;
      pendingInsaneReturn = false;
      insaneTransition.cancel();
    }
    if (state.room) render();
    else if (insaneOpen) render();
    if (message.includes('密码')) markInvalid(app.querySelector(pendingJoin ? '#join-password' : '#insane-password, #room-password'));
    else if (/词|答案/.test(message)) markInvalid(app.querySelector('#word-input'));
    else if (/名字/.test(message)) markInvalid(app.querySelector('#player-name'));
    toast(message);
  },
  onLivonymStream(message) {
    if (state.room?.phase !== 'lvPlay') return;
    livonymUi.streamText = typeof message.text === 'string' ? message.text : '';
    livonymUi.streamRev = Math.max(livonymUi.streamRev, Number(message.rev) || 0);
    const target = app.querySelector('#livonym-stream-text');
    if (target && target.textContent !== livonymUi.streamText) target.textContent = livonymUi.streamText;
  },
  onLivonymGuessResult(message) {
    if (!message.ok) {
      if (message.reason === 'cooldown') {
        startGuessCooldown(Number(message.cooldownMs) || 1500);
        return;
      }
      if (message.reason === 'danmu') {
        startGuessCooldown(Number(message.cooldownMs) || 1000);
        return;
      }
      if (message.reason === 'wrong') {
        const attempted = message.text || livonymUi.guessText;
        if (attempted && !livonymUi.guessedWords.includes(attempted)) {
          livonymUi.guessedWords.push(attempted);
          renderGuessedTags();
        }
        livonymUi.guessText = '';
        livonymUi.guessWrong = true;
        const input = app.querySelector('#guess-input');
        if (input) {
          input.value = '';
          input.classList.add('input-shake');
          setTimeout(() => input.classList.remove('input-shake'), 400);
        }
        startGuessCooldown(1500);
      }
      return;
    }
    livonymUi.guessedOrder = Number(message.order) || 0;
    const totalPlayers = state.room?.livonym?.roundGuesserCount ? (state.room.livonym.roundGuesserCount + 1) : (state.room?.players?.length || 3);
    livonymUi.guessPoints = Number(message.points) || guessPoints(livonymUi.guessedOrder, totalPlayers);
    livonymUi.guessWrong = false;
    markGuessAccepted();
    render();
  },
  onLivonymGuessed() {},
  onLivonymDanmu(message) {
    renderDanmuItem(message);
  },
  onLivonymBlocked(message) {
    livonymUi.describeText = livonymUi.acceptedText;
    const input = app.querySelector('#describe-input');
    if (input) {
      input.value = livonymUi.describeText;
      input.classList.add('is-blocked');
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      syncDescribeHeight(input);
      livonymUi.describeOver = [...livonymUi.describeText].length > DESCRIBE_LIMIT;
      syncDescribeMeter(input);
      const hint = app.querySelector('#describe-hint');
      const hintText = app.querySelector('#describe-hint .describe-hint-text');
      hint?.classList.add('is-blocked');
      if (hintText) {
        hintText.classList.add('is-blocked');
        hintText.textContent = message.reason === 'tooLong' ? `描述超出 ${DESCRIBE_LIMIT} 字上限` : '描述中不能包含秘密词或其变体';
      }
    }
    if (message.reason === 'tooLong') toast(`描述超出 ${DESCRIBE_LIMIT} 字上限`);
    else toast('描述中不能包含秘密词或其变体');
  },
  onToast: toast
});
if (MOCK) window.addEventListener('synconym-mock-action', (event) => {
  if (event.detail && typeof event.detail.action === 'string') socket.send({ ...event.detail, type: 'mockAction' });
});


awaitingRoomRestore = Boolean(socket.roomCode && socket.uid && !socket.pendingLeave);
if (awaitingRoomRestore) {
  restoreStatusTimer = setTimeout(() => {
    if (awaitingRoomRestore) app.innerHTML = '<p class="restore-status" role="status">正在恢复房间…</p>';
  }, 500);
} else render({ forceFull: true });

function acceptPasswordInput(input) {
  const cursor = input.selectionStart;
  const before = cursor == null ? null : sanitizeNumericInput(input.value.slice(0, cursor), 6).length;
  input.value = sanitizeNumericInput(input.value, 6);
  if (before != null) input.setSelectionRange(before, before);
  if (input.id === 'join-password' || input.id === 'insane-password') return;
  const base = state.room ? (pendingLobbySettings || state.room) : settings;
  const next = { ...base, password: input.value, passwordEnabled: input.value.length > 0 };
  if (state.room) scheduleLobbySettingsSync(next);
  else settings = next;
}

app.addEventListener('invalid', (event) => markInvalid(event.target), true);
app.addEventListener('focusout', (event) => {
  if (['room-password', 'join-password', 'insane-password'].includes(event.target.id) && event.target.value && !/^[0-9]{6}$/.test(event.target.value)) markInvalid(event.target);
});
app.addEventListener('input', (event) => {
  event.target.removeAttribute('aria-invalid');
  event.target.classList.remove('input-shake');
  if (event.target.id === 'history-search-input') {
    syncHistoryTimeBadge();
    if (!event.isComposing) scheduleHistorySearch(event.target.value);
  }
  if (['room-password', 'join-password', 'insane-password'].includes(event.target.id) && !event.isComposing) acceptPasswordInput(event.target);
});

app.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!socket.ready) { toast('连接尚未恢复，请稍后重试'); return; }
  if (event.target.id === 'create-form') {
    if (settings.passwordEnabled && !/^[0-9]{6}$/.test(settings.password || '')) { markInvalid(app.querySelector('#room-password')); toast('请输入 6 位数字密码'); return; }
    enqueueWrite({ type: 'createRoom', ...settings });
  } else if (event.target.id === 'join-form') {
    const input = event.target.querySelector('#room-code');
    if (input) checkJoinOnInput(input, true);
  } else if (event.target.id === 'rename-form') {
    const input = app.querySelector('#player-name');
    const name = input?.value.trim() || '';
    if (!name || [...name].length > 12) { markInvalid(input); toast('请输入 1–12 个字符的名字'); return; }
    renameOpen = false;
    syncRenameModalDOM(false);
    enqueueWrite({ type: 'rename', name });
  } else if (event.target.id === 'word-form') {
    if (state.room?.phase === 'bzPlay') return;
    if (state.room?.phase === 'writing') {
      const input = app.querySelector('#word-input');
      if (input && !input.disabled) {
        acceptWordInput(input);
        if (!gameUi.draft.trim()) { markInvalid(input); toast('请输入 1–12 个汉字、字母或数字'); return; }
        clearTimeout(typingTimer);
        gameUi.submitted = true;
        enqueueWrite({ type: 'submitWord', word: gameUi.draft });
        render();
      }
    }
  } else if (event.target.id === 'guess-form' && state.room?.phase === 'lvPlay') {
    const input = app.querySelector('#guess-input');
    if (!input || input.disabled) return;
    const rawVal = input.value.trim();
    if (!rawVal) return;
    const targetLength = state.room?.livonym?.secretLength || [...(state.room?.livonym?.secret || '')].length;
    const isPunctuationOrSymbol = /[^\p{Script=Han}\p{L}\p{N}]/u.test(rawVal);
    const isDanmu = isPunctuationOrSymbol || (targetLength > 0 && [...rawVal].length !== targetLength);

    if (!isDanmu) {
      const guess = cleanWord(rawVal).trim();
      if (!guess) { markInvalid(input); toast('输入 1–12 个汉字、字母或数字'); return; }
      if (livonymUi.guessedWords.includes(guess) || livonymUi.guessedWords.includes(rawVal)) {
        toast('这个词已经猜过了');
        input.value = '';
        return;
      }
      livonymUi.guessText = guess;
      input.classList.remove('input-shake');
      socket.send({ type: 'livonymGuess', text: guess });
    } else {
      socket.send({ type: 'livonymDanmu', text: rawVal });
      input.value = '';
      startGuessCooldown(1000);
    }
  }
});

function applyRoomPaste(input, text) {
  const code = parseRoomCode(text);
  if (!code) {
    ++joinCheckVersion;
    toast('请输入 5 位房号或有效的邀请链接');
    markInvalid(input);
    return;
  }
  input.value = code;
  checkJoinOnInput(input, true);
}

app.addEventListener('paste', (event) => {
  if (event.target.id !== 'room-code') return;
  event.preventDefault();
  applyRoomPaste(event.target, event.clipboardData?.getData('text/plain') || '');
});

app.addEventListener('input', (event) => {
  if (event.target.id === 'room-code' && !event.isComposing) {
    const input = event.target;
    const cursor = input.selectionStart;
    const before = cursor == null ? null : sanitizeRoomInput(input.value.slice(0, cursor)).length;
    input.value = sanitizeRoomInput(input.value);
    if (before != null) input.setSelectionRange(before, before);
    checkJoinOnInput(input);
  }
  if (event.target.id === 'word-input' && !event.isComposing) acceptWordInput(event.target);
  if (event.target.id === 'describe-input' && !event.isComposing) acceptDescribeInput(event.target);
});

app.addEventListener('compositionend', (event) => {
  if (['room-password', 'join-password', 'insane-password'].includes(event.target.id)) acceptPasswordInput(event.target);
  if (event.target.id === 'room-code') {
    event.target.value = sanitizeRoomInput(event.target.value);
    checkJoinOnInput(event.target);
  }
  if (event.target.id === 'word-input') acceptWordInput(event.target, state.room?.phase === 'bzPlay');
  if (event.target.id === 'describe-input') acceptDescribeInput(event.target);
});

app.addEventListener('keydown', (event) => {
  if (pendingJoin) {
    if (event.key === 'Escape') { event.preventDefault(); closeJoin(); return; }
    if (event.key === 'Tab') {
      const controls = [...app.querySelectorAll('#join-modal .rename-dialog button:not(:disabled), #join-password-fields:not([hidden]) input')];
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    return;
  }
  if (inviteTrigger) {
    if (event.key === 'Escape') { event.preventDefault(); closeInvite(); return; }
    if (event.key === 'Tab') {
      const controls = [...app.querySelectorAll('#invite-modal .rename-dialog button, #invite-link')];
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    return;
  }
  if (pendingConfirm) {
    if (event.key === 'Escape') { event.preventDefault(); closeConfirm(false); return; }
    if (event.key === 'Tab') {
      const controls = [...app.querySelectorAll('#confirm-modal button:not(:disabled)')].filter((el) => !el.classList.contains('rename-modal-backdrop'));
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    return;
  }

  if (startOpen) {
    if (event.key === 'Escape') { event.preventDefault(); closeStartEntry(); return; }
    if (event.key === 'Tab') {
      const controls = [...app.querySelectorAll('#start-entry a[href], #start-entry button:not(:disabled), #start-entry input:not(:disabled)')];
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    return;
  }
  if (event.key === 'Escape' && insaneHowMode) { event.preventDefault(); closeInsaneHowModal(); return; }
  if (event.key === 'Escape' && pathOpen) { event.preventDefault(); closePath(); return; }
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const row = event.target.closest?.('[data-action="transfer-host"]');
  if (!row || row !== event.target) return;
  event.preventDefault();
  requestTransfer(state.room?.players.find((player) => player.uid === row.dataset.uid));
});

// 折叠项同一时刻只展开一条：支持 name 的浏览器由原生处理，其余内核在这里兜底。
app.addEventListener('toggle', (event) => {
  const item = event.target;
  if (!item.matches?.('.qa-item') || !item.open) return;
  for (const other of app.querySelectorAll('.qa-item[open]')) {
    if (other !== item) other.open = false;
  }
}, true);

app.addEventListener('mouseover', (event) => {
  const card = event.target.closest?.('.insane-list .insane-card');
  if (!card) return;
  const mode = insaneCardMode(card);
  if (!mode || mode === insaneHoveredMode) return;
  insaneHoveredMode = mode;
  syncInsanePreviewDOM();
});

app.addEventListener('mouseout', (event) => {
  const list = event.target.closest?.('.insane-list');
  if (!list) return;
  if (event.relatedTarget?.closest?.('.insane-list')) return;
  if (insaneHoveredMode !== null) {
    insaneHoveredMode = null;
    syncInsanePreviewDOM();
  }
});

app.addEventListener('focusin', (event) => {
  const card = event.target.closest?.('.insane-list .insane-card');
  if (!card || !event.target.matches?.(':focus-visible')) return;
  const mode = insaneCardMode(card);
  if (!mode || mode === insaneHoveredMode) return;
  insaneHoveredMode = mode;
  syncInsanePreviewDOM();
});

app.addEventListener('focusout', (event) => {
  const list = event.target.closest?.('.insane-list');
  if (!list || event.relatedTarget?.closest?.('.insane-list')) return;
  if (insaneHoveredMode !== null) {
    insaneHoveredMode = null;
    syncInsanePreviewDOM();
  }
});
function syncStoryPagination(pages) {
  const vertical = window.matchMedia('(min-width: 1200px)').matches;
  const slides = [...pages.children].flatMap((child) => child.classList.contains('home-story-features') ? [...child.querySelectorAll('.home-feature-list article')] : [child]).filter((slide) => getComputedStyle(slide).display !== 'none');
  const position = vertical ? pages.scrollTop : pages.scrollLeft;
  const index = slides.reduce((nearest, slide, i) => {
    const offset = position + (vertical ? slide.getBoundingClientRect().top - pages.getBoundingClientRect().top : slide.getBoundingClientRect().left - pages.getBoundingClientRect().left);
    return Math.abs(offset - position) < nearest.distance ? { index: i, distance: Math.abs(offset - position) } : nearest;
  }, { index: 0, distance: Infinity }).index;
  const nav = pages.parentElement.querySelector('.home-story-pagination');
  nav.querySelector('.home-story-page-count').textContent = `${index + 1} / ${slides.length}`;
  nav.querySelector('[data-story-step="-1"]').disabled = index === 0;
  nav.querySelector('[data-story-step="1"]').disabled = index === slides.length - 1;
  return { slides, index, vertical };
}

// 逐棒回顾沿用主页介绍那套翻页：滚动位置就是页码，箭头按页滚动。
function syncReviewPagination(pages) {
  const slides = [...pages.children];
  const index = Math.max(0, Math.min(slides.length - 1, Math.round(pages.scrollLeft / Math.max(1, pages.clientWidth))));
  const nav = pages.parentElement.querySelector('.insane-review-pagination');
  if (nav) {
    nav.querySelector('.insane-review-page-count').textContent = `${index + 1} / ${slides.length}`;
    nav.querySelector('[data-review-step="-1"]').disabled = index === 0;
    nav.querySelector('[data-review-step="1"]').disabled = index === slides.length - 1;
  }
  return { slides, index };
}

function closeWrongPopovers(except = null) {
  for (const popover of document.querySelectorAll('.livonym-wrong-popover:not([hidden])')) {
    if (popover === except) continue;
    popover.hidden = true;
    popover.style.left = '';
    popover.style.top = '';
    const row = popover.closest('.livonym-score-row');
    row?.querySelector('[data-action="toggle-wrong-popover"]')?.setAttribute('aria-expanded', 'false');
  }
}

document.addEventListener('click', (event) => {
  if (!event.target.closest('.livonym-wrong-popover, [data-action="toggle-wrong-popover"]')) {
    closeWrongPopovers();
  }
});

app.addEventListener('scroll', (event) => {
  if (event.target.matches?.('.insane-review-pages')) {
    closeWrongPopovers();
    syncReviewPagination(event.target);
  }
}, true);

app.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeWrongPopovers();
  if (!event.target.matches('.insane-review-pages')) return;
  const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  if (!step) return;
  event.preventDefault();
  event.target.parentElement.querySelector(`[data-review-step="${step}"]`)?.click();
});

app.addEventListener('click', (event) => {
  const exitSpectate = event.target.closest('[data-action="exit-spectate"]');
  if (exitSpectate) {
    livonymUi.spectatingUid = null;
    render();
    return;
  }
  const guessedRow = event.target.closest('.livonym-guessed-item');
  if (guessedRow && state.room?.phase === 'lvPlay' && livonymUi.guessedOrder > 0) {
    const targetUid = guessedRow.dataset.uid;
    if (targetUid) {
      livonymUi.spectatingUid = (targetUid === state.uid || targetUid === livonymUi.spectatingUid) ? null : targetUid;
      render();
      return;
    }
  }
  const wrongTrigger = event.target.closest('[data-action="toggle-wrong-popover"]');
  if (wrongTrigger) {
    const row = wrongTrigger.closest('.livonym-score-row');
    const popover = row?.querySelector('.livonym-wrong-popover');
    if (popover) {
      const opening = popover.hidden;
      closeWrongPopovers(opening ? popover : null);
      if (opening) {
        popover.hidden = false;
        popover.style.left = '0px';
        popover.style.top = '0px';
        const pw = popover.offsetWidth || 0;
        const ph = popover.offsetHeight || 0;
        const pad = 12;
        const hasPointer = event.clientX > 0 || event.clientY > 0;
        const rect = hasPointer ? null : wrongTrigger.getBoundingClientRect();
        const anchorX = hasPointer ? event.clientX : rect.left + Math.min(rect.width * 0.5, 48);
        const anchorY = hasPointer ? event.clientY : rect.bottom;
        const x = Math.max(pad, Math.min(anchorX - 16, window.innerWidth - pw - pad));
        let y = anchorY + 10;
        if (y + ph > window.innerHeight - pad && anchorY - 10 - ph >= pad) {
          y = anchorY - 10 - ph;
        }
        y = Math.max(pad, Math.min(y, window.innerHeight - ph - pad));
        popover.style.left = `${Math.round(x)}px`;
        popover.style.top = `${Math.round(y)}px`;
      }
      wrongTrigger.setAttribute('aria-expanded', String(opening));
    }
    return;
  }
  const reviewStep = event.target.closest('[data-review-step]');
  if (!reviewStep) return;
  const pages = reviewStep.closest('.insane-review-carousel').querySelector('.insane-review-pages');
  const { slides, index } = syncReviewPagination(pages);
  const target = slides[Math.max(0, Math.min(slides.length - 1, index + Number(reviewStep.dataset.reviewStep)))];
  if (!target) return;
  const left = target.getBoundingClientRect().left - pages.getBoundingClientRect().left;
  pages.scrollBy({ left, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
});

app.addEventListener('scroll', (event) => {
  if (event.target.matches?.('.home-story-pages')) syncStoryPagination(event.target);
}, true);

window.matchMedia('(min-width: 1200px)').addEventListener('change', () => {
  const pages = app.querySelector('.home-story-pages');
  if (!pages) return;
  pages.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  syncStoryPagination(pages);
});

app.addEventListener('keydown', (event) => {
  if (!event.target.matches('.home-story-pages')) return;
  const vertical = window.matchMedia('(min-width: 1200px)').matches;
  const step = event.key === (vertical ? 'ArrowDown' : 'ArrowRight') ? 1 : event.key === (vertical ? 'ArrowUp' : 'ArrowLeft') ? -1 : 0;
  if (!step) return;
  event.preventDefault();
  event.target.parentElement.querySelector(`[data-story-step="${step}"]`).click();
});

app.addEventListener('click', async (event) => {
  const storyStep = event.target.closest('[data-story-step]');
  if (storyStep) {
    const pages = storyStep.closest('.home-story').querySelector('.home-story-pages');
    const { slides, index, vertical } = syncStoryPagination(pages);
    const target = slides[Math.max(0, Math.min(slides.length - 1, index + Number(storyStep.dataset.storyStep)))];
    const offset = (vertical ? pages.scrollTop : pages.scrollLeft) + (vertical ? target.getBoundingClientRect().top - pages.getBoundingClientRect().top : target.getBoundingClientRect().left - pages.getBoundingClientRect().left);
    pages.scrollTo({ [vertical ? 'top' : 'left']: offset, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    return;
  }
  const matchLink = event.target.closest('.profile-match-link, .match-detail-page > .privacy-back');
  if (matchLink && !state.room && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    profileOpen = true;
    privacyOpen = false;
    qaOpen = false;
    state.matchDetail = null;
    history.pushState({ profile: true }, '', `${APP_ROOT}${new URL(matchLink.href).search}`);
    pushNavScreen(historyQuery(location.search).id ? 'match-detail' : 'profile');
    syncMockLocation();
    requestProfile(historyQuery(location.search).page);
    render();
    return;
  }
  const storyLink = event.target.closest('.home-story-link');
  if (storyLink && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    const target = document.querySelector('#home-story-title');
    if (target) {
      event.preventDefault();
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth', block: 'start' });
    }
    return;
  }
  const entryLink = event.target.closest('[data-action="home-to-entry"]');
  if (entryLink && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    app.scrollTo({ top: 0, behavior: reducedMotion ? 'instant' : 'smooth' });
    app.querySelector('#create-form .create-submit')?.focus({ preventScroll: true });
    return;
  }

  const privacySection = event.target.closest('.privacy-nav a');
  if (privacySection && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById(privacySection.hash.slice(1))?.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth', block: 'start' });
    return;
  }

  const insaneLink = event.target.closest('[data-action="open-insane"]');
  if (insaneLink && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    if (state.room || insaneOpen) return;
    profileOpen = false;
    privacyOpen = false;
    qaOpen = false;
    insaneOpen = true;
    state.profile = null;
    history.pushState({ insane: true }, '', `${APP_ROOT}?insane`);
    pushNavScreen('insane');
    syncMockLocation();
    render();
    return;
  }

  const privacyLink = event.target.closest('[data-action="open-privacy"]');
  if (privacyLink && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    if (state.room || privacyOpen) return;
    profileOpen = false;
    privacyOpen = true;
    qaOpen = false;
    insaneOpen = false;
    state.profile = null;
    history.pushState({ privacy: true }, '', `${APP_ROOT}?privacy`);
    pushNavScreen('privacy');
    syncMockLocation();
    render();
    return;
  }

  const qaLink = event.target.closest('[data-action="open-qa"]');
  if (qaLink && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    if (state.room || qaOpen) return;
    profileOpen = false;
    privacyOpen = false;
    qaOpen = true;
    insaneOpen = false;
    state.profile = null;
    history.pushState({ qa: true }, '', `${APP_ROOT}?qa`);
    pushNavScreen('qa');
    syncMockLocation();
    render();
    return;
  }

  const backLink = event.target.closest('[data-action="back"]');
  if (backLink && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    goBack();
    return;
  }

  const homeLink = event.target.closest('[data-action="home"]');
  if (homeLink && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    if (state.room) {
      if (await confirmLeave()) enqueueWrite({ type: 'leave' });
    } else resetToHome();
    return;
  }

  const transferRow = event.target.closest('[data-action="transfer-host"]');
  if (transferRow && event.button === 0) {
    event.preventDefault();
    requestTransfer(state.room?.players.find((player) => player.uid === transferRow.dataset.uid));
    return;
  }
  const insaneRow = !event.target.closest('button') && event.target.closest('.insane-list .insane-card-row');
  if (insaneRow) {
    const card = insaneRow.closest('.insane-card');
    const mode = insaneCardMode(card);
    if (!card?.querySelector('.insane-description')) event.preventDefault();
    if (mode) {
      insaneSelectedMode = mode;
      syncInsanePreviewDOM();
    }
    return;
  }
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.dataset.action === 'insane-how') {
    event.preventDefault();
    event.stopPropagation();
    openInsaneHowModal(button.dataset.mode, button);
    return;
  }
  if (button.dataset.action === 'close-insane-how') { closeInsaneHowModal(); return; }
  if (button.dataset.action === 'cancel-join') { closeJoin(); return; }
  if (button.dataset.action === 'confirm-join') {
    const code = pendingJoin?.code;
    const password = app.querySelector('#join-password').value;
    if (pendingJoin?.passwordEnabled && !/^[0-9]{6}$/.test(password)) {
      toast('请输入 6 位数字密码');
      markInvalid(app.querySelector('#join-password'));
      app.querySelector('#join-password').focus();
      return;
    }
    if (code) enqueueWrite({ type: 'joinRoom', code, password });
    return;
  }
  if (button.dataset.action === 'join-recent-room') {
    const recent = state.recentRoom;
    if (!socket.ready) { toast('连接尚未恢复，请稍后重试'); return; }
    if (recent && Number(recent.expiresAt) > gameNow()) requestJoin(recent.code);
    else syncRecentRoomDOM();
    return;
  }
  if (button.dataset.action === 'paste-invite') {
    const input = button.closest('form')?.querySelector('#room-code');
    const text = await readClipboardText();
    if (!input?.isConnected) return;
    if (text === null) { input.focus(); toast('无法读取剪贴板，请手动粘贴邀请链接'); return; }
    applyRoomPaste(input, text);
    input.focus();
    return;
  }
  if (button.dataset.action === 'close-invite') {
    event.preventDefault();
    closeInvite();
    return;
  }

  if (button.dataset.action === 'create-insane-room') {
    event.preventDefault();
    if (!socket.ready) { toast('连接尚未恢复，请稍后重试'); return; }
    const mode = button.dataset.mode || 'livonym';
    const card = button.closest('.insane-card');
    const pwdInput = card?.querySelector('#insane-password, #room-password');
    const password = pwdInput ? pwdInput.value.trim() : (settings.password || '');
    const passwordEnabled = Boolean(password);
    if (passwordEnabled && !/^[0-9]{6}$/.test(password)) {
      markInvalid(pwdInput);
      toast('请输入 6 位数字密码');
      pwdInput?.focus();
      return;
    }
    button.disabled = true;
    if (isInsaneMode(mode)) {
      insaneTransition.start({ mode, card });
    }
    const descSecBtn = card?.querySelector('[data-segmented="describeSeconds"] .selected');
    const describeSeconds = descSecBtn ? Number(descSecBtn.dataset.value) : (settings.describeSeconds || 45);
    const rppBtn = card?.querySelector('[data-segmented="roundsPerPlayer"] .selected');
    const roundsPerPlayer = rppBtn ? Number(rppBtn.dataset.value) : (settings.roundsPerPlayer || 1);
    enqueueWrite({
      type: 'createRoom',
      mode,
      maxRounds: 12,
      writeSeconds: 45,
      prepareSeconds: 30,
      banRepeat: true,
      describeSeconds,
      roundsPerPlayer,
      passwordEnabled,
      password
    });
    return;
  }
  if (button.dataset.action === 'open-start') {
    event.preventDefault();
    openStartEntry(button);
    return;
  }
  if (button.dataset.action === 'close-start') {
    event.preventDefault();
    closeStartEntry();
    return;
  }

  if (button.dataset.action === 'cancel-confirm' || button.dataset.action === 'accept-confirm') {
    event.preventDefault();
    if (button.dataset.action === 'accept-confirm' && pendingConfirm?.next) pendingConfirm.next();
    else closeConfirm(button.dataset.action === 'accept-confirm');
    return;
  }

  if (button.dataset.action === 'rematch-yes' || button.dataset.action === 'rematch-room') {
    event.preventDefault();
    if (!['result', 'rematch', 'interrupted'].includes(state.room?.phase)) return;
    enqueueWrite({ type: 'rematch', choice: button.dataset.action === 'rematch-yes' ? 'rematch' : 'room' });
    button.disabled = true;
    return;
  }

  if (button.dataset.action === 'open-path') {
    event.preventDefault();
    pathTrigger = button;
    pathOpen = true;
    syncPathModalDOM(true);
    return;
  }
  if (button.dataset.action === 'close-path') {
    event.preventDefault();
    closePath();
    return;
  }

  if (button.dataset.action === 'open-profile') {
    event.preventDefault();
    openProfile();
    return;
  }
  if (button.dataset.action === 'profile-prev' || button.dataset.action === 'profile-next') {
    event.preventDefault();
    const step = button.dataset.action === 'profile-next' ? 1 : -1;
    requestProfile((state.profile?.page || 1) + step);
    return;
  }
  if (button.dataset.action === 'leave-identity') {
    event.preventDefault();
    // 只剩这一个入口时脱离就等于注销，用三步确认；还有别的入口时一次确认就够。
    const confirmed = state.profile?.user?.soleOwner
      ? await confirmLeaveIdentityFinal()
      : await confirmAction('leaveIdentity');
    if (confirmed) socket.send({ type: 'leaveIdentity' }, true);
    return;
  }
  if (button.dataset.action === 'device-claim-yes') {
    event.preventDefault();
    const uid = button.dataset.uid || '';
    if (!uid) return;
    socket.send({ type: 'claimDevice', uid }, true);
    state.deviceCandidates = null;
    syncDeviceClaim();
    return;
  }
  if (button.dataset.action === 'device-claim-no') {
    event.preventDefault();
    for (const candidate of state.deviceCandidates?.candidates || []) {
      socket.send({ type: 'rejectDevice', uid: candidate.uid }, true);
    }
    state.deviceCandidates = null;
    syncDeviceClaim();
    return;
  }
  if (button.dataset.action === 'delete-match') {
    event.preventDefault();
    const id = button.dataset.id || '';
    if (!id) return;
    if (await confirmAction('deleteMatch')) socket.send({ type: 'deleteMatch', id }, true);
    return;
  }
  if (button.dataset.action === 'restore-match') {
    event.preventDefault();
    const id = button.dataset.id || '';
    if (id) socket.send({ type: 'restoreMatch', id }, true);
    return;
  }
  if (button.dataset.action === 'clear-history') {
    event.preventDefault();
    if (await confirmAction('clearHistory')) socket.send({ type: 'clearHistory' }, true);
    return;
  }
  if (button.dataset.action === 'open-removed') {
    event.preventDefault();
    awaitingRemoved = true;
    socket.send({ type: 'openRemoved', page: 1 }, true);
    return;
  }
  if (button.dataset.action === 'removed-prev' || button.dataset.action === 'removed-next') {
    event.preventDefault();
    const step = button.dataset.action === 'removed-next' ? 1 : -1;
    awaitingRemoved = true;
    socket.send({ type: 'openRemoved', page: Math.max(1, (state.removed?.page || 1) + step) }, true);
    return;
  }
  if (button.dataset.action === 'copy-uid') {
    event.preventDefault();
    if (!state.profile?.user) return;
    try { await navigator.clipboard.writeText(state.profile.user.uid); toast('UID 已复制'); }
    catch { toast('请手动复制 UID'); }
    return;
  }
  if (button.dataset.action === 'lumi-login') {
    event.preventDefault();
    location.assign(`/api/auth/login?redirectTo=${encodeURIComponent(`${APP_ROOT}?me`)}`);
    return;
  }
  if (button.dataset.action === 'lumi-logout') {
    event.preventDefault();
    try { await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }); } catch { /* ignore */ }
    location.assign(`${APP_ROOT}?me`);
    return;
  }
  if (button.dataset.action === 'lumi-link') {
    event.preventDefault();
    socket.send({ type: 'lumiLink' }, true);
    return;
  }
  if (button.dataset.action === 'lumi-unlink') {
    event.preventDefault();
    socket.send({ type: 'lumiUnlink' }, true);
    return;
  }
  if (button.dataset.action === 'lumi-switch-uid') {
    event.preventDefault();
    const uid = button.dataset.uid || '';
    if (uid) socket.send({ type: 'lumiSwitchUid', uid }, true);
    return;
  }

  if (button.dataset.action === 'toggle-settings') {
    event.preventDefault();
    homeSettingsOpen = !homeSettingsOpen;
    syncHomeDrawerDOM();
    return;
  }


  if (button.dataset.setting) {
    event.preventDefault();
    const key = button.dataset.setting;
    const base = state.room ? (pendingLobbySettings || state.room) : settings;
    const value = coerceSettingValue(key, button.dataset.value, base);
    if (base[key] === value) return;

    if (state.room) {
      scheduleLobbySettingsSync({
        passwordEnabled: base.passwordEnabled, password: base.password,
        mode: base.mode,
        maxRounds: base.maxRounds,
        writeSeconds: base.writeSeconds,
        prepareSeconds: base.prepareSeconds,
        banRepeat: base.banRepeat,
        describeSeconds: base.describeSeconds,
        roundsPerPlayer: base.roundsPerPlayer,
        [key]: value
      });
    } else {
      settings = { ...settings, [key]: value };
      patchSettingsDOM(settings, true);
    }
    return;
  }

  if (button.dataset.step) {
    event.preventDefault();
    const step = Number(button.dataset.step);
    const base = state.room ? (pendingLobbySettings || state.room) : settings;
    const maxRounds = Math.min(20, Math.max(4, base.maxRounds + step));
    if (maxRounds === base.maxRounds) return;

    if (state.room) {
      scheduleLobbySettingsSync({
        passwordEnabled: base.passwordEnabled, password: base.password,
        mode: base.mode,
        maxRounds,
        writeSeconds: base.writeSeconds,
        prepareSeconds: base.prepareSeconds,
        banRepeat: base.banRepeat,
        describeSeconds: base.describeSeconds,
        roundsPerPlayer: base.roundsPerPlayer
      });
    } else {
      settings = { ...settings, maxRounds };
      patchSettingsDOM(settings, true);
    }
    return;
  }

  if (button.dataset.action === 'break-yes' || button.dataset.action === 'break-no') {
    event.preventDefault();
    if (state.room?.phase !== 'breakVote' || gameUi.voted) return;
    const yes = button.dataset.action === 'break-yes';
    const room = state.room;
    if (yes && !(await confirmBreakVote())) return;
    if (state.room?.phase !== 'breakVote' || state.room.code !== room.code || state.room.round !== room.round
      || state.room.phaseDeadline !== room.phaseDeadline || gameNow() >= room.phaseDeadline || !socket.ready || gameUi.voted) return;
    gameUi.voted = true;
    enqueueWrite({ type: 'breakVote', yes });
    render();
    return;
  }
  if (button.dataset.action === 'vote-yes' || button.dataset.action === 'vote-no') {
    event.preventDefault();
    if (state.room?.phase !== 'voting' || gameUi.voted) return;
    gameUi.voted = true;
    enqueueWrite({ type: 'vote', yes: button.dataset.action === 'vote-yes' });
    render();
  } else if (button.dataset.action === 'game-ready') {
    event.preventDefault();
    if (state.room?.phase !== 'prepare' || gameUi.ready) return;
    gameUi.ready = true;
    enqueueWrite({ type: 'ready' });
    render();
  } else if (button.dataset.action === 'ready') {
    event.preventDefault();
    const me = state.room?.players.find((player) => player.uid === state.uid);
    if (me) enqueueWrite({ type: 'setReady', ready: !me.ready });
  } else if (button.dataset.action === 'start') {
    event.preventDefault();
    if (!canStartRoom(state.room, state.uid)) return;
    enqueueWrite({ type: 'start' });
  } else if (button.dataset.action === 'leave') {
    event.preventDefault();
    if (await confirmLeave()) enqueueWrite({ type: 'leave' });
  } else if (button.dataset.action === 'rename') {
    event.preventDefault();
    renameOpen = !renameOpen;
    syncRenameModalDOM(renameOpen);
  } else if (button.dataset.action === 'cancel-rename') {
    event.preventDefault();
    renameOpen = false;
    syncRenameModalDOM(false);
  } else if (button.dataset.action === 'cancel-transfer') {
    event.preventDefault();
    pendingTransfer = null;
    syncTransferModalDOM();
  } else if (button.dataset.action === 'confirm-transfer') {
    event.preventDefault();
    const targetUid = pendingTransfer?.uid;
    pendingTransfer = null;
    syncTransferModalDOM();
    if (targetUid) enqueueWrite({ type: 'transferHost', uid: targetUid });
  } else if (button.dataset.action === 'copy') {
    event.preventDefault();
    if (!state.room) return;
    const url = `${MOCK ? location.origin + APP_ROOT : `${state.publicUrl || location.origin}/`}?r=${state.room.code}`;
    if (await copyText(url)) {
      button.classList.add('copied');
      setTimeout(() => button.classList.remove('copied'), 600);
      toast('邀请链接已复制');
    } else {
      openInvite(url, button);
    }
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (pendingTransfer) {
    pendingTransfer = null;
    syncTransferModalDOM();
    return;
  }
  if (renameOpen) {
    renameOpen = false;
    syncRenameModalDOM(false);
  }
});

setInterval(() => {
  if (!document.hidden) refreshPlayingCount(app.querySelector('#playing-count'));
}, 30000);

createUpdateWatcher({ onUpdate: noteUpdate });
