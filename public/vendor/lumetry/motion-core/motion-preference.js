/**
 * Unified motion preference resolution extracted from xLumi & @lumetry/tokens.
 * Contract: explicit `html[data-motion="on" | "off"]` takes priority over OS
 * `prefers-reduced-motion: reduce`; `"system"` defers to OS preference.
 */
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
export function parseMotionAttribute(value) {
    if (value === "on" || value === "off")
        return value;
    return "system";
}
export function resolveMotionPreference(mode, osReduced) {
    if (mode === "off")
        return true;
    if (mode === "on")
        return false;
    return osReduced;
}
function defaultRoot() {
    if (typeof document === "undefined")
        return null;
    return document.documentElement;
}
function defaultWindow() {
    if (typeof window === "undefined")
        return null;
    return window;
}
export function readMotionMode(root = defaultRoot()) {
    return parseMotionAttribute(root?.dataset.motion);
}
export function applyMotionMode(mode, root = defaultRoot()) {
    if (!root)
        return;
    if (mode === "system") {
        delete root.dataset.motion;
    }
    else {
        root.dataset.motion = mode;
    }
}
export function readOsReducedMotion(win = defaultWindow()) {
    if (!win || typeof win.matchMedia !== "function")
        return false;
    return Boolean(win.matchMedia(REDUCED_MOTION_QUERY).matches);
}
export function createMotionPreferenceController(options = {}) {
    const root = options.root !== undefined ? options.root : defaultRoot();
    const win = options.win !== undefined ? options.win : defaultWindow();
    const applyToRoot = options.applyToRoot ?? true;
    let mode = options.initialMode ?? readMotionMode(root);
    const media = win && typeof win.matchMedia === "function"
        ? win.matchMedia(REDUCED_MOTION_QUERY)
        : null;
    let osReduced = Boolean(media?.matches);
    const listeners = new Set();
    const buildSnapshot = () => ({
        mode,
        osReduced,
        effectiveReduced: resolveMotionPreference(mode, osReduced),
    });
    if (applyToRoot) {
        applyMotionMode(mode, root);
    }
    const emit = () => {
        const snapshot = buildSnapshot();
        for (const listener of listeners) {
            listener(snapshot);
        }
    };
    const handleMediaChange = (event) => {
        const nextReduced = Boolean(event.matches);
        if (nextReduced === osReduced)
            return;
        osReduced = nextReduced;
        emit();
    };
    media?.addEventListener?.("change", handleMediaChange);
    let observer = null;
    if (typeof MutationObserver !== "undefined" &&
        typeof Node !== "undefined" &&
        root instanceof Node) {
        observer = new MutationObserver(() => {
            const externalMode = readMotionMode(root);
            if (externalMode === mode)
                return;
            mode = externalMode;
            emit();
        });
        observer.observe(root, {
            attributes: true,
            attributeFilter: ["data-motion"],
        });
    }
    return {
        getSnapshot: buildSnapshot,
        setMode(nextMode) {
            if (applyToRoot) {
                applyMotionMode(nextMode, root);
            }
            if (nextMode === mode)
                return;
            mode = nextMode;
            emit();
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        destroy() {
            media?.removeEventListener?.("change", handleMediaChange);
            observer?.disconnect();
            observer = null;
            listeners.clear();
        },
    };
}
