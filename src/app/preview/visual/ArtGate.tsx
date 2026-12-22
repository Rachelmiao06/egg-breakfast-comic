"use client";
/**
 * 慢网（2026-12-21 Rachel："the internet is very bad, it can't load"）：格子的画还没下载完时，对白字和盖字的奶油色块先出来，
 * 画框里是空的。这里做两件事，不改任何一格的组件：
 *
 * 1. 等画：一个 MutationObserver 看着页面上每个 .panel-frame。格子挂上时，它的主图（第一张图 + 当前可见的图）还没下载完，
 *    就给格子加 data-art="wait"：格子里的东西（画、对白、眨眼层）先隐藏，纸框里显示三个跳动的墨点（globals.css）。
 *    主图下载完（或失败）才去掉，所以字永远不会出现在空框上。已经在缓存里的图同步就是 complete，不会闪。
 *    MutationObserver 在绘制之前回调，新挂上的格子第一帧就已经是等待状态。
 * 2. 提前下载：按当前段，把后面两段格子的图排队下载（同时最多 2 个，低优先级，页面 load 之后才开始，不和首屏抢带宽）；
 *    段变了就重排队列，已经下完的不再下。
 *
 * 不加滚动监听：段号从 useScene() 的统一时间轴读。
 */
import { useEffect } from "react";
import { useScene } from "@/lib/scene-context";
import { afterPageLoad } from "@/lib/after-load";
import { PANELS } from "./slots";
import { PANEL_ART } from "./ComicLayer";

const FRAME = ".panel-frame";

/** 这一格要等的图：第一张 + 内联 opacity 不为 0 的；没有 src 的（还没挂动画图）不算 */
function neededImgs(frame: Element): HTMLImageElement[] {
  const imgs = Array.from(frame.querySelectorAll("img")).filter((i) => !!i.getAttribute("src"));
  return imgs.filter((img, n) => n === 0 || img.style.opacity === "" || Number(img.style.opacity) > 0);
}
const done = (img: HTMLImageElement) => img.complete; // 失败也算 complete：不让一张坏图把格子永远卡在等待

function check(frame: HTMLElement) {
  if (frame.dataset.art === "ok") return;
  const need = neededImgs(frame);
  if (need.every(done)) {
    frame.dataset.art = "ok";
    return;
  }
  frame.dataset.art = "wait";
  for (const img of need) {
    if (done(img) || img.dataset.artWatch) continue;
    (img as HTMLImageElement & { fetchPriority?: string }).fetchPriority = "high"; // 还在排队时可以提前；已经在下载的不受影响
    img.dataset.artWatch = "1";
    const again = () => check(frame);
    img.addEventListener("load", again, { once: true });
    img.addEventListener("error", again, { once: true });
  }
}

function scan(root: ParentNode) {
  root.querySelectorAll<HTMLElement>(FRAME).forEach(check);
}

/* ---------- 提前下载 ---------- */
const fetched = new Set<string>();
let queue: string[] = [];
let active = 0;
let ready = false;
const MAX = 2;
function pump() {
  if (!ready) return;
  while (active < MAX && queue.length) {
    const src = queue.shift()!;
    if (fetched.has(src)) continue;
    fetched.add(src);
    active++;
    const im = new Image();
    (im as HTMLImageElement & { fetchPriority?: string }).fetchPriority = "low";
    im.decoding = "async";
    const fin = () => { active--; pump(); };
    im.onload = fin;
    im.onerror = fin;
    im.src = src;
  }
}
function setQueue(list: string[]) {
  queue = list.filter((s) => !fetched.has(s));
  pump();
}

/** 某段格子的图：先每格的主图（静态图 / 序列第一帧），再序列的其余帧 */
function artFor(beatIds: string[]) {
  const panels = PANELS.filter((p) => beatIds.includes(p.beat));
  const first: string[] = [];
  const rest: string[] = [];
  for (const p of panels) {
    const frames = PANEL_ART[p.key];
    if (frames?.length) { first.push(frames[0]); rest.push(...frames.slice(1)); }
    if (p.src) first.push(p.src);
  }
  return [...new Set([...first, ...rest])];
}

export default function ArtGates() {
  const { timeline: t, beats } = useScene();

  useEffect(() => {
    scan(document);
    const mo = new MutationObserver((records) => {
      const frames = new Set<HTMLElement>();
      for (const r of records) {
        const el = r.target instanceof HTMLElement ? r.target : r.target.parentElement;
        // 格子本身、格子里的图换了 src / opacity、或新挂上的子树
        const host = el?.closest<HTMLElement>(FRAME);
        if (host) frames.add(host);
        r.addedNodes.forEach((n) => {
          if (!(n instanceof HTMLElement)) return;
          if (n.matches(FRAME)) frames.add(n);
          n.querySelectorAll<HTMLElement>(FRAME).forEach((f) => frames.add(f));
        });
      }
      frames.forEach(check);
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
    return () => mo.disconnect();
  }, []);

  useEffect(() => afterPageLoad(() => { ready = true; pump(); }), []);

  // 当前段 + 后两段：当前段的格子已经在页面上（浏览器自己在下），这里只补没挂上的序列帧
  const i = t.index;
  const ids = beats.slice(i, i + 3).map((b) => b.id).join("|");
  useEffect(() => { setQueue(artFor(ids.split("|"))); }, [ids]);

  return null;
}
