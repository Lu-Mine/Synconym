/**
 * Session-scoped hierarchical navigation back-stack tracker extracted from Synconym.
 * Prevents sibling loops and stale detail-page backtracks when returning up a level.
 */
/**
 * Create a session-scoped navigation history tracker.
 * Accepts either a config object or an initial screen string for convenience.
 */
export function createNavHistory(configOrInitial = {}) {
    const config = typeof configOrInitial === "string"
        ? { initialScreen: configOrInitial }
        : configOrInitial;
    const rootScreen = (config.rootScreen ?? "home");
    const initialScreen = (config.initialScreen ?? rootScreen);
    const collapseChildren = config.collapseChildren ?? {};
    const preserveSet = new Set(config.preserveAncestors ?? []);
    const session = config.sessionId ?? Math.random().toString(36).slice(2);
    let nextId = 1;
    let currentId = 0;
    const entries = new Map();
    function createEntry(pos, screen, backStack = []) {
        const id = nextId++;
        const entry = { id, pos, screen, backStack };
        entries.set(id, entry);
        return entry;
    }
    function pruneForward(fromPos) {
        for (const [id, entry] of entries) {
            if (entry.pos >= fromPos)
                entries.delete(id);
        }
    }
    function nextBackStackFor(curr, nextScreen) {
        if (!curr)
            return [];
        const stack = curr.backStack;
        if (preserveSet.has(nextScreen)) {
            if (curr.screen === nextScreen)
                return [...stack];
            return [...stack, curr.id];
        }
        const children = collapseChildren[nextScreen] ?? [];
        const family = new Set([nextScreen, ...children]);
        const idx = stack.findIndex((id) => {
            const entryScreen = entries.get(id)?.screen;
            return entryScreen !== undefined && family.has(entryScreen);
        });
        if (idx >= 0)
            return stack.slice(0, idx);
        if (family.has(curr.screen))
            return [...stack];
        return [...stack, curr.id];
    }
    function stamp(state) {
        const base = (state && typeof state === "object" ? state : {});
        return { ...base, __navSession: session, __navId: currentId };
    }
    function init(screen = initialScreen) {
        entries.clear();
        const entry = createEntry(0, screen, []);
        currentId = entry.id;
        return entry;
    }
    function reset(screen = rootScreen, posOffset = 0) {
        const curr = entries.get(currentId);
        const pos = (curr ? curr.pos : 0) + posOffset;
        pruneForward(pos);
        const entry = createEntry(pos, screen, []);
        currentId = entry.id;
        return entry;
    }
    function advanceGuard(screen = rootScreen) {
        const curr = entries.get(currentId);
        const pos = (curr ? curr.pos : 0) + 1;
        pruneForward(pos);
        const entry = createEntry(pos, screen, []);
        currentId = entry.id;
        return entry;
    }
    function push(nextScreen) {
        const curr = entries.get(currentId);
        const pos = (curr ? curr.pos : 0) + 1;
        const backStack = nextBackStackFor(curr, nextScreen);
        pruneForward(pos);
        const entry = createEntry(pos, nextScreen, backStack);
        currentId = entry.id;
        return entry;
    }
    function syncPop(historyState, screen) {
        const id = historyState &&
            historyState.__navSession === session &&
            typeof historyState.__navId === "number"
            ? historyState.__navId
            : null;
        if (id !== null && entries.has(id)) {
            currentId = id;
            return { known: true, entry: entries.get(id) };
        }
        const curr = entries.get(currentId);
        const pos = curr ? curr.pos : 0;
        const entry = createEntry(pos, screen, []);
        currentId = entry.id;
        return { known: false, entry };
    }
    function backDelta() {
        const curr = entries.get(currentId);
        if (!curr || !curr.backStack.length)
            return 0;
        for (let i = curr.backStack.length - 1; i >= 0; i--) {
            const targetId = curr.backStack[i];
            if (targetId === undefined)
                continue;
            const target = entries.get(targetId);
            if (target && target.pos < curr.pos)
                return target.pos - curr.pos;
        }
        return 0;
    }
    function current() {
        return entries.get(currentId) ?? null;
    }
    init(initialScreen);
    return {
        init,
        reset,
        advanceGuard,
        push,
        syncPop,
        backDelta,
        current,
        stamp,
        session,
    };
}
