"use client";
/**
 * 页面层的前景漫画（完整静态图 / 占位格）。只读统一时间轴：
 * 进入阶段减速入场（power3.out），停留完全静止，退出加速离场（power2.in）。
 * 第 1 段用接缝遮罩小样（CSS mask），其他格按各自方向滑入，不统一淡入。
 */
import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useScene } from "@/lib/scene-context";
import { PANELS, type PanelSlot as PanelSpec } from "./slots";
import { useViewport } from "./viewport";
import { BubbleText, BUBBLES } from "./BubbleText";
import { DialoguePanel, HearPanel, SeqPanel, TurnPanel, type SeqText, PanelSignal, SaucePanel, StirfryPanel, usePerfEnabled, type Stage } from "./PanelPerf";
import { BLINK_PANELS, BlinkLayer } from "./Blink";
import ReactionFace from "./ReactionFace";
import FrameReact from "./FrameReact";
import { IdleStack } from "./IdleLayers";
import { IDLE } from "./idle";
import { KITCHEN_ONESHOT_EVENT } from "@/components/kitchen/useKitchenAudio";
import { replayStory } from "@/lib/replay";
import { getScrollVelocity } from "@/lib/scroll-velocity";
import { ENTER_SCALE, PAPER_PARALLAX, PAPER_SHADOW } from "./paper";

// 用户 2026-11-15 送来的序列图（时间线取自各自的 timeline.txt）：p4d 勺子戳蛋黄（8 张，1.58 s 后停在第 8 张）、p6d 妈妈反应（6 张 + 对白逐字，约 3 s）
const seqFrames = (dir: string, n: number) => Array.from({ length: n }, (_, i) => `/assets/comic-v6/${dir}/frame-0${i + 1}.webp`);
const P4D_FRAMES = seqFrames("p4d", 8);
const P4D_SCHEDULE: [number, number][] = [[0, 0], [1, 0.4], [2, 0.56], [3, 0.72], [4, 0.92], [5, 1.08], [6, 1.28], [7, 1.58]];
// p2e 炒菜：8 张翻炒循环（每张 0.2 s），一圈 1.6 s，格子在屏幕上就不停循环
const P2E_FRAMES = seqFrames("p2e", 8);
const P2E_SCHEDULE: [number, number][] = Array.from({ length: 8 }, (_, i) => [i, i * 0.2] as [number, number]);
const P2E_LOOP = 1.6; // 真实时间不停循环（用户：炒菜应该一直在动，不能只随滚动动一下）
const P6D_FRAMES = seqFrames("p6d", 6);
const P6D_SCHEDULE: [number, number][] = [[0, 0], [1, 1.0], [2, 1.7], [3, 2.5], [4, 2.7], [5, 2.95]];
const P6D_TEXT: SeqText = {
  size: [988, 360],
  rows: [
    { str: "那刚才把你", x0: 168, x1: 352, y0: 26, y1: 68 },
    { str: "戳破了怎么办？", x0: 151, x1: 377, y0: 74, y1: 120 },
    { str: "蛋黄都", x0: 192, x1: 293, y0: 165, y1: 200 },
    { str: "流出来了！", x0: 168, x1: 332, y0: 205, y1: 248 },
  ],
  // 第一个泡在第 1 张里一口气打完；第二个泡在第 2、3 张之间打
  plan: [{ row: 0, at: 0.1, per: 0.09 }, { row: 1, at: 0.6, per: 0.08 }, { row: 2, at: 1.4, per: 0.12 }, { row: 3, at: 1.8, per: 0.1 }],
};
// p5f 妈妈趴在桌边看碗里的蛋（用户 2026-11-15 送图，6 张，timeline：f1 0.65 s → (f2 f3 f4 f5 各 0.24 s) × 2 → f6 停住，共 2.57 s 后停在第 6 张）
// p6a 认出：timeline 用到第 1–5 张（先停 1.05 s，再 2→3→4→5 再退回 1），第 6 张未用
const P6A_FRAMES = seqFrames("p6a", 6);
const P6A_SCHEDULE: [number, number][] = [[0, 0], [1, 1.05], [2, 1.33], [3, 1.61], [4, 2.26], [3, 2.5], [2, 2.8], [1, 3.08], [0, 3.36]];
// p3b 倒菜进饭碗（p3b-sauce-animation：6 帧，GIF 时长 .25/.18×4/.65 s，约 1.6 s，末帧停住）
const P3B_FRAMES = seqFrames("p3b", 6);
const P3B_SCHEDULE: [number, number][] = [[0, 0], [1, 0.25], [2, 0.43], [3, 0.61], [4, 0.79], [5, 0.97], [5, 1.62]];
// p2a 摆放食材（顶上那张妈妈中景；p2a-arrange-with-carrot：6 张完整帧 1950×886，timeline 停留 .45/.3/.3/.4/.4/1.35 s）：扶葱束 → 轻推 → 松手 → 双手收回，保留整根胡萝卜给下一格切；由滚动带动，末帧停住
/** 格内序列动画从开始到演完占的滚动距离上限（vh）：单次甩出上限 35vh，两三下 ≈ 110vh */
const ANIM_SPAN_VH = 110;
const P2A_FRAMES = seqFrames("p2a", 6);
const P2A_SCHEDULE: [number, number][] = [[0, 0], [1, 0.45], [2, 0.75], [3, 1.05], [4, 1.45], [5, 1.85]]; // 最后一帧就在滚动进度 1：和下面切胡萝卜那格（p2b，滚完整段走 3 圈）同时开始、同时结束
// p4b 蛋滑进碗（egg-bowl-animations/p4b-egg-slide：6 帧，GIF 时长 .22/.16×3/.18/.65 s，437×341，末帧停住）
const P4B_FRAMES = seqFrames("p4b", 6);
const P4B_SCHEDULE: [number, number][] = [[0, 0], [1, 0.22], [2, 0.38], [3, 0.54], [4, 0.7], [5, 0.88], [5, 1.53]];
// p2b 切菜特写（只有手和胡萝卜；p2b-scroll-connected：6 张完整姿态，对白泡已画在图里）：每圈 0→1→2→1→3→4→5→0，滚动走 2 圈（整段在 ANIM_SPAN_VH 内演完），第 5 张（落刀）响 chopHit
const P2B_FRAMES = seqFrames("p2b", 6);
const P2B_SEQ = [0, 1, 2, 1, 3, 4, 5, 0];
const P2B_STEP = 0.12;
const P2B_SCHEDULE: [number, number][] = P2B_SEQ.map((f, i) => [f, i * P2B_STEP] as [number, number]);
// p4c 淋酱汁（egg-bowl-animations/p4c-sauce-drizzle：6 帧，GIF 时长 .22/.16×3/.18/.65 s，471×341，末帧停住）
const P4C_FRAMES = seqFrames("p4c", 6);
const P4C_SCHEDULE: [number, number][] = [[0, 0], [1, 0.22], [2, 0.38], [3, 0.54], [4, 0.7], [5, 0.88], [5, 1.53]];
// p1a 回家放袋子（new-chat-5 生成的 3×2 拼图，每张 762×336）：妈妈提着袋子弯腰 → 放下 → 直起身；6 帧，滚动带动、相邻帧交叉淡化
const P1A_FRAMES = seqFrames("p1a", 6);
const P1A_SCHEDULE: [number, number][] = [[0, 0], [1, 0.35], [2, 0.7], [3, 1.05], [4, 1.4], [5, 1.9]];
// p1d 摆食材（"先炒个配菜饭吧。"，new-chat-5 生成的 3×2 拼图，每张 870×294，对白泡画在图里）：妈妈整理胡萝卜、葱、拿起玉米端详、放回；6 帧，滚动带动、相邻帧交叉淡化
const P1D_FRAMES = seqFrames("p1d", 6);
const P1D_SCHEDULE: [number, number][] = [[0, 0], [1, 0.4], [2, 0.8], [3, 1.2], [4, 1.6], [5, 2.0]];
const P5F_FRAMES = seqFrames("p5f", 6);
const P5F_SCHEDULE: [number, number][] = [[0, 0], [1, 0.65], [2, 0.89], [3, 1.13], [4, 1.37], [1, 1.61], [2, 1.85], [3, 2.09], [4, 2.33], [5, 2.57]];
// p5b 妈妈在门边喊"宝宝？"（用户 2026-11-15 送图，6 张，泡是空的，字层从原格减出）：timeline f1 0.6 → f2 0.4 → f3 0.56（张嘴喊）→ f4 0.8 → f5 0.24（眨眼）→ f6 1.12 → f2 0.32 → f3 0.4（再喊）→ 回到 f1，共 4.44 s
const P5B_FRAMES = seqFrames("p5b", 6);
const P5B_SCHEDULE: [number, number][] = [[0, 0], [1, 0.6], [2, 1.0], [3, 1.56], [4, 2.36], [5, 2.6], [1, 3.72], [2, 4.04], [0, 4.44]];
const P5B_TEXT: SeqText = {
  size: [512, 512],
  rows: [{ str: "宝宝？", x0: 329, x1: 451, y0: 45, y1: 90 }],
  // "宝宝？" 一进格子就打出（2026-11-15 用户：不是要等到后面才出来），之后一直留着
  plan: [{ row: 0, at: 0.1, per: 0.15 }],
};
/** 序列格的帧（ArtGate 按段提前下载用；第一帧就是格子刚挂上时显示的那张） */
export const PANEL_ART: Record<string, string[]> = {
  p1a: P1A_FRAMES, p1d: P1D_FRAMES, p2a: P2A_FRAMES, p2b: P2B_FRAMES, p2e: P2E_FRAMES, p3b: P3B_FRAMES,
  p4b: P4B_FRAMES, p4c: P4C_FRAMES, p4d: P4D_FRAMES, p5b: P5B_FRAMES, p5f: P5F_FRAMES, p6a: P6A_FRAMES, p6d: P6D_FRAMES,
  p3a: ["/assets/comic-v5/p3a/static.webp", "/assets/comic-v5/p3a/stir.webp"],
};
const out3 = (t: number) => 1 - Math.pow(1 - t, 3);
const in2 = (t: number) => t * t;

function offsetFor(from: PanelSpec["from"], k: number): [number, number] {
  const d = 1 - k; // 1 = 完全在画外方向
  switch (from) {
    case "left": return [-14 * d, 0];
    case "right": return [14 * d, 0];
    case "top": return [0, -16 * d];
    case "bottom": return [0, 18 * d];
    default: return [0, 0];
  }
}

export function Placeholder({ label, align = "center" }: { label: string; align?: "center" | "top" | "bottom" }) {
  const [title, ...rest] = label.split("\n");
  return (
    <div
      className={`flex h-full w-full flex-col items-center gap-1 px-4 text-center ${align === "top" ? "justify-start pt-[6%]" : align === "bottom" ? "justify-end pb-[6%]" : "justify-center"}`}
      style={{
        background: "repeating-linear-gradient(135deg, #fdf6ea 0 12px, #f4ead8 12px 13px)",
        outline: "2.5px solid #2b2118",
        outlineOffset: "-2.5px",
        color: "#5b4632",
        fontSize: "clamp(12px, 1.05vw, 16px)",
        lineHeight: 1.5,
      }}
    >
      <strong style={{ letterSpacing: "0.04em" }}>{title}</strong>
      {rest.map((l, i) => <span key={i}>{l}</span>)}
    </div>
  );
}

function SeamPanel({ children, progress }: { children: ReactNode; progress: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.getBoundingClientRect().width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // 遮罩图宽 = 3 倍元素宽；毛边在遮罩 1.5W 处。progress 0 → 视窗在透明区；1 → 视窗在不透明区
  const pos = -(1 - progress) * 1.62 * w;
  const mask: CSSProperties = {
    WebkitMaskImage: "url(/assets/preview/seam-mask.png)",
    maskImage: "url(/assets/preview/seam-mask.png)",
    WebkitMaskSize: "300% 100%",
    maskSize: "300% 100%",
    WebkitMaskRepeat: "no-repeat",
    maskRepeat: "no-repeat",
    WebkitMaskPosition: `${pos}px 0`,
    maskPosition: `${pos}px 0`,
  };
  const showLine = progress > 0.01 && progress < 0.99;
  return (
    <div ref={ref} className="relative h-full w-full">
      <div className="h-full w-full" style={mask}>
        {children}
      </div>
      {showLine && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{ backgroundImage: "url(/assets/preview/seam-line.png)", backgroundSize: "300% 100%", backgroundRepeat: "no-repeat", backgroundPosition: `${pos}px 0` }}
        />
      )}
    </div>
  );
}

/** 图片的实际宽高比（加载后读取），换图后无需改版位 */
function useNaturalAspect(src: string | undefined, fallback: number) {
  const [ar, setAr] = useState<number | null>(null);
  useEffect(() => {
    if (!src) return;
    let alive = true;
    const img = new Image();
    img.onload = () => { if (alive && img.naturalHeight) setAr(img.naturalWidth / img.naturalHeight); };
    img.src = src;
    return () => { alive = false; };
  }, [src]);
  return ar ?? fallback;
}

type Place = { x: number; y: number; w: number }; // vw / vh / vw

function Panel({ p, k, opacity, exitShift, seamProgress, place }: { p: PanelSpec; k: number; opacity: number; exitShift: number; seamProgress: number; place?: Place }) {
  const aspect = useNaturalAspect(p.src, p.aspect);
  const [dx, dy] = p.from === "seam" ? [0, 0] : offsetFor(p.from, k);
  const pos = place ?? { x: p.x, y: p.y, w: p.w };
  const style: CSSProperties = {
    left: `${pos.x}vw`,
    top: `${pos.y}vh`,
    width: `${pos.w}vw`,
    aspectRatio: `${aspect}`,
    transform: `translate(${dx}vw, calc(${dy}vh + ${exitShift}vh))`,
    opacity: p.from === "seam" ? opacity : opacity * Math.min(1, k * 1.4),
  };
  const content = p.src ? (
    p.kind === "head" ? (
      <div className="relative h-full w-full overflow-hidden" style={{ background: "#d6eadd", outline: "2.5px solid #2b2118", outlineOffset: "-2.5px" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={p.src} alt="" draggable={false} className="absolute bottom-0 left-1/2 h-[96%] w-auto max-w-none -translate-x-1/2 select-none" />
      </div>
    ) : p.frame ? (
      <div className="h-full w-full" style={{ background: "#fef4e5", padding: "6px" }}>
        <div className="h-full w-full" style={{ outline: "2.5px solid #2b2118", outlineOffset: "-2.5px" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={p.src} alt="" draggable={false} className="block h-full w-full select-none object-cover" style={{ padding: "2.5px" }} />
        </div>
      </div>
    ) : (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={p.src} alt="" draggable={false} className="block h-full w-full select-none object-contain" />
    )
  ) : (
    <Placeholder label={p.label ?? ""} />
  );
  return (
    <div className="panel-frame absolute" style={{ ...style, boxShadow: PAPER_SHADOW }}>
      {p.from === "seam" ? <SeamPanel progress={seamProgress}>{content}</SeamPanel> : content}
    </div>
  );
}

/**
 * 蛋坐在漫画格上沿（egg-sit.webp = pose-set-v2 04-sitting/variant-02，tools/prepare_poses.py 抠图；
 * 用户 2026-11-15：从格子后面探头太不明显，改成坐在格子上）。画格有 overflow: hidden，所以蛋是格子旁边的独立元素
 * （DOM 里排在格子后面 = 画在格子前面，腿垂在格子画面上），位置按格子的 pos / dy 算（vw / vh）：
 * 蛋身底边（图高 SEAT 处）对齐格子上沿。格子可见过半后蛋从上方落下来坐稳（带一点过冲），离场前淡出。
 * 蛋在格子上的投影用 drop-shadow（落在格子画面上）。
 */
const PERCH_PANEL = "p1b"; // bag 段右侧小格：上方没有别的格子，蛋有地方；也就是“袋子”那格
const SIT = { cx: 0.6, width: 0.46, aspect: 0.9383, seat: 0.8423, sink: 0.02 };
function PerchEgg({ pos, dy, show }: { pos: Place; dy: number; show: boolean }) {
  const seat = SIT.seat * 100 - SIT.sink * 100; // 蛋身底边略沉进格子的纸边
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/assets/scene/egg-sit.webp"
      alt=""
      draggable={false}
      className="pointer-events-none absolute select-none"
      style={{
        left: `${pos.x + pos.w * (SIT.cx - SIT.width / 2)}vw`,
        top: `${pos.y + dy}vh`,
        width: `${pos.w * SIT.width}vw`,
        aspectRatio: `${SIT.aspect}`,
        // 没出现：在上方 35% 处、透明；出现：坐稳
        transform: `translateY(${show ? -seat : -seat - 35}%)`,
        opacity: show ? 1 : 0,
        filter: "drop-shadow(0 0.25vw 0.3vw rgba(60,35,15,0.4)) drop-shadow(0 0.05vw 0.08vw rgba(60,35,15,0.35))",
        transition: show ? "transform 0.7s cubic-bezier(0.2, 1.4, 0.4, 1), opacity 0.3s ease-out" : "transform 0.25s ease-in, opacity 0.2s ease-in",
        zIndex: 1,
      }}
    />
  );
}

/** 竖屏手机：本段各格按顺序纵向堆叠（保持原比例）；reserveBottom 给桌沿上的蛋留出底部空间 */
function stackPlaces(list: PanelSpec[], vw: number, vh: number, reserveBottom = 0): Record<string, Place> {
  const sorted = [...list].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const gapVh = 1.6;
  let w = 92; // vw
  const heightVh = (ww: number) => sorted.reduce((s, p) => s + ((ww * vw) / 100 / p.aspect / vh) * 100, 0) + gapVh * (sorted.length - 1);
  const maxH = 90 - reserveBottom;
  if (heightVh(w) > maxH) w = w * (maxH / heightVh(w));
  let y = reserveBottom ? 4 : (100 - heightVh(w)) / 2;
  const out: Record<string, Place> = {};
  for (const p of sorted) {
    out[p.key] = { x: (100 - w) / 2, y, w };
    y += ((w * vw) / 100 / p.aspect / vh) * 100 + gapVh;
  }
  return out;
}

const outCubic = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
const inQuad = (t: number) => { const k = Math.min(1, Math.max(0, t)); return k * k; };
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const hOf = (p: PanelSpec, w: number, vw: number, vh: number) => ((w * vw) / 100 / p.aspect / vh) * 100;

/**
 * 横屏：按 slots 的 x/y/w（以 16:10 设计）。窗口比 16:10 窄时整组按比例放大（像素宽度不至于缩到读不清），
 * 再整体收进安全区（左右 2–98vw，上沿 minY、下沿 bottom），保留主次比例。
 */
function fitPlaces(list: PanelSpec[], vw: number, vh: number, bottom: number): Record<string, Place> {
  const k = Math.min(1.6, Math.max(1, 1.6 / (vw / vh)));
  // 整组按 k 放大时，纵向位置也要绕本组中心同比例放大（原来只放大宽度，y 不动，格子变高就压到下面的格子上：2026-11-15 宽屏截图里两格叠在一起）
  const top0 = Math.min(...list.map((p) => p.y)), bot0 = Math.max(...list.map((p) => p.y + hOf(p, p.w, vw, vh)));
  const cy0 = (top0 + bot0) / 2;
  const base = list.map((p) => ({ p, x: 50 + (p.x + p.w / 2 - 50) * k - (p.w * k) / 2, y: cy0 + (p.y - cy0) * k, w: p.w * k }));
  let minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity;
  for (const b of base) {
    minY = Math.min(minY, b.y); maxY = Math.max(maxY, b.y + hOf(b.p, b.w, vw, vh));
    minX = Math.min(minX, b.x); maxX = Math.max(maxX, b.x + b.w);
  }
  const s = Math.min(1, (bottom - minY) / Math.max(1, maxY - minY), 96 / Math.max(1, maxX - minX));
  const cx = (minX + maxX) / 2;
  const lx = cx + (minX - cx) * s, rx = cx + (maxX - cx) * s;
  const shiftX = Math.max(0, 2 - lx) - Math.max(0, rx - 98);
  const out: Record<string, Place> = {};
  for (const b of base) out[b.p.key] = { x: cx + (b.x - cx) * s + shiftX, y: minY + (b.y - minY) * s, w: b.w * s };
  return out;
}

/**
 * 竖屏：不是同宽机械竖排。主镜头 94vw，次要 80vw、过渡小格 66vw，左右交错；文字按原图 0.6 倍以上显示。
 * 整列比可视区高时，返回 pan（vh）：停留阶段整列缓慢上移，像读条漫一样读完。
 */
const PORTRAIT_W: Record<string, number> = { hero: 94, support: 80, insert: 66 };
function columnPlaces(list: PanelSpec[], vw: number, vh: number, top: number, bottom: number): { places: Record<string, Place>; pan: number } {
  const sorted = [...list].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const gap = 2.2;
  const out: Record<string, Place> = {};
  let y = top, side = 0;
  for (const p of sorted) {
    const w = p.aspect > 1.8 ? 94 : PORTRAIT_W[p.role ?? "support"] ?? 80; // 宽格（横幅）在竖屏一律满宽，否则文字太小
    const x = w >= 94 ? 3 : side++ % 2 === 0 ? 3 : 97 - w;
    out[p.key] = { x, y, w };
    y += hOf(p, w, vw, vh) + gap;
  }
  const total = y - gap - top, avail = bottom - top;
  if (total < avail) for (const k in out) out[k].y += (avail - total) / 2; // 放得下就垂直居中
  return { places: out, pan: Math.max(0, total - avail) };
}

/** 背景里的蛋还在桌沿（接蛋之前）时，竖屏底部留给桌沿和蛋 */
const EGG_VISIBLE = new Set(["loop", "toTable", "table", "ready"]);

type Rect = { x: number; y: number; w: number; h: number }; // vw / vh
const hit = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** 背景里活动蛋当前在屏幕上的范围（vw/vh）。只在蛋停在桌沿的段落读取；读不到就返回 null */
function eggRectNow(vw: number, vh: number): Rect | null {
  if (typeof document === "undefined") return null;
  // 读蛋的站点框（不含原地小跳 / 抬头跳），格子不会跟着蛋的跳跃来回移动
  const el = document.querySelector("[data-egg-station]") ?? document.querySelector("img[data-active-egg]");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.bottom < 0 || r.top > vh) return null;
  // 蛋图四周有透明边：取中间 70% 作为蛋身，再留 1.5 的间距
  const m = 0.15;
  return { x: ((r.left + r.width * m) / vw) * 100 - 1.5, y: ((r.top + r.height * m) / vh) * 100 - 1.5, w: ((r.width * (1 - 2 * m)) / vw) * 100 + 3, h: ((r.height * (1 - 2 * m)) / vh) * 100 + 3 };
}
/**
 * 横屏：漫画格不能压在桌沿等待的蛋上（蛋不该从格子下面露出半个）。
 * 依次尝试：移到蛋的右边 → 移到蛋的上方 → 等比缩小到蛋上方；都不和同组其他格重叠才采用。
 */
function avoidEgg(list: PanelSpec[], places: Record<string, Place>, egg: Rect, vw: number, vh: number) {
  const rectOf = (p: PanelSpec, pl: Place): Rect => ({ x: pl.x, y: pl.y, w: pl.w, h: hOf(p, pl.w, vw, vh) });
  for (const p of list) {
    const pl = places[p.key];
    if (!pl || !hit(rectOf(p, pl), egg)) continue;
    const others = list.filter((o) => o.key !== p.key && places[o.key]).map((o) => rectOf(o, places[o.key]));
    const ok = (c: Place) => c.x >= 2 && c.x + c.w <= 98 && c.y >= 2 && c.y + hOf(p, c.w, vw, vh) <= 97 && !hit(rectOf(p, c), egg) && others.every((r) => !hit(rectOf(p, c), r));
    const h = hOf(p, pl.w, vw, vh);
    const cands: Place[] = [
      { ...pl, x: egg.x + egg.w + 1.5 },
      { ...pl, y: egg.y - h - 1.5 },
      { ...pl, x: egg.x + egg.w + 1.5, y: Math.min(pl.y, egg.y - 2) },
    ];
    for (let k = 0.9; k >= 0.6; k -= 0.1) { const w = pl.w * k; cands.push({ x: pl.x, w, y: egg.y - hOf(p, w, vw, vh) - 1.5 }, { x: egg.x + egg.w + 1.5, w, y: pl.y }); }
    const c = cands.find(ok);
    if (c) places[p.key] = c;
  }
}

/** 入场方式（URL ?reveal=flow 切回条漫式整列上移；默认逐格出现） */
function revealMode() {
  if (typeof window === "undefined") return "step";
  return new URLSearchParams(window.location.search).get("reveal") === "flow" ? "flow" : "step";
}

/**
 * 前景纸面的 3D 倾斜（2026-11-15 用户：大格子静止显得丑，想让它像背景一样跟着视角倾一下）。
 * 整层漫画（一张"纸面"）绕画面中心做小角度透视旋转：滚得快时上沿朝里倒（俯仰），镜头横移时偏转（yaw），再加一点鼠标；
 * 全部经弹簧平滑，停手后回正，所以阅读时是静止的。直接写 DOM，不触发重渲染。最大 ±1.6°，减少动态效果时关闭。
 */
const TILT = { pitch: 0.012, yaw: 0.9, mouseX: 0.6, mouseY: 0.4, max: 1.6, perspective: 1600, k: 0.12 };
function usePaperTilt(ref: React.RefObject<HTMLDivElement | null>, enabled: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let raf = 0, px = 0, py = 0, pr = 0, lastCam = NaN, camV = 0, last = performance.now();
    const clamp = (v: number) => Math.max(-TILT.max, Math.min(TILT.max, v));
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const root = document.documentElement.style;
      const cam = parseFloat(root.getPropertyValue("--kl-depth-x")) || 0;
      if (!Number.isNaN(lastCam) && dt > 0) camV += ((cam - lastCam) / dt - camV) * Math.min(1, dt * 10);
      lastCam = cam;
      const mx = parseFloat(root.getPropertyValue("--kl-mouse-x")) || 0;
      const my = parseFloat(root.getPropertyValue("--kl-mouse-y")) || 0;
      const rx = clamp(-getScrollVelocity() * TILT.pitch - my * TILT.mouseY);
      const ry = clamp(camV * 0.02 * TILT.yaw + mx * TILT.mouseX);
      const rz = clamp(getScrollVelocity() * 0.004);
      const k = 1 - Math.pow(1 - TILT.k, dt * 60);
      px += (rx - px) * k; py += (ry - py) * k; pr += (rz - pr) * k;
      el.style.transform = Math.abs(px) + Math.abs(py) + Math.abs(pr) < 0.002 ? "" : `perspective(${TILT.perspective}px) rotateX(${px.toFixed(3)}deg) rotateY(${py.toFixed(3)}deg) rotateZ(${pr.toFixed(3)}deg)`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); el.style.transform = ""; };
  }, [ref, enabled]);
}

function FlowLayer() {
  const { timeline: t, beats, reducedMotion } = useScene();
  const tiltRef = useRef<HTMLDivElement>(null);
  usePaperTilt(tiltRef, false); // 2026-11-15 用户：每次滑动格子都先漂一下，不真实 → 关掉（滚动 / 镜头 / 鼠标都不再让纸面倾斜）
  const vp = useViewport();
  const perf = usePerfEnabled() && !reducedMotion; // 格内表演：减少动态效果或 ?perf=0 时用原静态格
  const g = t.index + t.p;
  const index: Record<string, number> = {};
  beats.forEach((b, i) => (index[b.id] = i));
  // 入场方式：默认"逐格出现"（用户 2026-11-14 偏好旧版：每段的格子在原位一张一张出现，停稳阅读，整段一起离开，
  // 下一段的格子不会从屏幕下沿提前露出）；?reveal=flow 是之前的整列随滚动上移（条漫式），留作对比
  const step = revealMode() !== "flow";
  const visible = PANELS.filter((p) => {
    if (p.hideInFlow || index[p.beat] === undefined) return false;
    const q = g - index[p.beat];
    // 没有退出阶段的段（结尾特写 closeup）读完后一直留在画面上：页面滚到底时 q 正好是 1，也不能消失
    const holdsToEnd = (beats[index[p.beat]].phases?.exit ?? 1) === 0;
    return step ? q >= 0 && (q < 1 || (holdsToEnd && q < 1.2)) : q > -0.16 && q < 1.16;
  });
  const groups: Record<string, PanelSpec[]> = {};
  // 提前离场的格（exitAt 早于同段其他格）单独成组排版：它离开后，同段其他格的位置不受影响
  const groupOf = (p: PanelSpec) => (p.exitAt && p.exitAt[1] < 0.7 ? `${p.beat}:solo:${p.key}` : p.beat);
  for (const p of visible) if (p.role !== "closeup") (groups[groupOf(p)] ??= []).push(p);
  // 逐格出现时，独占一段的格子可以有自己的阅读位置（slots.json soloPlace，例如结尾的担心格、回答格），位置换成它再排版
  if (step) for (const [id, list] of Object.entries(groups)) if (list.length === 1 && list[0].soloPlace) groups[id] = [{ ...list[0], ...list[0].soloPlace }];
  const places: Record<string, Place> = {};
  const pans: Record<string, number> = {};
  const egg = EGG_VISIBLE.has(t.beat.egg) || EGG_VISIBLE.has(beats[t.index + 1]?.egg ?? "") ? eggRectNow(vp.w, vp.h) : null;
  for (const [id, list] of Object.entries(groups)) {
    const beatId = id.split(":")[0];
    const eggHere = egg && EGG_VISIBLE.has(beats[index[beatId]].egg) ? egg : null;
    if (vp.portrait && list.length === 1 && list[0].portraitPlace) {
      places[list[0].key] = { ...list[0].portraitPlace };
    } else if (vp.portrait) {
      // 竖屏：整列的下沿停在蛋的上方（蛋在下半屏时），放不下就在停留阶段缓慢上移阅读
      const bottom = eggHere && eggHere.y > 30 ? eggHere.y - 1 : 95;
      const r = columnPlaces(list, vp.w, vp.h, 4, bottom);
      Object.assign(places, r.places);
      for (const p of list) pans[p.key] = r.pan;
    } else {
      Object.assign(places, fitPlaces(list, vp.w, vp.h, 96));
      if (eggHere) avoidEgg(list, places, eggHere, vp.w, vp.h);
    }
  }
  // 单格太大显得笨重（2026-11-15：饭碗大横幅占 85vw）：横屏下宽度上限 66vw，绕中心缩小，不改比例
  if (!vp.portrait) {
    for (const [k, pl] of Object.entries(places)) {
      const MAXW = 66;
      if (pl.w > MAXW) {
        const cy = pl.y + hOf(PANELS.find((q) => q.key === k)!, pl.w, vp.w, vp.h) / 2;
        const nh = hOf(PANELS.find((q) => q.key === k)!, MAXW, vp.w, vp.h);
        places[k] = { x: pl.x + (pl.w - MAXW) / 2, y: cy - nh / 2, w: MAXW };
      }
    }
  }
  return (
    // 画格是最近的一层：整层随鼠标做比厨房桌面更大的视差（KitchenLayers 发布在 <html> 上的 --kl-mouse-*，触屏和减少动态效果时为 0）
    <div ref={tiltRef} data-comic-flow className="pointer-events-none fixed inset-0 z-10" style={{ transformOrigin: "50% 50%", willChange: "transform",  translate: `calc(var(--kl-mouse-x, 0) * ${-PAPER_PARALLAX.x}vw) calc(var(--kl-mouse-y, 0) * ${-PAPER_PARALLAX.y}vh)` }}>
      {visible.map((p) => {
        const q = g - index[p.beat];
        if (p.role === "closeup") return <CloseupShot key={p.key} p={p} q={q} portrait={vp.portrait} vw={vp.w} reducedMotion={reducedMotion} seconds={beats[index[p.beat]].seconds} />;
        const i = p.order ?? 0;
        const pos = { ...(places[p.key] ?? { x: p.x, y: p.y, w: p.w }) };
        const hVh = hOf(p, pos.w, vp.w, vp.h);
        const pan = pans[p.key] ?? 0;
        let dy: number, stage: Stage, reveal: { on: boolean; off: [number, number]; scale: number; origin: string } | null = null;
        if (step) {
          // 逐格出现：本段进入阶段里按 order 错开，每格从自己的方向（slots.json from）小幅滑入并淡入，停在原位；
          // 退出阶段整段淡出并略向上离开。格子位置仍用新版布局（fitPlaces / columnPlaces）。
          const b = beats[index[p.beat]];
          const ph = b.phases ?? { enter: 0.3, action: 0, hold: 0.45, exit: 0.25 };
          const enterEnd = Math.max(0.05, ph.enter + ph.action * 0.5);
          const exitStart = ph.enter + ph.action + ph.hold;
          const group = groups[groupOf(p)] ?? [p];
          const n = group.length;
          const rank = group.filter((o) => (o.order ?? 0) < i).length;
          const span = n === 1 ? 1 : 0.62;
          const [s0, s1] = p.enterAt ?? (() => { const a = n === 1 ? 0 : (rank * (1 - span)) / (n - 1); return [a * enterEnd, (a + span) * enterEnd]; })();
          const [e0, e1] = p.exitAt ?? [exitStart, 1];
          // 滚动只决定"该不该在"：越过本格入场窗口的 35% 出现，越过退出窗口的 12% 离开；
          // 淡入淡出本身按真实时间播完（<Reveal>，约 0.5 s），停在任何滚动位置都不会留下半透明的格子
          // （2026-11-15 用户：宽屏下停在退出阶段，寻找段两格半透明地挂在画面上缘）
          const holds = (ph.exit ?? 1) === 0;
          const tIn = s0 + 0.35 * (s1 - s0);
          const tOut = holds ? Infinity : e0 + 0.12 * (e1 - e0);
          const on = q >= tIn && q < tOut;
          const panNow = pan * clamp01((q - s1) / Math.max(1e-6, e0 - s1));
          dy = -panNow;
          const topVh = pos.y + dy;
          stage = { vis: on ? clamp01((Math.min(100, topVh + hVh) - Math.max(0, topVh)) / hVh) : 0, entered: on, leaving: q >= tOut };
          reveal = { on, off: q >= tOut ? [0, -8] : p.from === "seam" ? [0, 0] : offsetFor(p.from, 0), scale: q >= tOut ? 1 : 1 + ENTER_SCALE, origin: `${(pos.x + pos.w / 2).toFixed(2)}vw ${(pos.y + dy + hVh / 2).toFixed(2)}vh` };
        } else {
          const [s0, s1] = p.enterAt ?? [-0.14 + i * 0.05, 0.34];
          const [e0, e1] = p.exitAt ?? [0.7 + i * 0.03, 1.14];
          // 竖屏整列较高时：停留阶段由滚动直接带动缓慢上移（读条漫），离场从上移后的位置继续
          const panNow = pan * clamp01((q - s1) / (e0 - s1));
          const enterOff = 100 - pos.y + 4;
          const exitOff = pos.y - pan + hVh + 4;
          dy = -panNow;
          if (q < s1) dy = enterOff * (1 - outCubic((q - s0) / (s1 - s0)));
          else if (q > e0) dy = -pan - exitOff * inQuad((q - e0) / (e1 - e0));
          // 格内表演的触发看格子在屏幕上的真实状态：入场结束、可见比例、是否开始离场（竖屏整列上移时也成立）
          const topVh = pos.y + dy;
          stage = { vis: clamp01((Math.min(100, topVh + hVh) - Math.max(0, topVh)) / hVh), entered: q >= s1 - 0.02, leaving: q > e0 };
        }
        // 滚动带动的格内动画进度（SeqPanel / TurnPanel）：这一段"停留"阶段的滚动进度 0–1，之前 0、之后 1
        const bph = beats[index[p.beat]].phases ?? { enter: 0.3, action: 0, hold: 0.45, exit: 0.25 };
        // 格内序列动画由滚动带动，并且一定在 ANIM_SPAN_VH（约划两三下）之内演完，之后可以继续滚（用户 2026-11-15：保证所有格内动画在滚两下之内播完）
        const beatVh = beats[index[p.beat]].lengthVh;
        const span = Math.min(bph.action + bph.hold, ANIM_SPAN_VH / Math.max(1, beatVh));
        const scrub = Math.min(1, Math.max(0, (q - bph.enter) / Math.max(0.01, span)));
        const reading = perf && stage.entered && !stage.leaving && stage.vis >= 0.9; // 静止读格：妈妈的脸格才会眨眼
        const panel =
          p.key === "p1a" ? <SeqPanel p={p} pos={pos} dy={dy} scrub={scrub} animate={perf} frames={P1A_FRAMES} schedule={P1A_SCHEDULE} blend staticSrc={P1A_FRAMES[5]} />
          : p.key === "p1d" ? <SeqPanel p={p} pos={pos} dy={dy} scrub={scrub} animate={perf} frames={P1D_FRAMES} schedule={P1D_SCHEDULE} blend staticSrc={P1D_FRAMES[5]} />
          : p.key === "p2a" ? <SeqPanel p={p} pos={pos} dy={dy} scrub={scrub} animate={perf} frames={P2A_FRAMES} schedule={P2A_SCHEDULE} blend staticSrc={P2A_FRAMES[5]} />
          : p.key === "p2b" ? <SeqPanel p={p} pos={pos} dy={dy} scrub={scrub} animate={perf} frames={P2B_FRAMES} schedule={P2B_SCHEDULE} scrubLoop={{ period: P2B_SEQ.length * P2B_STEP, cycles: 2, hitFrames: [4] }} staticSrc={P2B_FRAMES[0]} />
          : p.key === "p3d" ? <HearPanel p={p} pos={pos} dy={dy} q={q} stage={stage} animate={perf} />
          : p.key === "p2d" ? <StirfryPanel p={p} pos={pos} dy={dy} q={q} stage={stage} animate={perf} textP={Math.min(1, scrub * 1.5)} />
          : p.key === "p2e" ? <SeqPanel p={p} pos={pos} dy={dy} scrub={scrub} animate={perf} frames={P2E_FRAMES} schedule={P2E_SCHEDULE} loop={P2E_LOOP} staticSrc={P2E_FRAMES[0]} />
          : p.key === "p3b" ? <SeqPanel p={p} pos={pos} dy={dy} scrub={Math.min(1, scrub * 2)} animate={perf} frames={P3B_FRAMES} schedule={P3B_SCHEDULE} staticSrc={P3B_FRAMES[5]} />
          : p.key === "p4b" ? <SeqPanel p={p} pos={pos} dy={dy} scrub={scrub} animate={perf} frames={P4B_FRAMES} schedule={P4B_SCHEDULE} staticSrc={P4B_FRAMES[5]} />
          : p.key === "p4c" ? <SeqPanel p={p} pos={pos} dy={dy} scrub={scrub} animate={perf} frames={P4C_FRAMES} schedule={P4C_SCHEDULE} staticSrc={P4C_FRAMES[5]} />
          : p.key === "p3a" ? <SaucePanel p={p} pos={pos} dy={dy} q={q} stage={stage} animate={perf} />
          : p.key === "p4d" ? <SeqPanel p={p} pos={pos} dy={dy} scrub={scrub} animate={perf} frames={P4D_FRAMES} schedule={P4D_SCHEDULE} staticSrc={P4D_FRAMES[7]} />
          : p.key === "p6d" ? <SeqPanel p={p} pos={pos} dy={dy} scrub={scrub} animate={perf} frames={P6D_FRAMES} schedule={P6D_SCHEDULE} text={P6D_TEXT} staticSrc="/assets/comic-v3/p6d.webp" />
          : p.key === "p5f" ? <SeqPanel p={p} pos={pos} dy={dy} scrub={scrub} animate={perf} frames={P5F_FRAMES} schedule={P5F_SCHEDULE} staticSrc={P5F_FRAMES[5]} />
          : p.key === "p6a" ? <SeqPanel p={p} pos={pos} dy={dy} scrub={scrub} animate={perf} frames={P6A_FRAMES} schedule={P6A_SCHEDULE} staticSrc={P6A_FRAMES[0]} />
          : p.key === "p5b" ? <SeqPanel p={p} pos={pos} dy={dy} scrub={scrub} animate={perf} frames={P5B_FRAMES} schedule={P5B_SCHEDULE} text={P5B_TEXT} staticSrc="/assets/comic-v3/p5b.webp" />
          : p.key === "p5e" ? <TurnPanel p={p} pos={pos} dy={dy} scrub={scrub} animate={perf} />
          : p.key === "p6e" ? <DialoguePanel p={p} pos={pos} dy={dy} q={q} stage={stage} animate={perf} />
          : <FlowPanel push={false ? clamp01((q - (beats[index[p.beat]].phases?.enter ?? 0.3)) / Math.max(0.05, 1 - (beats[index[p.beat]].phases?.enter ?? 0.3))) : 0} p={p} pos={pos} dy={dy} blink={perf && BLINK_PANELS.has(p.key) ? reading : null} idle={perf && IDLE[p.key] ? stage.entered && !stage.leaving && stage.vis >= 0.5 : null} textP={perf && BUBBLES[p.key] ? Math.min(1, scrub * 1.5) : undefined} />;
        // 每一格都派发 comic:panel（到位 / 离场 / 复位），声音会话按格子挂声音
        const perch = p.key === PERCH_PANEL && !vp.portrait;
        return (
          <Fragment key={p.key}>
            {reveal ? <Reveal on={reveal.on} off={reveal.off} scale={reveal.scale} origin={reveal.origin} reduced={reducedMotion}>{panel}</Reveal> : panel}
            {perch && <PerchEgg pos={pos} dy={dy} show={stage.vis > 0.55 && !stage.leaving} />}
            <PanelSignal k={p.key} q={q} stage={stage} />
          </Fragment>
        );
      })}
      {perf && <FrameReact />}
    </div>
  );
}


/**
 * 结尾独立特写：笑点格离开后，妈妈的表情格单独停在画面中央（原图不放大超过 1.4 倍）。
 * 进入阶段由滚动带动轻轻上浮落定；落定后（停留阶段）脸旁依次出现三个手绘感圆点，真实时间、只播一次、停在“…”；回滚到落定前就收起。
 */
function CloseupShot({ p, q, portrait, vw, reducedMotion, seconds }: { p: PanelSpec; q: number; portrait: boolean; vw: number; reducedMotion: boolean; seconds: Record<string, number> }) {
  const aspect = useNaturalAspect(p.src, p.aspect);
  const perfOn = usePerfEnabled();
  const nativeW = 966; // p6f 新素材原始宽度（comic-v5/p6f/base.webp）
  // 结尾的妈妈反应是三个大画面之一：最多放大到原图 1.4 倍，避免发虚
  const wPx = portrait ? Math.min(vw * 0.9, nativeW * 1.4) : Math.min(vw * 0.52, nativeW * 1.4);
  const k = outCubic((q + 0.02) / 0.42); // 进入阶段 0.5：0.4 处已落定
  const stable = q >= 0.42;
  if (q < -0.05) return null;
  return (
    <div className="panel-frame absolute left-1/2 top-1/2" style={{ width: wPx, aspectRatio: `${aspect}`, transform: `translate(-50%, calc(-50% + ${(1 - k) * 7}vh))`, opacity: k }}>
      {/* 妈妈的反应：瞪大 → 看碗 → 看观众 → 半闭眼 → 慢眨眼 / 嘴角抽动，额头黑线和汗滴（ReactionFace）；减少动态效果只显示瞪大的静帧 */}
      <ReactionFace active={stable && !reducedMotion && perfOn} />
      {stable && <Dots key="dots" instant={reducedMotion} delay={seconds.dotDelay ?? 0.5} gap={seconds.dotGap ?? 0.6} portrait={portrait} />}
      {/* 三个点全部出现后，再留约 1.6 秒安静画面，才轻轻出现“再看一次” */}
      {stable && <ReplayButton key="replay" afterMs={((seconds.dotDelay ?? 0.5) + 2 * (seconds.dotGap ?? 0.6) + 1.6) * 1000} instant={reducedMotion} />}
    </div>
  );
}

/**
 * 结尾的“再看一次”：低调的小字按钮，在妈妈特写下方，不压人物表情。点了走统一重置入口（src/lib/replay.ts）：
 * 立即回到开场，蛋、漫画、格内表演、单次音效都复位，声音开关保持用户的选择。键盘可用（原生 button，Enter / 空格），
 * 减少动态效果时不做淡入。
 */
function ReplayButton({ afterMs, instant }: { afterMs: number; instant: boolean }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setShown(true), afterMs);
    return () => window.clearTimeout(id);
  }, [afterMs]);
  return (
    <button
      type="button"
      aria-label="再看一次（回到开头）"
      tabIndex={shown ? 0 : -1}
      onClick={() => {
        (document.activeElement as HTMLElement | null)?.blur();
        replayStory();
      }}
      className="absolute left-1/2 top-full flex -translate-x-1/2 select-none items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8a6a4a]/60"
      style={{
        marginTop: "2.6vh",
        pointerEvents: shown ? "auto" : "none",
        opacity: shown ? 1 : 0,
        transition: instant ? "none" : "opacity 700ms ease-out",
        color: "rgba(74,52,32,0.72)",
        background: "rgba(255,250,240,0.55)",
        border: "1px solid rgba(74,52,32,0.22)",
        fontSize: "clamp(12px, 0.95vw, 14px)",
        letterSpacing: "0.08em",
        fontFamily: '"PingFang SC","Hiragino Sans GB",system-ui,sans-serif',
      }}
    >
      <span aria-hidden style={{ fontSize: "1.05em", lineHeight: 1 }}>↺</span>
      再看一次
    </button>
  );
}

/** 三个点：一个、两个、三个，停在“…”。不循环。墨色取自线稿，形状略不规则（手绘感），每个点出现时只有一次轻微落笔。 */
const DOT_PATHS = [
  "M6.2 1.1C9.3 1.3 11.4 3.6 11.1 6.6 10.8 9.6 8.3 11.4 5.4 11 2.5 10.6 0.7 8.3 1 5.5 1.3 2.8 3.3 0.9 6.2 1.1Z",
  "M5.8 0.9C8.9 0.7 11.2 2.9 11.3 5.9 11.4 9 9.1 11.3 6 11.2 2.9 11.1 0.8 8.8 0.9 5.8 1 3 2.9 1.1 5.8 0.9Z",
  "M6.4 1.3C9.5 1.6 11.3 4 10.9 7 10.5 9.8 8 11.5 5.1 11.1 2.3 10.7 0.6 8.1 1.1 5.3 1.6 2.7 3.6 1 6.4 1.3Z",
];
function Dots({ instant, delay, gap, portrait }: { instant: boolean; delay: number; gap: number; portrait: boolean }) {
  const [n, setN] = useState(instant ? 3 : 0);
  useEffect(() => {
    if (instant) return;
    const ids = [0, 1, 2].map((i) => window.setTimeout(() => setN(i + 1), (delay + i * gap) * 1000));
    return () => ids.forEach((id) => window.clearTimeout(id));
  }, [instant, delay, gap]);
  // 三个点各配一下"嗒"：和接蛋前画外的三下轻跳是同一组声音，音高逐个降低；声音比点早约 80 ms（先听见，再看见）。
  // 减少动态效果时点一次出齐，但声音仍按同样的节奏响（和切菜格的做法一致）；静音、未解锁、后台时混音器自己丢弃。
  useEffect(() => {
    const TAP = [{ rate: 1, gain: 1 }, { rate: 0.89, gain: 0.85 }, { rate: 0.79, gain: 0.7 }];
    const ids = TAP.map((t, i) => window.setTimeout(
      () => window.dispatchEvent(new CustomEvent(KITCHEN_ONESHOT_EVENT, { detail: { sound: `hopTap${i + 1}`, ...t } })),
      Math.max(0, (delay + i * gap) * 1000 - 80),
    ));
    return () => ids.forEach((id) => window.clearTimeout(id));
  }, [delay, gap]);
  const size = portrait ? "4vw" : "clamp(14px, 1.35vw, 22px)";
  return (
    <div
      aria-hidden
      className="absolute flex items-center"
      style={portrait ? { right: "4%", top: "calc(100% + 2.2vh)", gap: `calc(${size} * 0.9)` } : { left: "calc(100% + 1.6vw)", top: "40%", gap: `calc(${size} * 0.9)` }}
    >
      {DOT_PATHS.map((d, i) => (
        <svg key={i} viewBox="0 0 12 12" style={{ width: size, height: size, opacity: i < n ? 1 : 0, transform: i < n ? "scale(1)" : "scale(0.55)", transition: instant ? "none" : "opacity 160ms ease-out, transform 220ms cubic-bezier(.3,1.6,.5,1)" }}>
          <path d={d} fill="#3a2418" />
        </svg>
      ))}
      <span className="sr-only">…</span>
    </div>
  );
}

/**
 * 逐格出现模式的出入场：on 由滚动决定，过渡按真实时间播放（CSS transition）。挂载时先以"不在"状态画一帧再切到 on，
 * 快速滚进某段（格子一挂载就该在）也有淡入。off：不在时的位移（入场前 = 格子来的方向，离场后 = 向上 8vh）。
 * 包一层铺满的 absolute 容器，子元素的 vw / vh 定位不变。入场前还略放大（paper.ts ENTER_SCALE，以格子中心为原点），落定时缩回 1。
 */
function Reveal({ on, off, scale, origin, reduced, children }: { on: boolean; off: [number, number]; scale: number; origin: string; reduced: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let id = requestAnimationFrame(() => { id = requestAnimationFrame(() => setShown(on)); });
    return () => cancelAnimationFrame(id);
  }, [on]);
  const [dx, dy] = reduced ? [0, 0] : off;
  const transition = reduced
    ? "opacity 0.2s linear"
    : shown
      ? "opacity 0.45s cubic-bezier(0.2, 0.7, 0.2, 1), transform 0.55s cubic-bezier(0.2, 0.8, 0.2, 1)"
      : "opacity 0.35s ease-in, transform 0.4s ease-in";
  return (
    <div className="absolute inset-0" style={{ opacity: shown ? 1 : 0, transform: shown || reduced ? "none" : `translate3d(${dx}vw, ${dy}vh, 0) scale(${scale})`, transformOrigin: origin, transition }}>
      {children}
    </div>
  );
}

function FlowPanel({ p, pos, dy, blink = null, idle = null, push = 0, textP }: { p: PanelSpec; pos: Place; dy: number; blink?: boolean | null; idle?: boolean | null; push?: number; textP?: number }) {
  const aspect = useNaturalAspect(p.src, p.aspect);
  return (
    <div data-panel={p.key} className="panel-frame absolute will-change-transform" style={{ left: `${pos.x}vw`, top: `${pos.y}vh`, width: `${pos.w}vw`, aspectRatio: `${aspect}`, transform: `translate3d(0, ${dy}vh, 0)`, boxShadow: PAPER_SHADOW, containerType: "inline-size" }}>
      {p.src && idle !== null ? (
        <IdleStack k={p.key} src={p.src} active={idle} />
      ) : p.src ? (
        // 慢慢推近：随滚动 1 → 1.035（可逆、停住就停住），大格子不再是死图；panel-frame 已 overflow: hidden
        // eslint-disable-next-line @next/next/no-img-element
        <img src={p.src} alt="" draggable={false} className="block h-full w-full select-none object-contain" style={{ transform: push > 0 ? `scale(${(1 + 0.035 * push).toFixed(4)})` : undefined, transformOrigin: "50% 55%" }} />
      ) : (
        <Placeholder label={p.label ?? ""} />
      )}
      {blink !== null && <BlinkLayer panelKey={p.key} active={blink} />}
      {textP !== undefined && BUBBLES[p.key] && <BubbleText k={p.key} progress={textP} />}
    </div>
  );
}

export default function ComicLayer({ flow = false }: { flow?: boolean }) {
  if (flow) return <FlowLayer />;
  return <SlideLayer />;
}

function SlideLayer() {
  const { timeline: t, beats } = useScene();
  const vp = useViewport();
  const beat = beats[t.index];
  const hasCloseup = beats.some((b) => b.id === "closeup");
  const hasWorry = beats.some((b) => b.id === "worry");
  // 旧版节拍表没有 closeup / worry 段：这两段的格子并回 punchline，和以前一样
  const list = PANELS.filter((p) => ((p.beat === "closeup" && !hasCloseup) || (p.beat === "worry" && !hasWorry) ? "punchline" : p.beat) === beat.id);
  const n = Math.max(1, list.length);
  const places = vp.portrait ? stackPlaces(list, vp.w, vp.h) : null;
  return (
    <div className="pointer-events-none fixed inset-0 z-10">
      {list.map((p) => {
        // 进入阶段按 order 错开：每格占进入阶段的 1/n + 重叠，减速入场
        const i = p.order ?? 0;
        const span = n === 1 ? 1 : 0.62;
        const start = n === 1 ? 0 : (i * (1 - span)) / (n - 1);
        const local = t.phase === "enter" ? Math.min(1, Math.max(0, (t.phaseP - start) / span)) : 1;
        const k = out3(local);
        const opacity = t.phase === "exit" ? 1 - in2(t.phaseP) : 1;
        const exitShift = t.phase === "exit" ? -in2(t.phaseP) * 12 : 0; // 退出时加速向上离开
        const seamProgress = t.phase === "enter" ? local : 1;
        return <Panel key={p.key} p={p} k={k} opacity={opacity} exitShift={exitShift} seamProgress={seamProgress} place={places?.[p.key]} />;
      })}
    </div>
  );
}
