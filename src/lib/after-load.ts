/**
 * 慢网时让首屏的画先下：声音、后面几段的图都等页面 load（首屏的图下完）之后，再等浏览器空闲一下才开始下载。
 * 有用户手势（点击、按键、触摸）时立刻开始：那时用户已经在看、可能马上要声音。
 * 返回取消函数（React effect 的清理）。
 */
export function afterPageLoad(cb: () => void, { gesture = false, idleMs = 1500 }: { gesture?: boolean; idleMs?: number } = {}): () => void {
  if (typeof window === "undefined") return () => {};
  let fired = false;
  let idle = 0;
  let timer = 0;
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
  const fire = () => {
    if (fired) return;
    fired = true;
    off();
    cb();
  };
  const onLoad = () => {
    if (w.requestIdleCallback) idle = w.requestIdleCallback(fire, { timeout: idleMs });
    else timer = window.setTimeout(fire, 200);
  };
  const events = ["pointerdown", "keydown", "touchend"] as const;
  function off() {
    window.removeEventListener("load", onLoad);
    if (gesture) for (const e of events) window.removeEventListener(e, fire);
    if (idle && w.cancelIdleCallback) w.cancelIdleCallback(idle);
    window.clearTimeout(timer);
  }
  if (gesture) for (const e of events) window.addEventListener(e, fire, { passive: true });
  if (document.readyState === "complete") onLoad();
  else window.addEventListener("load", onLoad, { once: true });
  return () => { fired = true; off(); };
}

/** 第一次点击 / 按键 / 触摸时调用 cb（声音用：浏览器本来就要等手势才出声，之前下载只会和画抢带宽）。返回取消函数 */
let gestured = false;
if (typeof window !== "undefined") {
  const mark = () => { gestured = true; };
  for (const e of ["pointerdown", "keydown", "touchend"]) window.addEventListener(e, mark, { passive: true, capture: true, once: true });
}
export function onFirstGesture(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  if (gestured) { cb(); return () => {}; } // 已经点过（例如就是这一下点开了声音）：立刻开始
  const events = ["pointerdown", "keydown", "touchend"] as const;
  const off = () => { for (const e of events) window.removeEventListener(e, fire, true); };
  function fire() { off(); cb(); }
  for (const e of events) window.addEventListener(e, fire, { passive: true, capture: true });
  return off;
}
