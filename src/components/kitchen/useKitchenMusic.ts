"use client";
/**
 * 配乐。和 useKitchenAudio 共用同一个 AudioContext 和同一个声音开关，但不碰它的混音规则：
 *
 * - 8 条循环 stem（tools/music_build.py 合成，同速同长 20 s）解码成 AudioBuffer，**同一时刻** loop 起播，
 *   之后永远对拍；每条 stem 只有一个 GainNode，电平由 music-map.json 按场景给出（进入阶段从上一段渐变，
 *   规则与 beats.ts loopLevels 相同；段内可写 ramps），再经 setTargetAtTime 平滑，所以配乐跟着滚动换景，没有任何自己的滚动监听。
 * - stinger：向下越过 music-map 里的触发点时播一次（同一次更新越过多个只播最后一个；一次跨 40 vh 以上全部跳过；
 *   回滚不播；后台期间越过的不补播）。与 audio-map 的单次音效是两套，互不挤占。
 * - egg-bloop：开场蛋每落回锅面一次（前景派发 kitchen:oneshot eggHop，surface 为 pan 或未写），马林巴响一个五声音阶的音。
 * - 避让：前景的动作声（kitchen:oneshot / kitchen:action / comic:panel）一响，配乐总线短暂压低约 3 dB 再回来，切菜、落铲、淋汁听得清。
 * - 懒加载：用户第一次打开声音才下载并解码（约 2.2 MB），文件没解码好之前静音。
 * - 整体音量：localStorage kitchen.musicGain 或网址 ?music=（默认 1，0 = 关闭配乐），便于 A/B。
 * - 验收用的 data 属性在 <div data-kitchen-music> 上：data-ready、data-level-<stem>、data-fired、data-last。
 */
import { useEffect, useRef } from "react";
import type { Beat, Timeline } from "@/lib/beats";
import musicMap from "./music-map.json";
import { onFirstGesture } from "@/lib/after-load";

const DIR = "/assets/audio/music/";
export const STEM_NAMES = ["jazz", "home-pad", "home-pluck", "home-bass", "home-drums", "home-melody", "home-sparkle", "tender", "curious", "empty"] as const;
type Stem = (typeof STEM_NAMES)[number];
/** stem 名 → 文件名（没写的 = 同名）。jazz 是真的咖啡店爵士：music/jazz-brunch.mp3 */
const STEM_FILES: Partial<Record<Stem, string>> = { jazz: "jazz-brunch" };
/** 只加载 music-map 里有场景真的用到的 stem（旧的合成爵士 home-* 不再用，不下载） */
function usedStems(scenes: Record<string, MusicScene>): Set<Stem> {
  const out = new Set<Stem>();
  for (const sc of Object.values(scenes)) {
    for (const [k, v] of Object.entries(sc.stems)) if ((v ?? 0) > 0 && (STEM_NAMES as readonly string[]).includes(k)) out.add(k as Stem);
    for (const r of sc.ramps ?? []) if (r.to > 0 && (STEM_NAMES as readonly string[]).includes(r.sound)) out.add(r.sound as Stem);
  }
  return out;
}
type At = number | string;
type MusicRamp = { sound: string; from: number; to: number; start: At; end: At };
/** settleMs：跟滚动契合的事件——越过触发点后要在这一页"停住"这么久才响（途中如果又滚走 / 滚得很快就不响），响了之后离开这一页会很快淡出 */
type MusicStinger = { sound: string; at: At; gain?: number; rate?: number; pan?: number; settleMs?: number };
type MusicScene = { stems: Partial<Record<Stem, number>>; ramps?: MusicRamp[]; stingers?: MusicStinger[]; bloop?: boolean; props?: boolean };
const SCENES = (musicMap as unknown as { scenes: Record<string, MusicScene> }).scenes;
/** 妈妈的语气词（真人录音，见 docs/VOICE.md）：music-map.json 的 voiceAvailable 里列出的才加载，没列的保持静音、不发请求 */
const VOICE_DIR = "/assets/audio/voice/";
const VOICE_AVAILABLE = ((musicMap as unknown as { voiceAvailable?: string[] }).voiceAvailable ?? []).filter((n) => /^[a-z0-9-]+$/.test(n));
/** 厨房道具的环境声（库内录音，随机轻响，当白噪音质感）：music-map 里 props: true 的段落，每隔 PROP_MIN–PROP_MAX 秒响一个 */
const PROP_SOUNDS = ["bag-rustle", "veg-board", "board-scrape", "veg-table", "bag-down"] as const;
const PROP_DIR = "/assets/audio/";
const PROP_MIN_S = 2.5, PROP_MAX_S = 6, PROP_GAIN = 0.5;
/** 只给 music-map 的 stinger 点名用、不进随机池的道具声（勺子碰碗的"当当"、碗放桌上） */
const PROP_CUE_ONLY = ["sauce-stir", "bowl-down"] as const;
const USED = usedStems(SCENES);
const STINGER_SOUNDS = ["missing-q", "catch-chord", "yolk-ooze", "punch-dum", "end-hold", "cricket"] as const;

/** 电平平滑时间常数（秒）：慢一点，换景像混音台推子，不像开关 */
const LEVEL_TC = 0.35;
/** 配乐总线整体电平（相对 stem 的 -20 LUFS；各场景电平再乘它） */
const BUS = 0.9;
/** 音乐事件（也算"音效"，要比配乐大：不经配乐总线，直接进输出，所以不吃 BUS 的衰减） */
const STINGER_TRIM = 1.0;
/** 人声（语气词）直接进输出，不经过配乐总线（总线 0.6 会让它低于配乐床约 2 dB，听不出来——2026-11-15 用户反馈）；相对电平再乘它 */
const VOICE_GAIN = 1.1;
/** 前景动作声响起时配乐的避让：压到 0.5（约 -6 dB），0.3 s 后以 0.25 s 的时间常数回来 */
const DUCK_TO = 0.5, DUCK_HOLD_S = 0.3, DUCK_RELEASE_TC = 0.25;
/** 蛋的五声音阶（相对 C5 的变速）：C D E G A */
const BLOOP_RATES = [1, 1.122, 1.26, 1.498, 1.682];
const MAX_CROSS_VH = 40;
/** settle 事件：等待期间滚动位置动了超过这么多 vh 就算"滚走了"，不响 */
const SETTLE_SPEED_VH = 4; // 最近 0.25 s 内滚动位移不超过它，才算"停在这一页"（见 stinger 触发处）
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** 整体音乐音量倍数：网址 ?music= 优先，其次 localStorage kitchen.musicGain，默认 1；非法值当 1 */
function userGain(): number {
  const parse = (s: string | null) => { const v = s === null ? NaN : parseFloat(s); return Number.isFinite(v) ? Math.min(2, Math.max(0, v)) : null; };
  try {
    const q = parse(new URLSearchParams(window.location.search).get("music"));
    if (q !== null) return q;
  } catch { /* 忽略 */ }
  try {
    const l = parse(window.localStorage.getItem("kitchen.musicGain"));
    if (l !== null) return l;
  } catch { /* 隐私模式 */ }
  return 1;
}

type ResolveAt = (b: Beat, at: number | string) => number | null;

/** 某场景在段内进度 p 的 stem 电平（基础值 + ramps） */
function sceneLevels(b: Beat | undefined, p: number, resolve: ResolveAt): Record<Stem, number> {
  const out = Object.fromEntries(STEM_NAMES.map((s) => [s, 0])) as Record<Stem, number>;
  const m = b ? SCENES[b.id] : undefined;
  if (!b || !m) return out;
  for (const s of STEM_NAMES) out[s] = m.stems[s] ?? 0;
  const ramps = (m.ramps ?? []).map((r) => ({ ...r, a: resolve(b, r.start), z: resolve(b, r.end) })).filter((r) => r.a !== null && r.z !== null && (STEM_NAMES as readonly string[]).includes(r.sound));
  for (const s of STEM_NAMES) {
    const rs = ramps.filter((r) => r.sound === s).sort((x, y) => (x.a as number) - (y.a as number));
    let v: number | null = null;
    for (const r of rs) {
      const a = r.a as number, z = Math.max(a, r.z as number);
      if (v === null && p < a) { v = r.from; break; }
      if (p < a) break;
      v = p >= z || z === a ? r.to : r.from + (r.to - r.from) * ((p - a) / (z - a));
    }
    if (v !== null) out[s] = v;
  }
  return out;
}

/** 时间轴 → 各 stem 的目标电平（进入阶段从上一段渐变） */
export function musicLevels(t: Timeline, beats: Beat[], resolve: ResolveAt): Record<Stem, number> {
  const cur = sceneLevels(beats[t.index], t.p, resolve);
  if (t.phase !== "enter" || t.index === 0) return cur;
  const prev = sceneLevels(beats[t.index - 1], 1, resolve);
  const out = { ...cur };
  for (const s of STEM_NAMES) out[s] = prev[s] + (cur[s] - prev[s]) * clamp01(t.phaseP);
  return out;
}

function posVh(t: Timeline, beats: Beat[]) {
  let acc = 0;
  for (let i = 0; i < t.index && i < beats.length; i++) acc += beats[i].lengthVh;
  return acc + t.p * (beats[t.index]?.lengthVh ?? 0);
}

/** 两次时间轴之间向前越过的 stinger */
function crossedStingers(prev: Timeline | null, cur: Timeline, beats: Beat[], resolve: ResolveAt): MusicStinger[] {
  if (!prev) return [];
  const pos = (t: Timeline) => t.index + t.p;
  if (pos(cur) <= pos(prev)) return [];
  const out: MusicStinger[] = [];
  for (let i = prev.index; i <= cur.index && i < beats.length; i++) {
    for (const s of SCENES[beats[i].id]?.stingers ?? []) {
      const at = resolve(beats[i], s.at);
      if (at === null) continue;
      if (i + at > pos(prev) && i + at <= pos(cur)) out.push(s);
    }
  }
  return out;
}

class MusicEngine {
  private root: HTMLDivElement;
  private bus: GainNode;      // 避让
  private master: GainNode;   // 开关 / 后台 / 用户音量
  private stems: Partial<Record<Stem, { src: AudioBufferSourceNode; gain: GainNode }>> = {};
  private buffers: Record<string, AudioBuffer> = {};
  private loading: Promise<void> | null = null;
  private cancelDefer: () => void = () => {};
  private started = false;
  private on = false;
  private hidden = false;
  private disposed = false;
  private levels: Record<Stem, number> = Object.fromEntries(STEM_NAMES.map((s) => [s, 0])) as Record<Stem, number>;
  private bloop = false;
  private lastBloop = -Infinity;
  private lastShh = -Infinity;
  private scene = "";
  private shhTimer = 0;
  private props = false;
  private propTimer = 0;
  private meter: AnalyserNode | null = null;
  private meterTimer = 0;
  private lastProp = "";
  private fired = 0;
  private userGain = 1;
  private duckTimer = 0;

  constructor(private ctx: AudioContext) {
    this.root = document.createElement("div");
    this.root.hidden = true;
    this.root.dataset.kitchenMusic = "";
    this.root.dataset.ready = "0";
    this.root.dataset.fired = "0";
    document.body.appendChild(this.root);
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.bus = ctx.createGain();
    this.bus.gain.value = 1;
    this.bus.connect(this.master).connect(ctx.destination);
    // 验收用：配乐总输出的电平（dBFS，RMS）写在 data-rms-db 上，data-ctx 是 AudioContext 状态
    try {
      this.meter = ctx.createAnalyser(); this.meter.fftSize = 512;
      this.master.connect(this.meter);
      const buf = new Float32Array(this.meter.fftSize);
      this.meterTimer = window.setInterval(() => {
        if (!this.meter) return;
        this.meter.getFloatTimeDomainData(buf);
        let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        this.root.dataset.rmsDb = (10 * Math.log10(sum / buf.length + 1e-12)).toFixed(1);
        this.root.dataset.ctx = ctx.state;
        this.root.dataset.masterGain = this.master.gain.value.toFixed(3);
        this.root.dataset.stemsStarted = String(Object.keys(this.stems).length);
        this.root.dataset.jazzGain = (this.stems.jazz?.gain.gain.value ?? -1).toFixed(3);
      }, 300);
    } catch { /* 没有 Analyser：不影响出声 */ }
    this.hidden = document.visibilityState === "hidden";
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("kitchen:oneshot", this.onShot);
    window.addEventListener("kitchen:action", this.onDuck);
    window.addEventListener("comic:panel", this.onDuck);
  }

  private get audible() { return this.on && !this.hidden && this.userGain > 0; }

  private applyMaster() {
    this.master.gain.setTargetAtTime(this.audible ? BUS * this.userGain : 0, this.ctx.currentTime, 0.3);
  }

  private onVisibility = () => { this.hidden = document.visibilityState === "hidden"; this.applyMaster(); };

  /** 用户打开 / 关闭声音。第一次打开才去下载 */
  setOn(on: boolean) {
    this.on = on;
    this.userGain = userGain();
    // 慢网（2026-12-21）：配乐（jazz-brunch 1.4 MB 等）等用户第一次点 / 按键 / 触摸才下载（之前也出不了声），不和画抢带宽
    if (on && !this.loading) this.loading = new Promise<void>((done) => { this.cancelDefer = onFirstGesture(() => { this.load().then(done, done); }); });
    this.applyMaster();
  }

  private async load() {
    const names = [...STEM_NAMES.filter((n) => USED.has(n)).map((n) => STEM_FILES[n] ?? n), ...STINGER_SOUNDS.map((n) => "st-" + n), ...VOICE_AVAILABLE.map((n) => "v-" + n), ...PROP_SOUNDS.map((n) => "p-" + n), ...PROP_CUE_ONLY.map((n) => "p-" + n)];
    await Promise.all(names.map(async (n) => {
      try {
        const r = await fetch((n.startsWith("v-") ? VOICE_DIR + n.slice(2) : n.startsWith("p-") ? PROP_DIR + n.slice(2) : DIR + n) + ".mp3");
        if (!r.ok) throw new Error(String(r.status));
        const buf = await this.ctx.decodeAudioData(await r.arrayBuffer());
        if (!this.disposed) this.buffers[n] = buf;
      } catch { /* 这一条解码失败：保持静音 */ }
    }));
    if (this.disposed) return;
    this.startStems();
  }

  /** 所有 stem 同一时刻起播（同长度 → 永远对拍） */
  private startStems() {
    if (this.started) return;
    const t0 = this.ctx.currentTime + 0.1;
    for (const s of STEM_NAMES) {
      if (!USED.has(s)) continue;
      const buf = this.buffers[STEM_FILES[s] ?? s];
      if (!buf) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      src.connect(gain).connect(this.bus);
      src.start(t0);
      this.stems[s] = { src, gain };
    }
    this.started = true;
    this.root.dataset.ready = "1";
    this.setLevels(this.levels, true);
  }

  setLevels(levels: Record<Stem, number>, instant = false) {
    this.levels = levels;
    for (const s of STEM_NAMES) {
      this.root.dataset[`level${s.replace(/(^|-)(\w)/g, (_m, _d, c: string) => c.toUpperCase())}`] = levels[s].toFixed(3);
      const st = this.stems[s];
      if (!st) continue;
      if (instant) st.gain.gain.setValueAtTime(levels[s], this.ctx.currentTime);
      else st.gain.gain.setTargetAtTime(levels[s], this.ctx.currentTime, LEVEL_TC);
    }
  }

  setBloop(on: boolean) { this.bloop = on; }

  /** 道具环境声：这一段开 / 关（开了之后随机间隔轻响，关了就停） */
  setProps(on: boolean) {
    if (on === this.props) return;
    this.props = on;
    window.clearTimeout(this.propTimer);
    if (on) this.scheduleProp(1.2 + Math.random() * 2);
  }

  private scheduleProp(afterS: number) {
    this.propTimer = window.setTimeout(() => {
      if (this.disposed || !this.props) return;
      if (this.audible && this.ctx.state === "running") {
        const pool = PROP_SOUNDS.filter((n) => n !== this.lastProp && this.buffers["p-" + n]);
        const name = pool[Math.floor(Math.random() * pool.length)];
        const buf = name ? this.buffers["p-" + name] : undefined;
        if (name && buf) {
          this.lastProp = name;
          this.root.dataset.props = String(Number(this.root.dataset.props ?? "0") + 1);
          this.root.dataset.lastProp = name;
          const src = this.ctx.createBufferSource();
          src.buffer = buf; src.playbackRate.value = 0.95 + Math.random() * 0.1;
          const g = this.ctx.createGain(); g.gain.value = PROP_GAIN * (0.7 + Math.random() * 0.5) * this.userGain;
          const pan = this.ctx.createStereoPanner ? this.ctx.createStereoPanner() : null;
          if (pan) { pan.pan.value = (Math.random() * 2 - 1) * 0.6; src.connect(g).connect(pan).connect(this.ctx.destination); }
          else src.connect(g).connect(this.ctx.destination);
          src.onended = () => { src.disconnect(); g.disconnect(); pan?.disconnect(); };
          src.start();
        }
      }
      this.scheduleProp(PROP_MIN_S + Math.random() * (PROP_MAX_S - PROP_MIN_S));
    }, afterS * 1000);
  }

  /** 当前场景编号（写在 data-scene 上，useKitchenAudio 据此在结尾特写里不播"嗒"） */
  setScene(id: string) { this.scene = id; this.root.dataset.scene = id; }

  /** 跟场景绑定的、离开场景要淡出的声音（settleMs 事件） */
  private live = new Map<string, { src: AudioBufferSourceNode; g: GainNode }[]>();

  /** 离开 sceneId 这一页：它的 settle 事件还在响的话 0.15 s 内淡出（快速滑过时不拖着尾巴） */
  fadeLive(sceneId: string) {
    const list = this.live.get(sceneId);
    if (!list) return;
    this.live.delete(sceneId);
    const now = this.ctx.currentTime;
    for (const v of list) { try { v.g.gain.cancelScheduledValues(now); v.g.gain.setTargetAtTime(0, now, 0.05); v.src.stop(now + 0.3); } catch { /* 已结束 */ } }
  }

  stinger(name: string, gain = 0.5, rate = 1, pan = 0, liveTag?: string) {
    const voice = this.buffers["v-" + name];
    const buf = this.buffers["st-" + name] ?? voice ?? this.buffers["p-" + name];
    if (!buf || !this.audible || this.ctx.state !== "running") return false;
    const src = this.ctx.createBufferSource();
    src.buffer = buf; src.playbackRate.value = rate;
    const g = this.ctx.createGain(); g.gain.value = (voice ? gain * VOICE_GAIN : gain * STINGER_TRIM) * this.userGain;
    const panner = pan !== 0 && typeof this.ctx.createStereoPanner === "function" ? this.ctx.createStereoPanner() : null;
    if (panner) { panner.pan.value = Math.max(-1, Math.min(1, pan)); src.connect(g).connect(panner).connect(this.ctx.destination); }
    else src.connect(g).connect(this.ctx.destination);
    src.onended = () => { src.disconnect(); g.disconnect(); panner?.disconnect(); };
    src.start();
    if (liveTag) { const l = this.live.get(liveTag) ?? []; l.push({ src, g }); this.live.set(liveTag, l); }
    if (voice) this.onDuck(buf.duration * 1000 + 150, 0.55); // 人声说话时配乐退到后面
    if (name === "boy-shh") this.lastShh = performance.now(); // 滚动触发和事件触发共用 5 s 间隔，不会嘘两次
    this.fired += 1;
    this.root.dataset.fired = String(this.fired);
    this.root.dataset.last = name;
    return true;
  }

  private onShot = (e: Event) => {
    const d = (e as CustomEvent<{ sound?: unknown; surface?: unknown }>).detail;
    if (d?.sound === "eggHop") {
      const now = performance.now();
      if (!this.bloop || (d.surface !== undefined && d.surface !== "pan") || now - this.lastBloop < 1800) return;
      if (this.stinger("egg-bloop", 0.3, BLOOP_RATES[Math.floor(Math.random() * BLOOP_RATES.length)])) this.lastBloop = now;
      return;
    }
    if (d?.sound === "momUh") {
      // 汗滴出来时的"呃"（结尾特写，前景 ReactionFace 派发；rate 控制第二声略低）
      const r = (e as CustomEvent<{ rate?: unknown }>).detail?.rate;
      if (this.scene === "closeup") this.stinger("mom-uh", 0.9, typeof r === "number" ? r : 1);
      return;
    }
    if (typeof d?.sound === "string" && /^hopTap[123]$/.test(d.sound)) {
      const n = Number(d.sound.slice(-1));
      // 结尾三个点（前景派发 hopTap1/2/3）：不再是"嗒"，换成蟋蟀的一声，三个点逐个略降调（2026-11-15 用户：嗒嗒嗒表达无语太局限、不明显）
      if (this.scene === "closeup") this.stinger("cricket", 0.55, [1.04, 1, 0.95][n - 1]);
      // 结尾特写只有三个"无语"的声音（蟋蟀），没有"嘘"（2026-11-15 用户：嘘只属于酱油瓶那一幕 listen）
      return;
    }
    this.onDuck();
  };

  /** 前景动作声：配乐总线压低一小下 */
  private onDuck = (holdMs: number | Event = DUCK_HOLD_S * 1000, to = DUCK_TO) => {
    if (!this.audible) return;
    const hold = typeof holdMs === "number" ? holdMs : DUCK_HOLD_S * 1000;
    const now = this.ctx.currentTime;
    this.bus.gain.cancelScheduledValues(now);
    this.bus.gain.setTargetAtTime(to, now, 0.02);
    window.clearTimeout(this.duckTimer);
    this.duckTimer = window.setTimeout(() => {
      if (!this.disposed) this.bus.gain.setTargetAtTime(1, this.ctx.currentTime, DUCK_RELEASE_TC);
    }, hold);
  };

  dispose() {
    this.cancelDefer();
    this.disposed = true;
    window.clearTimeout(this.duckTimer);
    window.clearTimeout(this.shhTimer);
    window.clearTimeout(this.propTimer);
    window.clearInterval(this.meterTimer);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("kitchen:oneshot", this.onShot);
    window.removeEventListener("kitchen:action", this.onDuck);
    window.removeEventListener("comic:panel", this.onDuck);
    for (const st of Object.values(this.stems)) { try { st.src.stop(); } catch { /* 已停 */ } }
    this.stems = {};
    try { this.master.disconnect(); this.bus.disconnect(); } catch { /* 忽略 */ }
    this.root.remove();
  }
}

type Args = {
  /** useKitchenAudio 的 AudioContext（同一个，录音 / 调试工具只需要接一个） */
  getCtx: () => AudioContext | null;
  soundOn: boolean;
  timeline: Timeline;
  beats: Beat[];
  /** 触发点解析（useKitchenAudio 的 resolveAt）：数字、enterEnd / actionEnd / holdEnd±偏移、@共享事件 */
  resolveAt: ResolveAt;
};

export function useKitchenMusic({ getCtx, soundOn, timeline, beats, resolveAt }: Args) {
  const engine = useRef<MusicEngine | null>(null);
  const soundOnRef = useRef(soundOn);
  useEffect(() => { soundOnRef.current = soundOn; }, [soundOn]);

  useEffect(() => {
    const ctx = getCtx();
    if (!ctx) return;
    const e = new MusicEngine(ctx);
    engine.current = e;
    e.setOn(soundOnRef.current);
    return () => { e.dispose(); engine.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { engine.current?.setOn(soundOn); }, [soundOn]);

  const sceneRef = useRef("");
  // 电平：完全由节拍表 + music-map 推导
  useEffect(() => {
    engine.current?.setLevels(musicLevels(timeline, beats, resolveAt));
    engine.current?.setBloop(SCENES[timeline.beat.id]?.bloop === true);
    if (sceneRef.current && sceneRef.current !== timeline.beat.id) engine.current?.fadeLive(sceneRef.current);
    sceneRef.current = timeline.beat.id;
    engine.current?.setScene(timeline.beat.id);
    engine.current?.setProps(SCENES[timeline.beat.id]?.props === true);
  }, [timeline, beats, resolveAt]);

  // stinger：向下越过触发点时播一次
  const prevT = useRef<Timeline | null>(null);
  const latest = useRef(timeline);
  const posHist = useRef<{ t: number; p: number }[]>([]); // 最近约 0.6 s 的滚动位置（vh），给 settle 判断速度用
  useEffect(() => {
    latest.current = timeline;
    const now = performance.now();
    const h = posHist.current;
    h.push({ t: now, p: posVh(timeline, beats) });
    while (h.length > 1 && now - h[0].t > 600) h.shift();
  }, [timeline, beats]);
  useEffect(() => {
    if (document.visibilityState === "hidden") { prevT.current = timeline; return; }
    const prev = prevT.current;
    prevT.current = timeline;
    if (!soundOn) return;
    const crossed = crossedStingers(prev, timeline, beats, resolveAt);
    if (crossed.length === 0) return;
    if (prev && Math.abs(posVh(timeline, beats) - posVh(prev, beats)) > MAX_CROSS_VH) return; // 拖滚动条 / 跳转：全部跳过
    const s = crossed[crossed.length - 1];
    if (s.settleMs) {
      // 跟滚动契合：很快滑过这一页就不响；停在这一页（或慢慢进来）才响。
      // 2026-11-15：原来要求"settleMs 内位移 < 12vh"，Lenis 改成 lerp 之后一次滑动的长尾本身就超过 12vh，蛋黄咕嘟、搅拌这类声音就全被判成"滑过去了"。
      // 改成看速度：settleMs 之后，最近 0.25 s 内滚动位移 < SETTLE_SPEED_VH 才响；还在动就每 120 ms 再看一次，最多等 3 s，离开这一页就放弃。
      const id = timeline.beat.id, born = performance.now();
      const tryFire = () => {
        const t = latest.current;
        if (t.beat.id !== id) return;
        const now = performance.now();
        const hist = posHist.current;
        const old = hist.find((h) => now - h.t <= 260) ?? hist[0];
        const moved = old ? Math.abs(posVh(t, beats) - old.p) : 0;
        if (moved <= SETTLE_SPEED_VH) { engine.current?.stinger(s.sound, s.gain, s.rate, s.pan, id); return; }
        if (now - born < 3000) window.setTimeout(tryFire, 120);
      };
      window.setTimeout(tryFire, s.settleMs);
      return;
    }
    engine.current?.stinger(s.sound, s.gain, s.rate, s.pan);
  }, [timeline, soundOn, beats, resolveAt]);

  // 回到前台：后台期间越过的触发点不补播
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") prevT.current = null; };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
}
