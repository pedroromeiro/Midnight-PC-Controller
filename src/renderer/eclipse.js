// The core: a lunar eclipse whose corona follows the voice, inside a 24 hour
// dial with midnight at the top.

const VERTEX = `
attribute vec2 position;
void main() { gl_Position = vec4(position, 0.0, 1.0); }`;

const FRAGMENT = `
precision highp float;
uniform vec2 size;
uniform float time, level, energy, bead;
uniform vec3 color;

float hash(vec3 p) {
  p = fract(p * vec3(127.1, 311.7, 74.7));
  p += dot(p, p.yzx + 19.19);
  return fract((p.x + p.y) * p.z);
}
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
    f.z);
}
float fbm(vec3 p) {
  return noise(p) * 0.55 + noise(p * 2.1 + 7.0) * 0.28 + noise(p * 4.3 + 3.0) * 0.17;
}

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * size) / min(size.x, size.y);
  float d = length(p);
  vec2 dir = p / max(d, 1e-4);
  float radius = 0.200 + 0.006 * level;
  float edge = d - radius;
  float outside = max(edge, 0.0);

  float streams = fbm(vec3(dir * 1.9, time * 0.10));
  float threads = fbm(vec3(dir * 9.0, outside * 7.0 - time * (0.18 + energy * 0.9)));
  float reach = 0.022 + 0.085 * streams * streams + level * (0.05 + 0.10 * streams) + energy * 0.018;
  float corona = exp(-outside / reach) * (0.28 + 1.25 * threads * streams);
  corona += exp(-outside / (reach * 2.6)) * 0.13;

  float rim = exp(-abs(edge) * 210.0) * 1.15 + exp(-outside * 60.0) * 0.45;

  float angle = time * (0.35 + energy * 1.6);
  float facing = dot(dir, vec2(cos(angle), sin(angle)));
  float diamond = bead * pow(max(facing, 0.0), 90.0) * exp(-abs(edge) * 34.0) * 2.4;

  float disc = smoothstep(0.0025, -0.0025, edge);
  float fade = smoothstep(0.5, 0.34, d);
  vec3 light = color * corona + mix(color, vec3(1.0), 0.65) * (rim + diamond);
  light *= fade;

  float inner = disc * exp(edge * 30.0) * 0.16;
  vec3 result = light * (1.0 - disc) + color * inner;
  float alpha = clamp(max(max(result.r, result.g), result.b), 0.0, 1.0);
  gl_FragColor = vec4(result, max(alpha, disc * 0.97));
}`;

const LOOKS = {
  offline: { color: [0.42, 0.47, 0.62], energy: 0, bead: 0 },
  idle: { color: [0.66, 0.74, 1.0], energy: 0.05, bead: 0 },
  listening: { color: [0.45, 0.86, 1.0], energy: 0.25, bead: 0 },
  thinking: { color: [0.62, 0.52, 1.0], energy: 0.55, bead: 1 },
  acting: { color: [1.0, 0.7, 0.34], energy: 0.75, bead: 1 },
  speaking: { color: [0.86, 0.9, 1.0], energy: 0.3, bead: 0 },
};

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
  return shader;
}

export function startEclipse({ canvas, dial, readLevel }) {
  const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false });
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.bindAttribLocation(program, 0, "position");
  gl.vertexAttribPointer(gl.getAttribLocation(program, "position"), 2, gl.FLOAT, false, 0, 0);
  const uniform = Object.fromEntries(
    ["size", "time", "level", "energy", "bead", "color"].map((name) => [name, gl.getUniformLocation(program, name)]),
  );

  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const context = dial.getContext("2d");
  const current = { color: [...LOOKS.offline.color], energy: 0, bead: 0, level: 0 };
  let look = LOOKS.offline;
  let clock = 0;
  let last = performance.now();
  let skip = false;

  function resize(surface) {
    const ratio = devicePixelRatio;
    const width = Math.round(surface.clientWidth * ratio);
    const height = Math.round(surface.clientHeight * ratio);
    if (surface.width !== width || surface.height !== height) {
      surface.width = width;
      surface.height = height;
    }
  }

  function drawDial() {
    resize(dial);
    const side = Math.min(dial.width, dial.height);
    const unit = side / 520;
    const [r, g, b] = current.color.map((value) => Math.round(value * 255));
    const ink = (alpha) => `rgba(${r},${g},${b},${alpha})`;
    const now = new Date();
    const day = (now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60) / 1440;
    const top = -Math.PI / 2;
    const radius = side * 0.452;

    context.setTransform(1, 0, 0, 1, dial.width / 2, dial.height / 2);
    context.clearRect(-dial.width, -dial.height, dial.width * 2, dial.height * 2);
    context.lineWidth = Math.max(1, unit * 1.2);

    for (let tick = 0; tick < 96; tick++) {
      const angle = top + (tick / 96) * Math.PI * 2;
      const hour = tick % 4 === 0;
      const quarter = tick % 24 === 0;
      const length = (quarter ? 15 : hour ? 8 : 4) * unit;
      context.strokeStyle = ink(tick / 96 <= day ? (hour ? 0.8 : 0.45) : hour ? 0.28 : 0.15);
      context.beginPath();
      context.moveTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
      context.lineTo(Math.cos(angle) * (radius - length), Math.sin(angle) * (radius - length));
      context.stroke();
    }

    const marker = top + day * Math.PI * 2;
    const outer = radius + 9 * unit;
    context.fillStyle = ink(1);
    context.beginPath();
    context.moveTo(Math.cos(marker) * (radius + 2 * unit), Math.sin(marker) * (radius + 2 * unit));
    context.lineTo(Math.cos(marker - 0.018) * outer, Math.sin(marker - 0.018) * outer);
    context.lineTo(Math.cos(marker + 0.018) * outer, Math.sin(marker + 0.018) * outer);
    context.fill();
  }

  function frame(now) {
    requestAnimationFrame(frame);
    // Half the frame rate is enough while nothing is happening.
    skip = !skip;
    if (skip && look.energy < 0.2) return;
    const elapsed = Math.min(0.1, (now - last) / 1000);
    last = now;
    clock += elapsed * (calm.matches ? 0.15 : 1);

    const ease = 1 - Math.exp(-elapsed * 5);
    current.color = current.color.map((value, i) => value + (look.color[i] - value) * ease);
    current.energy += (look.energy - current.energy) * ease;
    current.bead += (look.bead - current.bead) * ease;
    const level = readLevel();
    current.level += (level - current.level) * (1 - Math.exp(-elapsed * (level > current.level ? 22 : 7)));

    resize(canvas);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uniform.size, canvas.width, canvas.height);
    gl.uniform1f(uniform.time, clock);
    gl.uniform1f(uniform.level, current.level);
    gl.uniform1f(uniform.energy, current.energy);
    gl.uniform1f(uniform.bead, current.bead);
    gl.uniform3fv(uniform.color, current.color);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    drawDial();
  }
  requestAnimationFrame(frame);

  return { setState: (state) => (look = LOOKS[state] ?? LOOKS.idle) };
}
