// Offline 3D Holographic Humanoid "Sentinel" Avatar inspired by OpenUltron (sentinel/index.html).
// Zero external CDN / Three.js dependencies — 100% CSP-compliant procedural contour-ring bust,
// neural face/throat synapses, thermal speech core, and critically-damped spring head rig!

import { parseHex } from "./accent.js";

function buildBustGeometry() {
  const rings = [];
  // Procedural featureless head, jaw, neck, trapezius shoulders, and upper chest
  const rows = 44;
  for (let i = 0; i < rows; i++) {
    const u = i / (rows - 1); // 0 = crown of head, 1 = chest base
    let y = 0.88 - u * 1.72;
    let rx, rz;
    let zShift = 0;
    let part = "head";

    if (u < 0.44) {
      // Cranium & face profile
      const t = u / 0.44; // 0 crown -> 1 chin
      const bulb = Math.sin(t * Math.PI);
      rx = 0.31 * Math.pow(bulb, 0.62) * (1 - 0.14 * Math.max(0, t - 0.58));
      rz = 0.35 * Math.pow(bulb, 0.65) * (1 + 0.08 * Math.sin(t * Math.PI * 1.3));
      zShift = 0.04 * Math.sin(t * Math.PI);
      part = "head";
    } else if (u < 0.58) {
      // Neck
      const t = (u - 0.44) / 0.14;
      rx = 0.145 + 0.04 * t * t;
      rz = 0.145 + 0.03 * t;
      zShift = -0.02;
      part = "neck";
    } else {
      // Trapezius shoulders & chest
      const t = (u - 0.58) / 0.42;
      const spread = Math.sin(Math.min(1, t * 1.35) * (Math.PI / 2));
      rx = 0.185 + 0.56 * spread;
      rz = 0.175 + 0.16 * spread * (1 - 0.25 * t);
      zShift = -0.03 + 0.05 * Math.sin(t * Math.PI);
      part = "torso";
    }

    const pts = [];
    const segs = part === "torso" ? 48 : 36;
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const x = Math.cos(a) * rx;
      const z = Math.sin(a) * rz + zShift;
      pts.push({ x, y, z, a, front: Math.sin(a) });
    }
    rings.push({ u, y, part, pts });
  }

  // Neural synapse nodes across face, temples & sternum plexus
  const nodes = [];
  for (let i = 0; i < 36; i++) {
    const r = rings[4 + Math.floor((i * 1.1) % 34)];
    const p = r.pts[(i * 7) % r.pts.length];
    if (p.front > -0.1) nodes.push({ ...p, u: r.u, part: r.part, phase: i * 0.73 });
  }
  const edges = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const d = Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y, nodes[i].z - nodes[j].z);
      if (d < 0.34) edges.push([i, j, (i + j) * 0.37]);
    }
  }
  return { rings, nodes, edges };
}

export class SentinelRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.geo = buildBustGeometry();
    this.yaw = 0;
    this.pitch = 0;
    this.roll = 0;
    this.vyaw = 0;
    this.vpitch = 0;
    this.vroll = 0;
  }

  render({ t, dt, state, level, accent }) {
    const { canvas, ctx } = this;
    const W = canvas.width;
    const H = canvas.height;
    if (W < 8 || H < 8) return;

    const rgb = parseHex(accent) ?? [169, 188, 255];
    const [ar, ag, ab] = rgb;
    const dtc = Math.min(0.08, Math.max(0.001, dt));

    // Critically-damped spring targets per state (OpenUltron Sentinel rig)
    let ty = Math.sin(t * 0.55) * 0.14;
    let tp = Math.sin(t * 0.4) * 0.05;
    let tr = 0;
    if (state === "listening") {
      ty = Math.sin(t * 0.9) * 0.08;
      tp = -0.06 + Math.sin(t * 1.4) * 0.04;
      tr = 0.08;
    } else if (state === "thinking" || state === "acting") {
      ty = 0.24 * Math.sin(t * 0.85);
      tp = -0.1 + 0.05 * Math.cos(t * 1.1);
      tr = -0.04;
    } else if (state === "speaking") {
      ty = Math.sin(t * 1.6) * (0.08 + level * 0.12);
      tp = -0.03 + level * 0.08;
      tr = Math.sin(t * 1.1) * 0.04;
    }

    const stepSpring = (val, vel, target, w) => {
      const f = (target - val) * w * w - vel * 2 * w;
      const nv = vel + f * dtc;
      return [val + nv * dtc, nv];
    };
    [this.yaw, this.vyaw] = stepSpring(this.yaw, this.vyaw, ty, 3.2);
    [this.pitch, this.vpitch] = stepSpring(this.pitch, this.vpitch, tp, 3.6);
    [this.roll, this.vroll] = stepSpring(this.roll, this.vroll, tr, 2.8);

    const cx = W * 0.5;
    const cy = H * 0.54;
    const scale = Math.min(W, H) * 0.46;
    const breathe = Math.sin(t * 1.8) * 0.015;
    const heat = state === "speaking" ? 0.45 + level * 0.9 : state === "acting" ? 0.65 : state === "thinking" ? 0.45 : 0.12;

    const project = (x, y, z, part) => {
      let px = x;
      let py = y;
      let pz = z;
      if (part === "torso") {
        px *= 1 + breathe;
        pz *= 1 + breathe * 1.4;
      } else {
        // Pivot head rotation at neck base (y = 0.05)
        const ny = py - 0.05;
        const cR = Math.cos(this.roll), sR = Math.sin(this.roll);
        const rx = px * cR - ny * sR;
        const ry = px * sR + ny * cR;
        const cP = Math.cos(this.pitch), sP = Math.sin(this.pitch);
        const ry2 = ry * cP - pz * sP;
        const rz2 = ry * sP + pz * cP;
        const cY = Math.cos(this.yaw), sY = Math.sin(this.yaw);
        px = rx * cY + rz2 * sY;
        py = ry2 + 0.05;
        pz = -rx * sY + rz2 * cY;
      }
      const persp = 2.6 / (2.6 - pz);
      return { x: cx + px * scale * persp, y: cy - py * scale * persp, z: pz, persp };
    };

    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    // Ambient face thermal speech core (glows crimson/amber/white-hot as Sentinel speaks)
    const face = project(0, 0.42, 0.22, "head");
    const coreRad = scale * (0.24 + level * 0.14 + (state === "acting" ? 0.06 : 0));
    const grad = ctx.createRadialGradient(face.x, face.y, 0, face.x, face.y, coreRad);
    grad.addColorStop(0, `rgba(255,244,230,${Math.min(0.85, heat * 0.72)})`);
    grad.addColorStop(0.35, `rgba(${ar},${ag},${ab},${Math.min(0.75, heat * 0.55)})`);
    grad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(face.x, face.y, coreRad, 0, Math.PI * 2);
    ctx.fill();

    // Topographic contour micro-bead rings
    for (let rIdx = 0; rIdx < this.geo.rings.length; rIdx++) {
      const ring = this.geo.rings[rIdx];
      const wave =
        state === "speaking" && ring.part === "head"
          ? Math.sin(ring.u * 26 - t * 14) * level * 0.032
          : Math.sin(ring.u * 14 - t * 2.2) * 0.005;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= ring.pts.length; i++) {
        const pt = ring.pts[i % ring.pts.length];
        const p = project(pt.x * (1 + wave), pt.y, pt.z * (1 + wave), ring.part);
        if (!started) {
          ctx.moveTo(p.x, p.y);
          started = true;
        } else {
          ctx.lineTo(p.x, p.y);
        }
      }
      const alpha = ring.part === "head" ? 0.28 + heat * 0.25 : 0.18 + (rIdx % 3 === 0 ? 0.1 : 0);
      ctx.strokeStyle = `rgba(${ar},${ag},${ab},${alpha.toFixed(3)})`;
      ctx.lineWidth = Math.max(0.8, (W / 520) * (ring.part === "head" ? 1.35 : 1.0));
      ctx.stroke();

      // Highlighted contour beads on front hemisphere
      for (let i = 0; i < ring.pts.length; i += 2) {
        const pt = ring.pts[i];
        if (pt.front < 0) continue;
        const p = project(pt.x * (1 + wave), pt.y, pt.z * (1 + wave), ring.part);
        const rim = Math.pow(1 - Math.abs(pt.front), 1.5);
        const bAlpha = (0.22 + 0.55 * rim + 0.3 * heat) * (0.4 + 0.6 * ((p.z + 0.5) / 1.0));
        ctx.fillStyle = `rgba(${Math.min(255, ar + 70)},${Math.min(255, ag + 70)},${Math.min(255, ab + 70)},${Math.min(0.95, Math.max(0.05, bAlpha)).toFixed(3)})`;
        ctx.fillRect(p.x - 1, p.y - 1, 2.2, 2.2);
      }
    }

    // Neural synapses across face & sternum
    const projNodes = this.geo.nodes.map((n) => ({ ...n, p: project(n.x, n.y, n.z, n.part) }));
    const pulseSpeed = state === "acting" ? 2.4 : state === "thinking" ? 1.8 : state === "speaking" ? 2.1 : 0.6;
    for (const [a, b, off] of this.geo.edges) {
      const na = projNodes[a].p;
      const nb = projNodes[b].p;
      ctx.strokeStyle = `rgba(255,195,95,${(0.14 + heat * 0.25).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.7, W / 650);
      ctx.beginPath();
      ctx.moveTo(na.x, na.y);
      ctx.lineTo(nb.x, nb.y);
      ctx.stroke();

      // Travelling hot synapse spark
      const u = (t * pulseSpeed + off) % 1;
      const sx = na.x + (nb.x - na.x) * u;
      const sy = na.y + (nb.y - na.y) * u;
      ctx.fillStyle = `rgba(255,235,190,${(0.45 + 0.5 * heat).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, Math.max(1.4, W / 260), 0, Math.PI * 2);
      ctx.fill();
    }

    // Horizon scanning ring around bust base during acting/thinking
    if (state === "acting" || state === "thinking") {
      ctx.strokeStyle = `rgba(${ar},${ag},${ab},0.48)`;
      ctx.lineWidth = Math.max(1.2, W / 360);
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.ellipse(cx, cy + scale * 0.68, scale * 0.66, scale * 0.14, 0, t * 2, t * 2 + Math.PI * 1.4);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();
  }
}
