// 圣诞树 3D 场景 —— 共用工具箱
// 只依赖 three 核心，不引用任何 addon。所有模块（tree/ground/snow）都从这里拿颜色、随机数、贴图。
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// 调色板：整场只有「黑 + 金 + 暖白 + 一点深红」。新增颜色请沿用这里的语义名。
// ---------------------------------------------------------------------------
export const PAL = {
  amber: 0x8a5a14,      // 内层暗金（阴影里的针叶）
  gold: 0xd9a441,       // 主体金
  champagne: 0xffe3a6,  // 受光金（外缘亮点）
  warmWhite: 0xfff6e2,  // 灯芯白
  ember: 0xffb347,      // 灯光暖橙
  deepRed: 0x7a0d18,    // 少量红球挂饰
  coreDark: 0x0b0803,   // 树体暗核 / 环境底色
  snow: 0xf6f2ea       // 雪
};

// 场景常量：所有模块必须共用，改这里一处即可
export const WORLD = {
  treeHeight: 6.0,        // 树体总高（不含星顶）
  treeBaseRadius: 1.95,   // 最下层针叶半径
  trunkBaseY: 0.0,        // 地面
  starY: 6.42,            // 星顶中心高度
  groundRadius: 15.0,
  snowField: 16.0
};

// ---------------------------------------------------------------------------
// 确定性随机（mulberry32）：同一 seed 出同构图，方便截图对比
// ---------------------------------------------------------------------------
export function makeRNG(seed = 20251225) {
  let a = seed >>> 0 || 1;
  return function rng() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const rand = (rng, a, b) => a + rng() * (b - a);
export const randInt = (rng, a, b) => Math.floor(rand(rng, a, b + 1));
export const pick = (rng, arr) => arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];

// ---------------------------------------------------------------------------
// 程序化贴图：点精灵 / 柔软光斑 / 星芒
// ---------------------------------------------------------------------------
function canvas2d(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return { c, g: c.getContext('2d') };
}

function toTexture(c, { srgb = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

// 硬一点的小点：用来做针叶 / 雪粒，中心亮、边缘快速淡出
export function makeDotTexture(size = 64) {
  const { c, g } = canvas2d(size);
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0.0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.22, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.45)');
  grad.addColorStop(0.72, 'rgba(255,255,255,0.10)');
  grad.addColorStop(1.0, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return toTexture(c);
}

// 柔光斑：灯芯 / 光晕，加了 addtive 之后就是假 bloom
export function makeGlowTexture(size = 128, { power = 2.6 } = {}) {
  const { c, g } = canvas2d(size);
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  for (let i = 0; i <= 10; i++) {
    const p = i / 10;
    const v = Math.pow(1 - p, power);
    grad.addColorStop(p, `rgba(255,255,255,${v.toFixed(3)})`);
  }
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return toTexture(c);
}

// 十字星芒：贴在星顶 / 大颗灯上。
// 长芒必须用「压扁的径向渐变」画；用线性渐变的实心长条会在芒的尽头留一条硬边，
// 星顶下面就会出现一根笔直的白杠（第一版踩过）。
export function makeFlareTexture(size = 256) {
  const { c, g } = canvas2d(size);
  const r = size / 2;

  const arm = (angle, thickness, reach, strength) => {
    g.save();
    g.translate(r, r);
    g.rotate(angle);
    g.scale(1, thickness);
    const grad = g.createRadialGradient(0, 0, 0, 0, 0, reach);
    grad.addColorStop(0.0, 'rgba(255,252,244,' + strength + ')');
    grad.addColorStop(0.18, 'rgba(255,238,200,' + strength * 0.55 + ')');
    grad.addColorStop(0.55, 'rgba(255,206,130,' + strength * 0.16 + ')');
    grad.addColorStop(1.0, 'rgba(255,190,110,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(0, 0, reach, 0, Math.PI * 2);
    g.fill();
    g.restore();
  };

  // 主十字 + 一对斜向短芒（像真镜头，不是卡通十字）
  arm(0, 0.032, r * 0.98, 0.92);
  arm(Math.PI / 2, 0.032, r * 0.98, 0.92);
  arm(Math.PI / 4, 0.05, r * 0.46, 0.3);
  arm(-Math.PI / 4, 0.05, r * 0.46, 0.3);

  // 中心亮核
  const core = g.createRadialGradient(r, r, 0, r, r, r * 0.4);
  core.addColorStop(0, 'rgba(255,255,255,1)');
  core.addColorStop(0.3, 'rgba(255,248,228,0.6)');
  core.addColorStop(1, 'rgba(255,222,160,0)');
  g.fillStyle = core;
  g.fillRect(0, 0, size, size);
  return toTexture(c);
}

// 一整套贴图，main.js 建好传给各模块
export function makeSprites() {
  return {
    dot: makeDotTexture(64),
    glow: makeGlowTexture(128),
    flare: makeFlareTexture(256)
  };
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
// 把 THREE.Color 转成 Linear 空间三元组（给自定义 shader 的顶点色用）
export function linearRGB(hex) {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

// 按权重挑颜色
export function weightedColor(rng, entries) {
  // entries: [[hex, weight], ...]
  let total = 0;
  for (const e of entries) total += e[1];
  let x = rng() * total;
  for (const e of entries) {
    x -= e[1];
    if (x <= 0) return e[0];
  }
  return entries[entries.length - 1][0];
}

// 沿 ConeGeometry 算某高度处的半径（树形）
export function coneRadiusAt(y, { baseRadius = WORLD.treeBaseRadius, height = 4.95, y0 = 0.75 } = {}) {
  const t = THREE.MathUtils.clamp((y - y0) / height, 0, 1);
  return baseRadius * Math.pow(1 - t, 1.18);
}

// 递归释放
export function disposeObject(root) {
  root.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        for (const k in m) {
          const v = m[k];
          if (v && v.isTexture) v.dispose();
        }
        m.dispose();
      }
    }
  });
}

// 标准「闪烁点云」着色器片段：各模块可拼装（针叶、粒子海、雪都用同一套语义）
export const TWINKLE_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  attribute vec3 aColor;
  uniform float uTime;
  uniform float uScale;      // 像素尺寸系数 = 视口高 / (2 * tan(fov/2))
  uniform float uTwinkle;    // 0 = 不闪，1 = 全闪
  uniform vec3  uPulsePos;   // 受激点（世界坐标）：只有灯带会用到
  uniform float uPulseAmt;   // 0 = 关闭，1 = 全亮
  uniform float uPulseRadius;
  varying vec3 vColor;
  varying float vGlow;

  void main() {
    vec3 pos = position;
    POSITION_MOTION
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    float tw = mix(1.0, 0.62 + 0.38 * sin(uTime * 2.1 + aPhase * 6.2831), uTwinkle);
    // 灯带感应：离受激点越近，点越大越亮
    float pulse = 0.0;
    if (uPulseAmt > 0.001) {
      float pd = distance(pos, uPulsePos);
      pulse = uPulseAmt * smoothstep(uPulseRadius, uPulseRadius * 0.06, pd);
    }
    float depth = max(-mv.z, 0.05);
    gl_PointSize = clamp(aSize * uScale * (tw + pulse * 1.35) / depth, 0.7, 30.0);
    gl_Position = projectionMatrix * mv;
    vColor = aColor;
    vGlow = tw + pulse * 1.05;
  }
`;

export const TWINKLE_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uOpacity;
  varying vec3 vColor;
  varying float vGlow;

  void main() {
    vec4 tex = texture2D(uMap, gl_PointCoord);
    if (tex.a < 0.02) discard;
    vec3 col = vColor * vGlow;
    gl_FragColor = vec4(col, uOpacity) * tex;
  }
`;

// 按上面的片段拼一个着色器材质；motion 是一段 glsl，可改 pos（可留空）
export function twinklePointsMaterial({
  map,
  twinkle = 1.0,
  opacity = 1.0,
  motion = '',
  depthTest = true,
  blending = THREE.AdditiveBlending
} = {}) {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uScale: { value: 600 },
      uTwinkle: { value: twinkle },
      uOpacity: { value: opacity },
      uMap: { value: map },
      // 灯带感应默认关闭，外层按需写 uPulsePos / uPulseAmt
      uPulsePos: { value: new THREE.Vector3(0, 0, 0) },
      uPulseAmt: { value: 0 },
      uPulseRadius: { value: 1.7 }
    },
    vertexShader: TWINKLE_VERT.replace('POSITION_MOTION', motion || ''),
    fragmentShader: TWINKLE_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest,
    blending
  });
  material.userData.isTwinklePoints = true;
  return material;
}

// 给材质的 uTime 走时（main.js 统一调）
export function tickMaterial(material, t) {
  if (material && material.uniforms && material.uniforms.uTime) {
    material.uniforms.uTime.value = t;
  }
}

// 更新 uScale：相机 fov 或视口变化时调用
export function fitPointsScale(material, renderer, camera) {
  if (!material || !material.uniforms || !material.uniforms.uScale) return;
  const h = renderer.getSize(new THREE.Vector2()).y;
  const fov = (camera.fov * Math.PI) / 180;
  material.uniforms.uScale.value = h / (2 * Math.tan(fov / 2));
}
