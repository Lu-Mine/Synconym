/**
 * Semantic scene-transition classifier extracted from Synconym.
 * Decouples navigation semantics from DOM rendering so reverse actions
 * automatically mirror forward motion and identical snapshots do not replay.
 */
function toDirection(delta) {
    return delta < 0 ? -1 : 1;
}
/**
 * Create a pure scene-motion classifier configured for an app's route topology.
 */
export function createSceneMotion(config = {}) {
    const rootScreen = (config.rootScreen ?? "home");
    const secondaryScreens = config.secondaryScreens ?? [];
    const phases = config.phases ?? [];
    const detailScreenSet = config.detailScreens
        ? new Set(config.detailScreens)
        : null;
    const sharedGroups = config.sharedGroups ?? [];
    const secondarySet = new Set(secondaryScreens);
    const supportsDetail = (screen) => {
        if (screen === rootScreen)
            return false;
        return detailScreenSet ? detailScreenSet.has(screen) : true;
    };
    const depthOf = (target) => {
        if (target.screen === rootScreen)
            return 0;
        return target.detail ? 2 : 1;
    };
    const sharesSurface = (a, b) => sharedGroups.some((group) => group.includes(a) && group.includes(b));
    function motionTarget(screen, { detail = "", page = 1, query = "" } = {}) {
        return {
            screen,
            detail: supportsDetail(screen) ? detail : "",
            page,
            query,
        };
    }
    function sceneMotion(previous, next) {
        if (!previous)
            return null;
        const a = previous.screen;
        const b = next.screen;
        if (a === b) {
            if (previous.detail !== next.detail) {
                if (previous.detail && next.detail) {
                    return {
                        kind: "lateral",
                        direction: next.detail > previous.detail ? 1 : -1,
                    };
                }
                return { kind: "depth", direction: next.detail ? 1 : -1 };
            }
            if (supportsDetail(a) &&
                !next.detail &&
                previous.query === next.query &&
                previous.page !== next.page) {
                return {
                    kind: "lateral",
                    direction: toDirection(next.page - previous.page),
                };
            }
            return null;
        }
        const bothSecondary = secondarySet.has(a) && secondarySet.has(b);
        const depthDelta = depthOf(next) - depthOf(previous);
        if (a === rootScreen ||
            b === rootScreen ||
            (bothSecondary && depthDelta !== 0)) {
            return { kind: "depth", direction: toDirection(depthDelta || 1) };
        }
        if (bothSecondary) {
            return {
                kind: "lateral",
                direction: toDirection(secondaryScreens.indexOf(b) - secondaryScreens.indexOf(a)),
            };
        }
        if (sharesSurface(a, b)) {
            return null;
        }
        const indexA = phases.indexOf(a);
        const indexB = phases.indexOf(b);
        if (indexA === -1 && indexB === -1) {
            return { kind: "phase", direction: b > a ? 1 : -1 };
        }
        const phaseDelta = indexB - indexA;
        return { kind: "phase", direction: toDirection(phaseDelta || 1) };
    }
    return { motionTarget, sceneMotion };
}
