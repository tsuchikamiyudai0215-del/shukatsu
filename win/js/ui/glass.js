/*
 * v2/js/ui/glass.js の代わり。ガラスは Rust が GPU で直接描く（src/paint.rs）ので、画面の側では何もしない。
 */
export function glassAllowed() { return true; }
export function isAccent() { return false; }
export function mountGlass() { return () => {}; }
export function startGlass() {}
export function startGlassWith() {}
export function stopGlass() {}
export function glassCount() { return 0; }
export function quietClassChange() { return false; }
