import { baseExpression, type ExpressionParams } from "../templates/cartoon.js";
import type { IdentityProfile } from "../identity/IdentityEngine.js";
import type { Emotion } from "../types/index.js";
import type { Renderer } from "./Renderer.js";
import { drawWarpedProfile, type FitTransform } from "./warp.js";

// SPEC §4.2 + §4.3 hybrid (Plan 3 — smart combination).
//
//   • Big expression changes (neutral → happy → angry…) are driven by
//     swapping which of 6 pre-rendered sprites is active, with a short
//     crossfade so the swap doesn't pop.
//   • Subtle "alive" motion (breathing / gaze / head tilt / mouth flap)
//     comes from the same mesh-warp pipeline that single-photo mode used,
//     applied to the *currently active sprite*. This is what restores the
//     feeling that the character is alive between expression changes.
//   • Blink is a region-only overlay: clip an ellipse around each eye on
//     the current sprite, draw the eyes_closed sprite (warped) only inside.
//     Outside the eye area, no pixels change → no whole-face flicker.
//
// Filtering: in sprite mode we deliberately drop the *emotion-driven* parts
// of ExpressionParams when computing the warp (eyeArc, mouthCurve, blush,
// brow lift…) because the active sprite already encodes those. Only the
// motion / gaze / head channels reach the warp. This avoids "double emotion"
// (sprite is smiling → warp also lifts mouth → corner overshoots).

export type SpriteKey =
  | "neutral"
  | "happy"
  | "sad"
  | "angry"
  | "surprised"
  | "eyes_closed";

export const SPRITE_KEYS: SpriteKey[] = [
  "neutral",
  "happy",
  "sad",
  "angry",
  "surprised",
  "eyes_closed",
];

export type SpriteSet = Record<SpriteKey, IdentityProfile>;

export class SpriteRenderer implements Renderer {
  private ctx: CanvasRenderingContext2D;
  private canvasW: number;
  private canvasH: number;
  private dpr: number;
  private fits: Record<SpriteKey, FitTransform>;
  private prevSprite: SpriteKey | null = null;
  private currSprite: SpriteKey = "neutral";
  private transition = 1;
  private fadeDur = 220;
  private lastNow = 0;
  // Procedural blush overlay (used for `shy` since it falls back to neutral
  // sprite). Lerps toward target each frame so it fades in/out smoothly.
  private currentEmotion: Emotion = "neutral";
  private blushAlpha = 0;
  // Shared offscreen canvas. Each sprite is rendered here at full opacity
  // first, then blitted to the main canvas with the desired alpha. This
  // prevents the per-triangle clip inflation (0.5 px overlap) from creating
  // visible "grid lines" during crossfade — when alpha < 1, alpha
  // compounding on the overlapped regions would otherwise paint triangle
  // edges darker than their interior.
  private offscreen: HTMLCanvasElement;
  private offscreenCtx: CanvasRenderingContext2D;

  constructor(canvas: HTMLCanvasElement, private set: SpriteSet) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    this.ctx = ctx;
    this.canvasW = canvas.width;
    this.canvasH = canvas.height;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.offscreen = document.createElement("canvas");
    this.offscreen.width = this.canvasW;
    this.offscreen.height = this.canvasH;
    const oc = this.offscreen.getContext("2d");
    if (!oc) throw new Error("offscreen 2D context unavailable");
    this.offscreenCtx = oc;
    this.fits = this.computeFits();
  }

  resize(canvas: HTMLCanvasElement): void {
    this.canvasW = canvas.width;
    this.canvasH = canvas.height;
    this.offscreen.width = this.canvasW;
    this.offscreen.height = this.canvasH;
    this.fits = this.computeFits();
  }

  destroy(): void {
    for (const key of SPRITE_KEYS) {
      try {
        this.set[key].imageBitmap.close();
      } catch {
        /* old browsers */
      }
    }
  }

  setEmotion(e: Emotion): void {
    this.currentEmotion = e;
    const target = pickEmotionSprite(e);
    if (target !== this.currSprite) {
      this.prevSprite = this.currSprite;
      this.currSprite = target;
      this.transition = 0;
      this.fadeDur = 220;
    }
  }

  private computeFits(): Record<SpriteKey, FitTransform> {
    const cssW = this.canvasW / this.dpr;
    const cssH = this.canvasH / this.dpr;
    const ref = this.set.neutral;

    const refScale = Math.min(cssW / ref.imageW, cssH / ref.imageH);
    const refOX = (cssW - ref.imageW * refScale) / 2;
    const refOY = (cssH - ref.imageH * refScale) / 2;
    const refFC = ref.headPose.faceCenter;
    const canvasFaceX = refFC.x * refScale + refOX;
    const canvasFaceY = refFC.y * refScale + refOY;
    const refFaceSize = computeFaceSize(ref);
    const canvasFaceSize = refFaceSize * refScale;

    const fits = {} as Record<SpriteKey, FitTransform>;
    for (const key of SPRITE_KEYS) {
      const s = this.set[key];
      const sFaceSize = computeFaceSize(s);
      const scale = canvasFaceSize / sFaceSize;
      const sFC = s.headPose.faceCenter;
      const ox = canvasFaceX - sFC.x * scale;
      const oy = canvasFaceY - sFC.y * scale;
      fits[key] = { scale, ox, oy };
    }
    return fits;
  }

  draw(params: ExpressionParams): void {
    const now = performance.now();
    const dt = this.lastNow ? Math.max(1, now - this.lastNow) : 16;
    this.lastNow = now;
    if (this.transition < 1) {
      this.transition = Math.min(1, this.transition + dt / this.fadeDur);
    }

    const c = this.ctx;
    const cssW = this.canvasW / this.dpr;
    const cssH = this.canvasH / this.dpr;
    c.save();
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, cssW, cssH);

    // Motion-only params → drives "alive" micro-motion (breath, gaze, head
    // tilt, mouth flap) without re-applying emotion deformations the sprite
    // itself already encodes. shy gets damped head motion so it reads as
    // bashful / introverted rather than active.
    const motion = motionOnly(params, this.currentEmotion);

    // 1. Crossfade between previous and current emotion sprites. Each sprite
    //    is rendered to the offscreen canvas at full opacity first, then
    //    blitted to the main canvas with the desired alpha. Without this
    //    indirection, the per-triangle clip inflation (≈0.5 px overlap) would
    //    produce alpha-compounded "grid lines" along triangle edges during
    //    crossfade.
    if (this.prevSprite && this.transition < 1) {
      this.renderToOffscreen(this.prevSprite, motion);
      c.globalAlpha = 1 - this.transition;
      c.drawImage(this.offscreen, 0, 0, cssW, cssH);
    }
    this.renderToOffscreen(this.currSprite, motion);
    c.globalAlpha = this.prevSprite && this.transition < 1 ? this.transition : 1;
    c.drawImage(this.offscreen, 0, 0, cssW, cssH);
    c.globalAlpha = 1;

    // 2. Blink region overlay: clip to eye area on the *current* sprite, draw
    //    the eyes_closed sprite (warped, no eye-affecting params) on top. Only
    //    pixels inside the eye ellipses change → no whole-face flicker.
    //    Same offscreen trick — render eyes_closed at full alpha then blit.
    const blinkAmt = blinkAmount(params);
    if (blinkAmt > 0) {
      const closedMotion: ExpressionParams = {
        ...motion,
        // The closed-eye sprite already has the lids in the right place.
        // Don't let any eye-related warp params re-deform them.
        pupilDx: 0,
        pupilDy: 0,
        pupilScale: 1,
      };
      this.renderToOffscreen("eyes_closed", closedMotion);
      c.save();
      this.clipEyeRegions(this.set[this.currSprite], this.fits[this.currSprite]);
      c.globalAlpha = blinkAmt;
      c.drawImage(this.offscreen, 0, 0, cssW, cssH);
      c.globalAlpha = 1;
      c.restore();
    }

    // 3. Procedural blush overlay (currently only `shy`, since it shares the
    //    neutral sprite). Smooth fade in/out via blushAlpha lerp.
    const blushTarget = this.currentEmotion === "shy" ? 1 : 0;
    this.blushAlpha += (blushTarget - this.blushAlpha) * Math.min(1, dt / 240);
    if (this.blushAlpha > 0.02) {
      this.drawBlush(this.set[this.currSprite], this.fits[this.currSprite], this.blushAlpha);
    }

    c.restore();
  }

  // Render a single sprite (with mesh warp) to the shared offscreen canvas
  // at full opacity. The caller blits this to the main canvas with whatever
  // alpha the situation calls for. Bypasses the alpha-compounding artifact
  // that happens when drawWarpedProfile's per-triangle clip overlaps are
  // drawn directly with alpha < 1.
  private renderToOffscreen(key: SpriteKey, params: ExpressionParams): void {
    const oc = this.offscreenCtx;
    const cssW = this.canvasW / this.dpr;
    const cssH = this.canvasH / this.dpr;
    oc.save();
    oc.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    oc.clearRect(0, 0, cssW, cssH);
    drawWarpedProfile(oc, this.set[key], params, this.fits[key]);
    oc.restore();
  }

  private drawBlush(
    profile: IdentityProfile,
    fit: FitTransform,
    intensity: number,
  ): void {
    const c = this.ctx;
    // Cheek anchors derived from landmarks so blush lands on the actual
    // cheekbone area, no matter how the sprite is composed. We use the
    // midpoint between the eye-bottom and the mouth-corner on each side.
    const lm = profile.landmarks;
    const leftCheek = midpoint(lm[145], lm[61]);
    const rightCheek = midpoint(lm[374], lm[291]);
    const faceW = computeFaceWidth(profile) * fit.scale;
    const r = Math.max(20, faceW * 0.13);

    c.save();
    for (const cheek of [leftCheek, rightCheek]) {
      const cx = cheek.x * fit.scale + fit.ox;
      const cy = cheek.y * fit.scale + fit.oy;
      const grad = c.createRadialGradient(cx, cy, 0, cx, cy, r);
      grad.addColorStop(0, `rgba(255, 110, 130, ${0.45 * intensity})`);
      grad.addColorStop(0.6, `rgba(255, 110, 130, ${0.18 * intensity})`);
      grad.addColorStop(1, "rgba(255, 110, 130, 0)");
      c.fillStyle = grad;
      c.beginPath();
      c.ellipse(cx, cy, r * 1.1, r * 0.8, 0, 0, Math.PI * 2);
      c.fill();
    }
    c.restore();
  }

  private clipEyeRegions(profile: IdentityProfile, fit: FitTransform): void {
    const c = this.ctx;
    c.beginPath();
    for (const eye of [profile.features.leftEye, profile.features.rightEye]) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const i of eye.ringIdx) {
        const lm = profile.landmarks[i];
        const x = lm.x * fit.scale + fit.ox;
        const y = lm.y * fit.scale + fit.oy;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      // Inflate so the clip covers eyelashes/lid edges and hides any tiny
      // alignment drift between sprites.
      const rx = (maxX - minX) / 2 + 12;
      const ry = (maxY - minY) / 2 + 9;
      c.moveTo(cx + rx, cy);
      c.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    }
    c.clip();
  }
}

// Map an Emotion to the sprite key used to render it. Emotions with no
// dedicated sprite fall back to neutral (we can layer procedural overlays
// later if needed).
function pickEmotionSprite(e: Emotion): SpriteKey {
  if (e === "happy" || e === "sad" || e === "angry" || e === "surprised") {
    return e;
  }
  return "neutral";
}

// Strip out emotion-driven params; keep only the "alive" motion channels
// (gaze + head micro-motion + breathing + talking mouth flap).
// `shy` damps head motion further so it reads as bashful / inward.
function motionOnly(params: ExpressionParams, emotion: Emotion): ExpressionParams {
  const headScale = emotion === "shy" ? 0.35 : 1;
  return {
    ...baseExpression,
    pupilDx: params.pupilDx,
    pupilDy: params.pupilDy,
    pupilScale: params.pupilScale,
    headTilt: params.headTilt * headScale,
    headBobY: params.headBobY * headScale,
    // Talking flap. Scaled down (×0.5) for sprite mode because the warp is
    // tearing closed-lip pixels apart — at the original Plan-2 amplitude it
    // looks rubbery on stylised art whose face fills the frame. This still
    // gives a visible "lips moving" cue without over-stretching.
    mouthOpen: params.mouthOpen * 0.5,
  };
}

// 0..1 — how "closed" the eyes are for the blink overlay. Smooth ramp from
// 0 at eyeOpen=0.5 to 1 at eyeOpen=0.
function blinkAmount(params: ExpressionParams): number {
  const open = params.eyeOpen;
  if (open >= 0.5) return 0;
  if (open <= 0) return 1;
  const t = (0.5 - open) / 0.5;
  return t * t * (3 - 2 * t); // smoothstep
}

function computeFaceSize(p: IdentityProfile): number {
  let topY = Infinity;
  let botY = -Infinity;
  for (const i of p.features.faceOvalIdx) {
    const lm = p.landmarks[i];
    topY = Math.min(topY, lm.y);
    botY = Math.max(botY, lm.y);
  }
  return Math.max(1, botY - topY);
}

function computeFaceWidth(p: IdentityProfile): number {
  let leftX = Infinity;
  let rightX = -Infinity;
  for (const i of p.features.faceOvalIdx) {
    const lm = p.landmarks[i];
    leftX = Math.min(leftX, lm.x);
    rightX = Math.max(rightX, lm.x);
  }
  return Math.max(1, rightX - leftX);
}

function midpoint(
  a: { x: number; y: number },
  b: { x: number; y: number },
): { x: number; y: number } {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
