// 圣诞树 3D 场景 —— 地面：一片会呼吸的金色粒子海
// 只依赖 three 与 ./core.js；不碰 renderer / scene / camera / DOM，也不自己跑 rAF。
//
// 合同：
//   createGround({ rng, sprites, quality }) -> { object3D, update(t, dt), dispose() }
//   - rng 是确定性的（core.makeRNG），本文件里不允许出现 Math.random
//   - object3D 原点在树根正下方，铺在 y≈0 的水平面，最高处不超过 y=0.15
//   - update() 只推进材质 uTime，不新建任何对象
//
// 结构（自下而上）：
//   1) 深色底衬圆盘（y=-0.02，只负责让地平线自然消失）
//   2) 主体金色粒子海（high 6 万 / low 2 万，顶点着色器做行波 + 水波脉冲）
//   3) 大粒径柔光斑（40~80 颗，各自相位缓慢呼吸，模拟金粉反光）
//   4) 少量上升的金屑（≤120 颗，shader 里 mod 循环，飘起来再化掉）
import * as THREE from 'three';
import { PAL, WORLD, twinklePointsMaterial, tickMaterial } from './core.js';

const TAU = Math.PI * 2;
const GROUND_R = WORLD.groundRadius; // 15：地面半径，和 WORLD 保持一致

// ---------------------------------------------------------------------------
// 主体粒子海：顶点着色器里的位移
//   r 从 position.xz 现算，两条不同频率的正弦叠加、越往外衰减越快：
//   近树根处起伏明显，远场几乎静止 —— 看上去像被树照亮的金粉在轻轻呼吸。
//   再叠一圈「从树根往外扩散的水波」：5.2s 一轮，波前推到 r≈17 就散尽，
//   幅度很小（≤2.6cm），只在水面上留一道几乎看不见的涟漪，不做音波可视化。
// ---------------------------------------------------------------------------
const SEA_MOTION = /* glsl */ `
  float r = length(position.xz);
  float w = sin(r * 1.9 - uTime * 0.85) * 0.035 * exp(-r * 0.15)
          + sin(r * 4.4 + uTime * 1.6) * 0.012 * exp(-r * 0.35);
  float cyc = fract(uTime / 5.2);
  float d = r - cyc * 17.0;
  float ring = sin(d * 1.6) * exp(-d * d * 0.22) * (1.0 - cyc);
  pos.y += w + ring * 0.026;
`;

// ---------------------------------------------------------------------------
// 柔光斑：比 core 的闪烁点云允许更大的粒径（上限 260px），
// 亮度用「各自相位 + 各自速度」的慢呼吸，周期 10~18s，避免一片灯泡同时闪。
// ---------------------------------------------------------------------------
const HALO_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  attribute float aAlpha;
  attribute vec3 aColor;
  uniform float uTime;
  uniform float uScale;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float depth = max(-mv.z, 0.1);
    float breath = 0.5 + 0.5 * sin(uTime * (0.34 + aPhase * 0.26) + aPhase * 21.0);
    gl_PointSize = clamp(aSize * uScale / depth, 1.0, 460.0);
    gl_Position = projectionMatrix * mv;
    vColor = aColor;
    vAlpha = aAlpha * (0.35 + 0.65 * breath);
  }
`;

// 加法混合下最终贡献 = rgb * alpha，所以 alpha 直接用「贴图柔边 × 亮度」，
// 不再乘第二遍，才是干净的柔光而不是发灰的方块。
const HALO_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec4 tex = texture2D(uMap, gl_PointCoord);
    if (tex.a < 0.004) discard;
    gl_FragColor = vec4(vColor, tex.a * vAlpha);
  }
`;

// ---------------------------------------------------------------------------
// 上升金屑：每颗有自己的起点相位，life 在 0~1 循环，
// 高度 0 → 2.6 缓缓升起，横向轻轻漂，sin 包络淡入淡出。
// ---------------------------------------------------------------------------
const MOTE_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  attribute vec3 aColor;
  uniform float uTime;
  uniform float uScale;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float life = fract(uTime * 0.085 + aPhase);
    vec3 p = position;
    p.y += 0.06 + life * 2.6;
    p.x += sin(uTime * 0.55 + aPhase * 6.2831) * 0.18;
    p.z += cos(uTime * 0.43 + aPhase * 4.7) * 0.18;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float depth = max(-mv.z, 0.1);
    gl_PointSize = clamp(aSize * uScale / depth, 0.7, 9.0);
    gl_Position = projectionMatrix * mv;
    vColor = aColor;
    vAlpha = sin(life * 3.14159) * 0.85;
  }
`;

const MOTE_FRAG = HALO_FRAG;

// 面积均匀抽点（r = R*sqrt(u)），再按 1/(1+r) 接受 —— 落点就是「内密外稀」的圆盘。
// 用 rng 而不是 Math.random：同一 seed 每次构图完全一样，方便截图对比。
function sampleDisk(rng, radius, minR = 0) {
  let r = 0;
  for (let guard = 0; guard < 128; guard++) {
    r = Math.sqrt(rng()) * radius;
    if (r > minR && rng() < 1 / (1 + r)) break;
  }
  const a = rng() * TAU;
  return [Math.cos(a) * r, Math.sin(a) * r, r];
}

// 颜色阶梯（线性空间）：树根暖白金 → 金 → 暗琥珀 → 最外圈几乎熄灭。
// 主粒子海和中景补粉共用同一套，保证两层颜色接得上、不会出现色带断层。
function makeSeaRamp() {
  const c0 = new THREE.Color(PAL.champagne).lerp(new THREE.Color(PAL.gold), 0.35);
  const c1 = new THREE.Color(PAL.gold);
  const c2 = new THREE.Color(PAL.amber);
  const c3 = new THREE.Color(0x2a1a08);
  const colorAt = (u, out) => {
    if (u < 0.09) out.copy(c0).lerp(c1, u / 0.09);
    else if (u < 0.55) out.copy(c1).lerp(c2, (u - 0.09) / 0.46);
    else out.copy(c2).lerp(c3, Math.min(1, (u - 0.55) / 0.45));
  };
  return { c0, colorAt };
}

function buildSea({ rng, count, sprites }) {
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const size = new Float32Array(count);
  const phase = new Float32Array(count);

  const { c0, colorAt } = makeSeaRamp();
  const tmp = new THREE.Color();

  for (let i = 0; i < count; i++) {
    // 采样半径比地面略大一圈（15.9）：最外圈亮度已经压到 0，粒子海在黑里自然散掉，不留几何边
    const [x, z, r] = sampleDisk(rng, GROUND_R * 1.06);
    const j = i * 3;
    pos[j] = x;
    pos[j + 1] = (rng() * 2 - 1) * 0.02; // 贴地 ±2cm 抖动，不让它是一张纸
    pos[j + 2] = z;

    colorAt(r / GROUND_R, tmp);
    // 往香槟白里掺一点点：纯 PAL 的金偏红，掺完才像"金粉"而不是"火星"
    tmp.lerp(c0, 0.10 * (1 - r / GROUND_R));
    // 每颗金粉亮度不同（幂分布：多数偏暗、少数很亮）—— 这是"粉"感而不是"像素地毯"的关键
    // 中远景亮度下限抬到 0.55：中景要是一片金粉，而不是靠零星亮点撑着
    // 最外圈（r 14.6→15.9）才压亮度，让边界化进黑里
    const u01 = r / GROUND_R;
    const edge = u01 < 0.9733 ? 1 : Math.pow(Math.max(0, 1 - (u01 - 0.9733) / 0.0867), 1.4);
    const lum = (0.55 + 1.0 * Math.pow(rng(), 1.15)) * edge;
    col[j] = tmp.r * lum;
    col[j + 1] = tmp.g * lum;
    col[j + 2] = tmp.b * lum;

    // 粒径：88% 是细金粉，12% 略大 —— 近处才数得清一颗颗
    size[i] = rng() < 0.88 ? 0.019 + rng() * 0.016 : 0.036 + rng() * 0.03;
    phase[i] = rng();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));

  const mat = twinklePointsMaterial({
    map: sprites.dot,
    twinkle: 0.25,
    opacity: 1.0,
    motion: SEA_MOTION
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'ground-sea';
  return { points, mat };
}

// 中景补粉：主海在 r 5~13 那圈因为 1/(1+r) 的密度衰减 + 透视压缩显得空，
// 这里补一层均匀分布（面积均匀）的中等粒径金粉，把「树脚一圈尘」填成「铺满的金粉地」。
// 只补粉、不加光斑：粒径、亮度都压在中间档，靠数量而不是靠亮点。
function buildMidSea({ rng, count, sprites }) {
  const R_IN = 4.0;
  const R_OUT = 12.0;

  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const size = new Float32Array(count);
  const phase = new Float32Array(count);

  const { colorAt } = makeSeaRamp();
  const tmp = new THREE.Color();

  for (let i = 0; i < count; i++) {
    // 环带内按面积均匀：r = sqrt(rIn² + u(rOut² - rIn²))
    const r = Math.sqrt(R_IN * R_IN + rng() * (R_OUT * R_OUT - R_IN * R_IN));
    const a = rng() * TAU;
    const j = i * 3;
    pos[j] = Math.cos(a) * r;
    pos[j + 1] = (rng() * 2 - 1) * 0.02;
    pos[j + 2] = Math.sin(a) * r;

    colorAt(r / GROUND_R, tmp);
    const lum = 0.5 + rng() * 0.2;
    col[j] = tmp.r * lum;
    col[j + 1] = tmp.g * lum;
    col[j + 2] = tmp.b * lum;

    size[i] = 0.018 + rng() * 0.01;
    phase[i] = rng();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));

  // 和主海同一套位移 shader，动起来才是一整片地面，不会看出两层
  const mat = twinklePointsMaterial({
    map: sprites.dot,
    twinkle: 0.2,
    opacity: 1.0,
    motion: SEA_MOTION
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'ground-mid';
  return { points, mat };
}

function buildHalo({ rng, count, sprites }) {
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const size = new Float32Array(count);
  const phase = new Float32Array(count);
  const alpha = new Float32Array(count);

  const g = new THREE.Color(PAL.gold);
  const w = new THREE.Color(PAL.champagne);
  const tmp = new THREE.Color();

  for (let i = 0; i < count; i++) {
    // 一半光斑压在树根外一圈（模拟树把地面照亮的暖池），一半散到远处、大而极淡，当暖雾
    const near = rng() < 0.5;
    let x, z;
    if (near) {
      const r = 1.6 + rng() * 3.2;
      const ang = rng() * TAU;
      x = Math.cos(ang) * r;
      z = Math.sin(ang) * r;
    } else {
      const [sx, sz] = sampleDisk(rng, GROUND_R, 1.3);
      x = sx;
      z = sz;
    }
    const j = i * 3;
    pos[j] = x;
    pos[j + 1] = 0.03 + rng() * 0.04; // 压在粒子海上沿，避免和底衬打架
    pos[j + 2] = z;

    // 近处偏香槟金（被树照亮），远处是金里掺一点香槟（只在暗里泛暖，别发灰）
    if (near) tmp.copy(w).lerp(g, rng() * 0.5);
    else tmp.copy(g).lerp(w, rng() * 0.35);
    const lum = 0.5 + rng() * 0.5;
    col[j] = tmp.r * lum;
    col[j + 1] = tmp.g * lum;
    col[j + 2] = tmp.b * lum;

    // 近处：中等尺寸互相压住，糊成一片暖池；远处：巨大的极淡圆盘，只做渐隐的暗金雾。
    // 大而淡才是"金粉反光"，小而亮就成了灯泡。
    size[i] = near ? 0.9 + rng() * 1.0 : 2.0 + rng() * 1.6;
    alpha[i] = near ? 0.08 + rng() * 0.07 : 0.018 + rng() * 0.02;
    phase[i] = rng();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uScale: { value: 960 },
      uMap: { value: sprites.glow }
    },
    vertexShader: HALO_VERT,
    fragmentShader: HALO_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
  mat.userData.isTwinklePoints = true; // 让外层统一的 fitPointsScale 能认出来

  const points = new THREE.Points(geo, mat);
  points.name = 'ground-halo';
  return { points, mat };
}

function buildMotes({ rng, count, sprites }) {
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const size = new Float32Array(count);
  const phase = new Float32Array(count);

  const g = new THREE.Color(PAL.gold);
  const w = new THREE.Color(PAL.champagne);
  const tmp = new THREE.Color();

  for (let i = 0; i < count; i++) {
    // 只落在树的周围（r 0.6~4.6）：太靠外就像天上多出来的星星，反而脏
    const r = 0.6 + Math.sqrt(rng()) * 4.0;
    const a = rng() * TAU;
    const j = i * 3;
    pos[j] = Math.cos(a) * r;
    pos[j + 1] = 0;
    pos[j + 2] = Math.sin(a) * r;

    tmp.copy(g).lerp(w, rng());
    col[j] = tmp.r;
    col[j + 1] = tmp.g;
    col[j + 2] = tmp.b;

    size[i] = 0.009 + rng() * 0.012;
    phase[i] = rng();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uScale: { value: 960 },
      uMap: { value: sprites.dot }
    },
    vertexShader: MOTE_VERT,
    fragmentShader: MOTE_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
  mat.userData.isTwinklePoints = true;

  const points = new THREE.Points(geo, mat);
  points.name = 'ground-motes';
  points.frustumCulled = false; // 位移出包围球了，别让它被误剔除
  return { points, mat };
}

// 底衬：一块纯黑圆盘，只负责挡住地面之外的虚空，自己一点光都不发。
// 用 MeshBasicMaterial 而不是 Standard —— 被主光照亮的圆盘会在高机位下显出一块褐色板和一条弧形硬边。
// depthWrite=false：粒子海的波谷会沉到 y=-0.02 以下，底衬不该把它们切成黑斑。
function buildFloor() {
  const geo = new THREE.CircleGeometry(GROUND_R + 0.55, 72);
  geo.rotateX(-Math.PI / 2);

  const mat = new THREE.MeshBasicMaterial({
    color: 0x000000,
    depthWrite: false
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'ground-floor';
  mesh.position.y = -0.02;
  return { mesh, geo, mat };
}

// 地面暖光：贴着地皮的一层极淡径向渐变（加法混合，与灯光无关）。
// 作用是让粒子海「有地面」——树根的暖色铺开成一片会呼吸的暗金，而不是一堆飘在黑里的亮点。
// 中心 ~0.13、半径 15 处衰减到 0，所以不会出现圆盘硬边。
function buildGlow() {
  const geo = new THREE.CircleGeometry(GROUND_R, 96);
  geo.rotateX(-Math.PI / 2);

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(PAL.gold).lerp(new THREE.Color(PAL.champagne), 0.35) },
      // 只当「远场底光」用，而且必须极淡：ACES 会把线性值抬起来，
      // 0.07 就已经是一块看得见形状的褐色板子，0.016 才是"几乎察觉不到的暖底"。
      // main.js 里还有一层树根的暖光池，这里只负责半径 6~15 的远场渐隐。
      uStrength: { value: 0.016 }
    },
    vertexShader: /* glsl */ `
      varying vec2 vXZ;
      void main() {
        vXZ = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uStrength;
      varying vec2 vXZ;
      void main() {
        float r = length(vXZ);
        float a = pow(clamp(1.0 - r / ${GROUND_R.toFixed(1)}, 0.0, 1.0), 3.0) * uStrength;
        gl_FragColor = vec4(uColor * a, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'ground-glow';
  mesh.position.y = 0.004;
  return { mesh, geo, mat };
}

export function createGround({ rng, sprites, quality = 'high' } = {}) {
  if (typeof rng !== 'function') throw new Error('createGround: 需要确定性的 rng');
  if (!sprites || !sprites.dot || !sprites.glow) throw new Error('createGround: 缺少 sprites.dot / sprites.glow');

  const low = quality === 'low';
  const group = new THREE.Group();
  group.name = 'ground';

  const floor = buildFloor();
  group.add(floor.mesh);

  const glow = buildGlow();
  group.add(glow.mesh);

  const sea = buildSea({ rng, count: low ? 20000 : 60000, sprites });
  group.add(sea.points);

  const mid = buildMidSea({ rng, count: low ? 4000 : 12000, sprites });
  group.add(mid.points);

  const halo = buildHalo({ rng, count: low ? 40 : 72, sprites });
  group.add(halo.points);

  const motes = buildMotes({ rng, count: low ? 60 : 96, sprites });
  group.add(motes.points);

  const mats = [sea.mat, mid.mat, halo.mat, motes.mat];
  // 外层（main.js）遍历这个数组调 fitPointsScale(material, renderer, camera) 即可
  group.userData.pointMaterials = mats;

  let disposed = false;

  function update(t, dt) {
    if (disposed) return;
    // 只喂时间，位移/呼吸全在 GPU 上；这里不做任何每帧分配
    tickMaterial(sea.mat, t);
    tickMaterial(mid.mat, t);
    tickMaterial(halo.mat, t);
    tickMaterial(motes.mat, t);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    // 贴图是 sprites 里的共享资源，由外层统一释放，这里只收自己的几何/材质
    for (const m of mats) m.dispose();
    sea.points.geometry.dispose();
    mid.points.geometry.dispose();
    halo.points.geometry.dispose();
    motes.points.geometry.dispose();
    floor.geo.dispose();
    floor.mat.dispose();
    glow.geo.dispose();
    glow.mat.dispose();
    group.clear();
  }

  return { object3D: group, update, dispose };
}
