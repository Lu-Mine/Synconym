import {
  createSceneMotion,
  createNavHistory as createCoreNavHistory,
} from './vendor/lumetry/motion-core/index.js';

// 导航语义独立于渲染：由 @lumetry/motion-core 驱动，同一数据快照不重播，反向操作采用同一动效的镜像。
const SECONDARY = ['profile', 'qa', 'privacy', 'insane'];
const PHASES = ['lobby', 'countdown', 'lvIntro', 'lvPlay', 'lvScore', 'bzPlay', 'bzReveal', 'writing', 'voting', 'prepare', 'breakVote', 'result', 'rematch', 'interrupted'];

const sceneClassifier = createSceneMotion({
  rootScreen: 'home',
  secondaryScreens: SECONDARY,
  phases: PHASES,
  detailScreens: ['profile'],
  // 结算与再来一局共用页面，仅更新操作区。
  sharedGroups: [['result', 'rematch']],
});

export const { motionTarget, sceneMotion } = sceneClassifier;

// 非房间页面返回栈：记录同会话内的浏览层级，「返回」按层级与来源回退，不会从 ?me 退回详情或同级打转。
export function createNavHistory(initialScreen = 'home') {
  const nav = createCoreNavHistory({
    initialScreen,
    rootScreen: 'home',
    collapseChildren: { profile: ['match-detail'] },
    preserveAncestors: ['match-detail'],
  });
  return {
    init: nav.init,
    reset: nav.reset,
    advanceRoomGuard: () => nav.advanceGuard('home'),
    push: nav.push,
    syncPop: nav.syncPop,
    backDelta: nav.backDelta,
    stamp: nav.stamp,
    session: nav.session,
  };
}
