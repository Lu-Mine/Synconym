// 首页演示：只在可见时播放；脚本只切换真实组件自身的状态（选中、按下、禁用、状态类），离开页面时全部释放。
const THEMES = ['王者荣耀', 'B站UP主', '欧美音乐'];
const ROUND_WORDS = [['海洋', '天空'], ['蓝色', '星空'], ['深海', '银河']];

function setSegment(group, index) {
  if (!group) return;
  group.style.setProperty('--selected', String(index));
  group.querySelectorAll('.segment').forEach((button, i) => {
    button.classList.toggle('selected', i === index);
    button.setAttribute('aria-pressed', String(i === index));
  });
}

function setStatus(item, key, text, glyph) {
  if (!item) return;
  for (const name of [...item.classList]) if (name.startsWith('status-')) item.classList.remove(name);
  item.classList.add(`status-${key}`);
  item.querySelector('.ready-state use')?.setAttribute('href', `/icons.svg#icon-${glyph}`);
  const label = item.querySelector('.ready-state > span');
  if (label) label.textContent = text;
}

function setDisabled(buttons, disabled) {
  for (const button of buttons) {
    if (disabled) button.setAttribute('disabled', '');
    else button.removeAttribute('disabled');
  }
}

// 每个演示是一串 [延迟, 动作]，循环执行；不可见时原地等待，不推进时间线。
const SCENES = {
  round(demo, press) {
    const typed = demo.querySelector('[data-demo-typed]');
    const submit = demo.querySelector('[data-demo-submit]');
    const votes = [...demo.querySelectorAll('[data-demo-vote]')];
    const panels = Object.fromEntries([...demo.querySelectorAll('[data-demo-panel]')].map((el) => [el.dataset.demoPanel, el]));
    const steps = [...demo.querySelectorAll('.stage-step')];
    const roundNo = demo.querySelector('[data-demo-round]');
    const cards = [...(panels.reveal?.querySelectorAll('.word-card strong') || [])];
    const toast = demo.querySelector('.toast');
    let round = 0;
    const show = (name) => { for (const [key, el] of Object.entries(panels)) el.classList.toggle('is-shown', key === name); };
    const step = (index) => steps.forEach((el, i) => el.classList.toggle('is-current', i === index));
    const words = () => ROUND_WORDS[round % ROUND_WORDS.length];
    const typing = () => [...words()[0]].map((_, i) => [170, () => { typed.textContent = words()[0].slice(0, i + 1); }]);
    return () => [
      [0, () => {
        if (roundNo) roundNo.textContent = String(round % ROUND_WORDS.length + 1);
        typed.textContent = '';
        submit.querySelector('span').textContent = '提交';
        setDisabled([submit, ...votes], false);
        step(0); show('write');
      }],
      [700, () => {}],
      ...typing(),
      [600, () => press(submit)],
      [180, () => { submit.querySelector('span').textContent = '已提交，等待其他玩家'; setDisabled([submit], true); }],
      [800, () => { cards.forEach((card, i) => { card.textContent = words()[i]; }); step(1); show('reveal'); }],
      [1300, () => press(votes[1])],
      [180, () => setDisabled(votes, true)],
      [500, () => { toast?.classList.add('visible'); step(2); }],
      [1500, () => { toast?.classList.remove('visible'); round += 1; }],
      [500, () => {}]
    ];
  },
  theme(demo) {
    const group = demo.querySelector('.segmented');
    const stage = demo.querySelector('.writing-stage');
    const name = demo.querySelector('.current-theme strong');
    let index = 0;
    return () => [
      [0, () => { setSegment(group, 1); if (name) name.textContent = THEMES[index++ % THEMES.length]; stage.classList.remove('demo-theme-off'); }],
      [2600, () => { setSegment(group, 0); stage.classList.add('demo-theme-off'); }],
      [2200, () => {}]
    ];
  },
  settings(demo) {
    const group = demo.querySelector('.segmented');
    const reels = [...demo.querySelectorAll('.demo-digit-reel')];
    const toggle = demo.querySelector('.switch');
    const values = [15, 30, 45, 60];
    let index = 2;
    const apply = () => {
      setSegment(group, index);
      String(values[index]).padStart(2, '0').split('').forEach((digit, i) => {
        if (reels[i]) reels[i].style.transform = `translateY(${-Number(digit) * 10}%)`;
      });
    };
    return () => [
      [1600, () => { index = (index + 1) % values.length; apply(); }],
      [1600, () => { index = (index + 1) % values.length; apply(); toggle?.setAttribute('aria-checked', String(toggle.getAttribute('aria-checked') !== 'true')); }]
    ];
  },
  reconnect(demo, press, later) {
    const item = demo.querySelectorAll('.player')[1];
    // 颜色由组件自带的过渡渐变；文字和图标只做透明度交替，不缩放，避免栅格化发糊
    const swap = (ready, key, text, glyph) => {
      const chip = item.querySelector('.ready-state');
      chip?.classList.add('is-swapping');
      item.classList.toggle('is-ready', ready);
      for (const name of [...item.classList]) if (name.startsWith('status-')) item.classList.remove(name);
      item.classList.add(`status-${key}`);
      later(() => { setStatus(item, key, text, glyph); chip?.classList.remove('is-swapping'); }, 140);
    };
    return () => [
      [0, () => swap(false, 'away', '连接中断', 'log-out')],
      [1800, () => swap(true, 'done', '已准备', 'check')],
      [2600, () => {}]
    ];
  },
  profile(demo, press, later) {
    const first = demo.querySelector('.profile-match');
    let full = 0;
    // 新纪录展开高度，把旧纪录向下推开；恢复时收起，旧纪录回到原位
    const collapse = () => {
      if (!full) {
        full = first.offsetHeight;
        demo.style.height = `${demo.offsetHeight}px`;
      }
      first.style.height = `${full}px`;
      void first.offsetHeight;
      first.classList.add('is-collapsed');
      first.style.height = '0px';
    };
    const expand = () => { first.classList.remove('is-collapsed'); first.style.height = `${full}px`; };
    return () => [
      [0, collapse],
      [1400, expand],
      [3000, () => {}]
    ];
  },
  break(demo, press) {
    const [mine, other] = demo.querySelectorAll('.game-status');
    const buttons = [...demo.querySelectorAll('.game-actions .button')];
    const yes = demo.querySelector('[data-action="break-yes"]');
    return () => [
      [0, () => {
        setStatus(mine, 'waiting', '未投票', 'clock'); setStatus(other, 'waiting', '未投票', 'clock');
        setDisabled(buttons, false);
      }],
      [1400, () => press(yes)],
      [180, () => { setStatus(mine, 'done', '已投票', 'check'); setDisabled(buttons, true); }],
      [1100, () => setStatus(other, 'done', '已投票', 'check')],
      [2200, () => {}]
    ];
  },
  // 极速闪电：8 秒写词 → 揭晓；演示只截取「打字 → 撞上」这一段。
  blitz(demo, press) {
    const typed = demo.querySelector('[data-demo-typed]');
    const panels = Object.fromEntries([...demo.querySelectorAll('[data-demo-panel]')].map((el) => [el.dataset.demoPanel, el]));
    const bar = demo.querySelector('[data-demo-timer]');
    const steps = [...demo.querySelectorAll('.stage-step')];
    const show = (name) => { for (const [key, el] of Object.entries(panels)) el.classList.toggle('is-shown', key === name); };
    const step = (index) => steps.forEach((el, i) => el.classList.toggle('is-current', i === index));
    const word = '潮汐';
    const typing = () => [...word].map((_, i) => [180, () => {
      if (typed) typed.textContent = word.slice(0, i + 1);
      if (bar) bar.style.setProperty('--blitz-progress', String(1 - (i + 1) / (word.length + 4)));
    }]);
    return () => [
      [0, () => {
        step(0);
        show('play');
        if (typed) typed.textContent = '';
        if (bar) bar.style.setProperty('--blitz-progress', '1');
      }],
      [520, () => {}],
      ...typing(),
      [700, () => { if (bar) bar.style.setProperty('--blitz-progress', '0'); }],
      [260, () => { step(1); show('reveal'); }],
      [2400, () => {}]
    ];
  },
  livonym(demo, press) {
    const stream = demo.querySelector('[data-demo-stream]');
    const guess = demo.querySelector('[data-demo-guess]');
    const form = demo.querySelector('[data-demo-guess-form]');
    const tags = demo.querySelector('[data-demo-tags]');
    const hint = demo.querySelector('[data-demo-hint]');
    const submit = demo.querySelector('[data-demo-submit]');
    const panels = Object.fromEntries([...demo.querySelectorAll('[data-demo-panel]')].map((el) => [el.dataset.demoPanel, el]));
    const steps = [...demo.querySelectorAll('.stage-step')];
    const show = (name) => { for (const [key, el] of Object.entries(panels)) el.classList.toggle('is-shown', key === name); };
    const step = (index) => steps.forEach((el, i) => el.classList.toggle('is-current', i === index));
    const typeSteps = (el, text, ms, prefix = '') => [...text].map((_, i) => [ms, () => {
      if (el) el.textContent = prefix + text.slice(0, i + 1);
    }]);
    return () => [
      [0, () => {
        step(1);
        show('play');
        if (stream) stream.textContent = '';
        if (guess) guess.textContent = '';
        if (tags) tags.innerHTML = '';
        form?.classList.remove('is-cooling', 'is-correct');
        submit?.classList.remove('is-correct');
        const label = submit?.querySelector('span');
        if (label) label.textContent = '抢答';
        if (hint) hint.textContent = '第 1 名 +3 分，第 2 名 +2 分；猜错冷却 1.5 秒';
      }],
      [600, () => {}],
      ...typeSteps(stream, '夏天的大花盘，', 100),
      [260, () => {}],
      ...typeSteps(guess, '太阳花', 120),
      [260, () => press(submit)],
      [160, () => {
        if (guess) guess.textContent = '';
        if (tags) tags.innerHTML = '<span class="badge tag">太阳花</span>';
        form?.style.setProperty('--guess-cooldown', '1500ms');
        form?.classList.add('is-cooling');
        if (hint) hint.textContent = '猜错了，冷却 1.5 秒';
      }],
      [200, () => {}],
      ...typeSteps(stream, '会跟着太阳转', 120, '夏天的大花盘，'),
      [620, () => {
        form?.classList.remove('is-cooling');
        if (hint) hint.textContent = '第 1 名 +3 分，第 2 名 +2 分；猜错冷却 1.5 秒';
      }],
      [200, () => {}],
      ...typeSteps(guess, '向日葵', 120),
      [300, () => press(submit)],
      [160, () => {
        form?.classList.add('is-correct');
        submit?.classList.add('is-correct');
        const label = submit?.querySelector('span');
        if (label) label.textContent = '正确！';
        if (hint) hint.textContent = '第 1 个猜中，本轮 +3 分';
      }],
      [1200, () => { step(2); show('score'); }],
      [2800, () => {}]
    ];
  }
};

function runScene(demo, active, timers) {
  const press = (button) => {
    if (!button) return;
    button.classList.add('is-pressed');
    timers.add(setTimeout(() => button.classList.remove('is-pressed'), 160));
  };
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
  const build = SCENES[demo.dataset?.demo]?.(demo, press, later);
  if (!build) return;
  let queue = [];
  const next = () => {
    if (!queue.length) queue = build();
    const [delay, action] = queue[0];
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!active()) { timers.add(setTimeout(next, 400)); return; }
      queue.shift();
      action();
      next();
    }, delay);
    timers.add(timer);
  };
  next();
}

export function observeStoryMotion(root, { doc = document, Observer = globalThis.IntersectionObserver, matchMedia = globalThis.matchMedia } = {}) {
  const demos = [...root.querySelectorAll('[data-story-demo]')];
  if (!demos.length || !Observer) return () => {};
  for (const demo of demos) demo.classList.add('motion-observed');
  const observer = new Observer((entries) => {
    for (const entry of entries) entry.target.classList.toggle('motion-visible', entry.isIntersecting);
  });
  for (const demo of demos) observer.observe(demo);
  const updateVisibility = () => {
    for (const demo of demos) demo.classList.toggle('motion-hidden', doc.hidden);
  };
  updateVisibility();
  doc.addEventListener('visibilitychange', updateVisibility);
  // 减少动态效果时不驱动状态切换，演示停在静态的最终状态。
  const timers = new Set();
  if (!matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    for (const demo of demos) {
      if (typeof demo.querySelector !== 'function') continue;
      runScene(demo, () => demo.classList.contains('motion-visible') && !doc.hidden, timers);
    }
  }
  return () => {
    observer.disconnect();
    doc.removeEventListener('visibilitychange', updateVisibility);
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };
}
