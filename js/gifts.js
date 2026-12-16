// 圣诞树 3D 场景 —— 地面上的礼盒（可点击，点了由外层弹贺卡）
// 只依赖 three 与 ./core.js；不碰 renderer / scene / camera / DOM / 事件，也不自己跑 rAF。
//
// 合同：
//   createGifts({ rng, sprites, quality, cards }) ->
//     { object3D, pickables, update(t, dt), setHover(idOrNull), playOpen(id), dispose() }
//   - cards 就是 js/cards.js 的 CARDS，位置/朝向/尺寸/配色全从数据来，本文件不写死坐标
//   - pickables 里每个 mesh 都带 userData.giftId，外层 raycaster 命中任一部分都能判到礼盒
//   - update() 里不新建任何几何体 / 材质 / 向量
//   - dispose() 只收自己的几何与材质，sprites 里的贴图是共享的，不碰
//
// 结构（每只礼盒）：
//   盒身（含十字缎带）+ 盒盖（含缎带与蝴蝶结，挂在后沿铰链上，开盖时抬起 + 后翻）
//   地面接触阴影全场合一成一块；悬停暖光只做一块，跟着被悬停的那只走
//
// 画法上的取舍：5 只礼盒一共 11 个 draw call（静置；悬停 +1、开盖粒子 +1）。
//   要让「深红盒身 + 金色缎带」合并进同一个 mesh，就不能靠两个材质 —— 所以用一个
//   MeshStandardMaterial + 顶点属性承载每个部件的 albedo / metalness / roughness / emissive，
//   在 onBeforeCompile 里把金属度和粗糙度换成逐顶点读。数值仍严格是合同里那几组。
import * as THREE from 'three';
import { PAL } from './core.js';

const TAU = Math.PI * 2;

// 相对 card.size 的比例
const PROP = {
  bodyH: 0.72,     // 盒身高
  lidH: 0.14,      // 盒盖厚
  lidW: 1.045,     // 盖比盒身宽 4.5%，一眼能看出是「盖」而不是切出来的一段
  ribbonW: 0.13,   // 缎带宽
  bowD: 0.34       // 蝴蝶结直径
};

const HOVER_LIFT = 0.075;   // 悬停抬起
const HOVER_SCALE = 1.065;  // 悬停放大
const OPEN_LIFT = 0.30;     // 开盖抬起
const OPEN_TILT = (25 * Math.PI) / 180;
const OPEN_DUR = 0.5;       // 弹开时长
const CLOSE_DUR = 0.4;      // 合盖时长（关贺卡时回落）
const BURST_N = 24;         // 开盖迸发的金屑颗数（合同 18~26）
const BURST_LIFE = 1.15;
const BURST_G = 6.5;        // 金屑重力

const C_RIBBON = 0xffd27a;
// cards.js 里写着「gold 盒配红缎带」：金盒再缠金带就糊成一块，所以金盒换深红缎带
const C_RIBBON_RED = 0x9c1420;
const C_INTERIOR = 0x140b07; // 开盖后看到的「盒内暗口」
const C_GLOW = 0xffb464;

// 每个部件的材质参数（顶点属性里存的就是这些数）
const MAT = {
  red: { color: new THREE.Color(PAL.deepRed), metal: 0.25, rough: 0.35, emis: null },
  gold: { color: new THREE.Color(PAL.gold), metal: 0.95, rough: 0.28, emis: null },
  ribbon: {
    color: new THREE.Color(C_RIBBON),
    metal: 1.0,
    rough: 0.25,
    // 2a1600 × 0.5：黑底上给缎带一点自发光，否则背面全黑的侧面会看不出是金带
    emis: new THREE.Color(0x2a1600).multiplyScalar(0.5)
  },
  ribbonRed: {
    color: new THREE.Color(C_RIBBON_RED),
    metal: 0.9,
    rough: 0.3,
    emis: new THREE.Color(0x3a0308).multiplyScalar(0.6)
  },
  interior: { color: new THREE.Color(C_INTERIOR), metal: 0.05, rough: 0.9, emis: null }
};

// ---------------------------------------------------------------------------
// 材质：一个 StandardMaterial 打通全部礼盒，逐顶点给 albedo / metal / rough / emissive
// ---------------------------------------------------------------------------
function createGiftMaterial() {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    // 这两项会被逐顶点属性覆盖（下面的 shader 补丁），写 1 只是让默认通道成立
    metalness: 1,
    roughness: 1,
    // main.js 的 scene.environmentIntensity 是 1.18，这里再乘 1 左右就够
    envMapIntensity: 0.95
  });

  mat.onBeforeCompile = (shader) => {
    mat.userData.shaderPatched = true;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aMetal;
attribute float aRough;
attribute vec3 aEmis;
varying float vMetal;
varying float vRough;
varying vec3 vEmis;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
	vMetal = aMetal;
	vRough = aRough;
	vEmis = aEmis;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vMetal;
varying float vRough;
varying vec3 vEmis;`
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vMetal;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
	totalEmissiveRadiance += vEmis;`
      );
  };
  // 补丁内容固定，给个稳定的 key，避免 three 按 toString 反复编译
  mat.customProgramCacheKey = () => 'ds-gifts-vertex-channels-v1';
  return mat;
}

// ---------------------------------------------------------------------------
// 几何合并：把若干零件焊成一个非索引 BufferGeometry，并把材质参数写进顶点属性
//   part = { geo, pos?, rot?, scl?, mat, matAt?, soften? }
//   matAt(nx,ny,nz, px,py,pz) 可以按面换一种部件参数（盒顶那块「暗口」就靠它）
// 入参的 geo 由本函数接管，合并完就释放。
// ---------------------------------------------------------------------------
const _m4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _v3 = new THREE.Vector3();
const _sc3 = new THREE.Vector3();
const _center = new THREE.Vector3();

function buildAssembly(parts) {
  const items = [];
  let total = 0;

  for (const p of parts) {
    const indexed = !!p.geo.index;
    const g = indexed ? p.geo.toNonIndexed() : p.geo;
    if (indexed) p.geo.dispose();

    if (p.pos || p.rot || p.scl) {
      _euler.set(
        p.rot ? p.rot[0] : 0,
        p.rot ? p.rot[1] : 0,
        p.rot ? p.rot[2] : 0
      );
      _quat.setFromEuler(_euler);
      _v3.set(
        p.pos ? p.pos[0] : 0,
        p.pos ? p.pos[1] : 0,
        p.pos ? p.pos[2] : 0
      );
      _sc3.set(
        p.scl ? p.scl[0] : 1,
        p.scl ? p.scl[1] : 1,
        p.scl ? p.scl[2] : 1
      );
      g.applyMatrix4(_m4.compose(_v3, _quat, _sc3));
    }

    // 把平面法线朝「零件中心向外」偏一点：光打上去面片边缘会稍暗，
    // 读起来像倒了个小角（chamfer），不至于是一块死板的塑料方块。
    if (p.soften) {
      g.computeBoundingBox();
      g.boundingBox.getCenter(_center);
      const np = g.attributes.position;
      const nn = g.attributes.normal;
      const k = p.soften;
      for (let i = 0; i < np.count; i++) {
        const x = np.getX(i) - _center.x;
        const y = np.getY(i) - _center.y;
        const z = np.getZ(i) - _center.z;
        const len = Math.hypot(x, y, z) || 1;
        const nx = nn.getX(i) * (1 - k) + (x / len) * k;
        const ny = nn.getY(i) * (1 - k) + (y / len) * k;
        const nz = nn.getZ(i) * (1 - k) + (z / len) * k;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nn.setXYZ(i, nx / nl, ny / nl, nz / nl);
      }
    }

    const count = g.attributes.position.count;
    total += count;
    items.push({ g, count, part: p });
  }

  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const uv = new Float32Array(total * 2);
  const col = new Float32Array(total * 3);
  const emi = new Float32Array(total * 3);
  const met = new Float32Array(total);
  const rou = new Float32Array(total);

  let base = 0;
  for (const it of items) {
    const gp = it.g.attributes.position.array;
    const gn = it.g.attributes.normal.array;
    const gu = it.g.attributes.uv ? it.g.attributes.uv.array : null;
    const fallback = it.part.mat;

    for (let j = 0; j < it.count; j++) {
      const j3 = j * 3;
      const i3 = (base + j) * 3;

      pos[i3] = gp[j3];
      pos[i3 + 1] = gp[j3 + 1];
      pos[i3 + 2] = gp[j3 + 2];
      nor[i3] = gn[j3];
      nor[i3 + 1] = gn[j3 + 1];
      nor[i3 + 2] = gn[j3 + 2];

      if (gu) {
        uv[(base + j) * 2] = gu[j * 2];
        uv[(base + j) * 2 + 1] = gu[j * 2 + 1];
      }

      const spec = it.part.matAt
        ? it.part.matAt(gn[j3], gn[j3 + 1], gn[j3 + 2], gp[j3], gp[j3 + 1], gp[j3 + 2]) || fallback
        : fallback;

      col[i3] = spec.color.r;
      col[i3 + 1] = spec.color.g;
      col[i3 + 2] = spec.color.b;
      if (spec.emis) {
        emi[i3] = spec.emis.r;
        emi[i3 + 1] = spec.emis.g;
        emi[i3 + 2] = spec.emis.b;
      }
      met[base + j] = spec.metal;
      rou[base + j] = spec.rough;
    }
    base += it.count;
  }

  for (const it of items) it.g.dispose();

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aMetal', new THREE.BufferAttribute(met, 1));
  geo.setAttribute('aRough', new THREE.BufferAttribute(rou, 1));
  geo.setAttribute('aEmis', new THREE.BufferAttribute(emi, 3));
  geo.computeBoundingSphere();
  return geo;
}

// easeOutBack：弹开时先冲过头再落回，比线性像样得多
function easeOutBack(p) {
  const c1 = 1.12;
  const c3 = c1 + 1;
  const x = p - 1;
  return 1 + c3 * x * x * x + c1 * x * x;
}

// easeOutCubic：合盖用，起步快、末段慢慢贴回盒口，不会「啪」一下砸下去
function easeOutCubic(p) {
  const x = 1 - p;
  return 1 - x * x * x;
}

// ---------------------------------------------------------------------------
// 一只礼盒的几何：盒身一组、盒盖一组
// ---------------------------------------------------------------------------
function buildGiftParts(card, low) {
  const s = card.size;
  const bodyH = s * PROP.bodyH;
  const lidH = s * PROP.lidH;
  const lidW = s * PROP.lidW;
  const ribW = s * PROP.ribbonW;
  const bowD = s * PROP.bowD;
  // 缎带比盒面高出的量：既不能看不见，也不能厚成一块板
  const raise = Math.max(0.0045, s * 0.013);
  const tint = MAT[card.tint] || MAT.red;
  const ribbon = card.tint === 'gold' ? MAT.ribbonRed : MAT.ribbon;

  const body = [
    {
      geo: new THREE.BoxGeometry(s, bodyH, s),
      pos: [0, bodyH * 0.5, 0],
      mat: tint,
      soften: 0.18,
      // 盒顶其实是「被盖住的开口」：涂成内侧暗色，开盖后看到的是暗口而不是一块红板
      matAt: (nx, ny, nz, px, py) => (py > bodyH * 0.49 ? MAT.interior : tint)
    },
    // 十字缎带：一条沿 X、一条沿 Z；各自只比盒身宽 2*raise，于是只在对应的两个侧面露出薄薄一条
    {
      geo: new THREE.BoxGeometry(s + raise * 2, bodyH * 0.998, ribW),
      pos: [0, bodyH * 0.5, 0],
      mat: ribbon
    },
    {
      geo: new THREE.BoxGeometry(ribW, bodyH * 0.998, s + raise * 2),
      pos: [0, bodyH * 0.5, 0],
      mat: ribbon
    }
  ];

  const lid = [
    {
      geo: new THREE.BoxGeometry(lidW, lidH, lidW),
      pos: [0, lidH * 0.5, 0],
      mat: tint,
      soften: 0.16
    },
    // 盖上的十字缎带：竖向高出盖面一点（顶面看得见），横向也阔出一点（两侧看得见）
    {
      geo: new THREE.BoxGeometry(lidW + raise * 1.4, lidH + raise * 1.5, ribW),
      pos: [0, lidH * 0.5, 0],
      mat: ribbon
    },
    {
      geo: new THREE.BoxGeometry(ribW, lidH + raise * 1.5, lidW + raise * 1.4),
      pos: [0, lidH * 0.5, 0],
      mat: ribbon
    }
  ];

  // 蝴蝶结：两只环 + 中间一个结（都并进盒盖，不额外增加 draw call）
  // 管子不能太粗：环的内孔至少留 0.6 倍半径，否则两只环会糊成一个金疙瘩；
  // 两只环各往自己那侧歪 35°，才不会读成并排的两个圆环（早期版本就是这么翻车的）
  const loopR = bowD * 0.235;
  const tubeR = bowD * 0.078;
  const bowY = lidH + bowD * 0.26;
  // low 画质下把环和结的段数砍一半：这四件加起来占了单只礼盒 2/3 的面数
  const loopSeg = low ? 5 : 6;
  const loopTub = low ? 10 : 16;
  const knotSeg = low ? [8, 5] : [10, 7];

  lid.push({
    geo: new THREE.TorusGeometry(loopR, tubeR, loopSeg, loopTub),
    pos: [-bowD * 0.165, bowY, 0],
    rot: [0.02, -0.20, 0.42],
    scl: [1.32, 0.92, 0.5],
    mat: ribbon
  });
  lid.push({
    geo: new THREE.TorusGeometry(loopR, tubeR, loopSeg, loopTub),
    pos: [bowD * 0.165, bowY, 0],
    rot: [0.02, 0.20, -0.42],
    scl: [1.32, 0.92, 0.5],
    mat: ribbon
  });
  lid.push({
    geo: new THREE.SphereGeometry(bowD * 0.185, knotSeg[0], knotSeg[1]),
    pos: [0, bowY, 0],
    scl: [1.05, 0.9, 0.85],
    mat: ribbon
  });

  return { body, lid, bodyH, lidW, size: s };
}

// ---------------------------------------------------------------------------
export function createGifts({ rng, sprites, quality, cards } = {}) {
  if (typeof rng !== 'function') throw new Error('createGifts: 需要确定性的 rng');
  if (!sprites || !sprites.glow) throw new Error('createGifts: 缺少 sprites.glow');
  if (!Array.isArray(cards) || !cards.length) throw new Error('createGifts: cards 为空');

  const group = new THREE.Group();
  group.name = 'gifts';

  const giftMat = createGiftMaterial();
  // 方便总装那边调参 / 排查，不参与逻辑
  group.userData.giftMaterial = giftMat;

  const pickables = [];
  const items = [];
  const byId = new Map();
  const geometries = [];

  // --- 礼盒本体 -----------------------------------------------------------
  for (const card of cards) {
    const spec = buildGiftParts(card, quality === 'low');
    const baseY = card.position[1] || 0;

    const bodyGeo = buildAssembly(spec.body);
    geometries.push(bodyGeo);
    const bodyMesh = new THREE.Mesh(bodyGeo, giftMat);
    bodyMesh.name = `gift-body:${card.id}`;
    bodyMesh.userData.giftId = card.id;

    const lidGeo = buildAssembly(spec.lid);
    geometries.push(lidGeo);
    const lidMesh = new THREE.Mesh(lidGeo, giftMat);
    lidMesh.name = `gift-lid:${card.id}`;
    lidMesh.userData.giftId = card.id;
    // 盖的几何已经按「盖底中心」摆好，这里把它推到铰链后面
    lidMesh.position.set(0, 0, spec.lidW * 0.5);

    // 铰链放在盖的后沿：开盖时绕后沿翻起来，前缘抬得最高
    const hinge = new THREE.Group();
    hinge.name = `gift-hinge:${card.id}`;
    hinge.position.set(0, spec.bodyH, -spec.lidW * 0.5);
    hinge.userData.bodyH = spec.bodyH; // 合上时铰链的高度，外层/自检页用来比对
    hinge.add(lidMesh);

    const root = new THREE.Group();
    root.name = `gift:${card.id}`;
    root.position.set(card.position[0], baseY, card.position[2]);
    root.rotation.y = card.rotate || 0;
    root.add(bodyMesh);
    root.add(hinge);
    group.add(root);

    pickables.push(bodyMesh, lidMesh);

    items.push({
      card,
      root,
      hinge,
      lidMesh,
      bodyMesh,
      baseY,
      bodyH: spec.bodyH,
      size: spec.size,
      hover: 0,
      hoverT: 0,
      // 盖的开度补间：lid 是「已经兑现」的开度（0 合 / 1 开），
      // 每次开合都从当前 lid 重新起一段，所以反悔（开到一半又关）不会跳帧
      lid: 0,
      lidFrom: 0,
      lidTo: 0,
      lidT: 0,
      lidDur: CLOSE_DUR
    });
    byId.set(card.id, items[items.length - 1]);
  }

  // --- 接触阴影：全场合一起，压在地面上让礼盒不浮 ---------------------------
  const shadowParts = cards.map((card) => ({
    geo: new THREE.PlaneGeometry(card.size * 2.6, card.size * 2.6),
    rot: [-Math.PI / 2, 0, 0],
    pos: [card.position[0], 0.012, card.position[2]],
    mat: MAT.interior // 只为凑齐属性数组，阴影材质根本不读
  }));
  const shadowGeo = buildAssembly(shadowParts);
  geometries.push(shadowGeo);
  // 用共享的柔光贴图当作透明度，乘黑色 → 一片很淡的暗斑，比加法混合更像「挡住地面」
  const shadowMat = new THREE.MeshBasicMaterial({
    map: sprites.glow,
    color: 0x000000,
    transparent: true,
    opacity: 0.42,
    depthWrite: false
  });
  const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
  shadowMesh.name = 'gifts-shadow';
  shadowMesh.renderOrder = 0;
  group.add(shadowMesh);

  // --- 悬停暖光：只做一块，跟着被悬停的那只走 ------------------------------
  const glowGeo = new THREE.PlaneGeometry(1, 1);
  glowGeo.rotateX(-Math.PI / 2);
  geometries.push(glowGeo);
  const glowMat = new THREE.MeshBasicMaterial({
    map: sprites.glow,
    color: C_GLOW,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });
  const glowMesh = new THREE.Mesh(glowGeo, glowMat);
  glowMesh.name = 'gifts-hover-glow';
  glowMesh.position.y = 0.024;
  glowMesh.visible = false;
  glowMesh.renderOrder = 1;
  group.add(glowMesh);

  // --- 开盖金屑：一个 Points 服务全场，谁刚被点开就是谁的 --------------------
  const burstPos = new Float32Array(BURST_N * 3);
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(burstPos, 3));
  geometries.push(pGeo);
  const pMat = new THREE.PointsMaterial({
    map: sprites.glow,
    color: 0xffe0a0,
    size: 0.15,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
  const points = new THREE.Points(pGeo, pMat);
  points.name = 'gifts-burst';
  points.frustumCulled = false; // 位移出了初始包围球，别让它被误剔除
  points.visible = false;
  group.add(points);

  // 金屑的运动全部解析求解：起飞点位 + 初速 + 落点时刻（建好之后不再分配）
  const burst = {
    active: false,
    t: 0,
    giftId: null,          // 这批金屑是哪个盒子炸的（关它的时候顺手收掉）
    x0: new Float32Array(BURST_N * 3),
    v: new Float32Array(BURST_N * 3),
    land: new Float32Array(BURST_N * 3),
    tLand: new Float32Array(BURST_N)
  };

  let hoverId = null;
  let glowLevel = 0;
  let disposed = false;

  // 把盖的开度换算成铰链的位移与翻角（lid: 0 = 合，1 = 全开）
  function applyLid(it) {
    it.hinge.position.y = it.bodyH + OPEN_LIFT * it.lid;
    it.hinge.rotation.x = -OPEN_TILT * it.lid;
  }

  // 从当前开度起一段补间：中途反悔也不会跳帧
  function tweenLid(it, to) {
    if (it.lidTo === to && it.lid === to) return;
    it.lidFrom = it.lid;
    it.lidTo = to;
    it.lidT = 0;
    it.lidDur = to > it.lidFrom ? OPEN_DUR : CLOSE_DUR;
  }

  function startBurst(item) {
    burst.active = true;
    burst.t = 0;
    burst.giftId = item.card.id;
    const s = item.size;
    const bx = item.root.position.x;
    const bz = item.root.position.z;
    const by = item.bodyH * 0.9;

    for (let i = 0; i < BURST_N; i++) {
      const i3 = i * 3;
      const ang = rng() * TAU;
      const rad = Math.sqrt(rng()) * s * 0.17;

      const x0 = bx + Math.cos(ang) * rad;
      const y0 = by + rng() * 0.02;
      const z0 = bz + Math.sin(ang) * rad;

      // 往上喷得比横着散得远一点，才像「迸」而不是落成一圈
      const spread = 0.22 + rng() * 0.38;
      const vx = Math.cos(ang) * spread + (rng() - 0.5) * 0.3;
      const vy = 2.0 + rng() * 0.75;
      const vz = Math.sin(ang) * spread + (rng() - 0.5) * 0.3;

      burst.x0[i3] = x0;
      burst.x0[i3 + 1] = y0;
      burst.x0[i3 + 2] = z0;
      burst.v[i3] = vx;
      burst.v[i3 + 1] = vy;
      burst.v[i3 + 2] = vz;

      // 落地时刻：解 y0 + vy*t - G*t²/2 = 地面高度
      const floorY = 0.03;
      const tl = (vy + Math.sqrt(vy * vy + 2 * BURST_G * Math.max(0, y0 - floorY))) / BURST_G;
      burst.tLand[i] = tl;
      burst.land[i3] = x0 + vx * tl;
      burst.land[i3 + 1] = floorY;
      burst.land[i3 + 2] = z0 + vz * tl;
    }

    pMat.opacity = 1;
    points.visible = true;
  }

  // -------------------------------------------------------------------------
  function update(t, dt) {
    if (disposed) return;
    // 一帧掉太多（切标签页回来）时把 dt 掐住，免得补间跳过整段动画
    const d = Math.min(Math.max(dt || 0, 0), 0.05);
    const k = 1 - Math.exp(-d * 14);

    for (const it of items) {
      if (it.hover !== it.hoverT) {
        it.hover += (it.hoverT - it.hover) * k;
        if (Math.abs(it.hoverT - it.hover) < 0.002) it.hover = it.hoverT;
      }
      it.root.position.y = it.baseY + it.hover * HOVER_LIFT;
      it.root.scale.setScalar(1 + it.hover * (HOVER_SCALE - 1));

      // 盖：linear 推进补间进度，开用 easeOutBack（弹一下）、合用 easeOutCubic（贴回盒口）。
      // 起点永远取当前 lid，所以中途反悔也是连续的。
      if (it.lid !== it.lidTo) {
        it.lidT += d;
        const u = it.lidDur > 0 ? Math.min(1, it.lidT / it.lidDur) : 1;
        const e = it.lidTo > it.lidFrom ? easeOutBack(u) : easeOutCubic(u);
        it.lid = it.lidFrom + (it.lidTo - it.lidFrom) * e;
        if (it.lidT >= it.lidDur) it.lid = it.lidTo;
        applyLid(it);
      }
    }

    // 悬停暖光：位置直接吸附到当前悬停的那只，亮度再平滑过渡
    const levelTarget = hoverId ? 1 : 0;
    glowLevel += (levelTarget - glowLevel) * k;
    if (hoverId) {
      const it = byId.get(hoverId);
      if (it) {
        glowMesh.position.x = it.root.position.x;
        glowMesh.position.z = it.root.position.z;
        const ring = it.size * 3.1;
        glowMesh.scale.set(ring, 1, ring);
      }
      glowMesh.visible = true;
    }
    glowMat.opacity = glowLevel * 0.62 * (0.86 + 0.14 * Math.sin(t * 2.6));
    if (!hoverId && glowLevel < 0.01) glowMesh.visible = false;

    // 金屑：τ 直接代进解析式，不积分、不分配
    if (burst.active) {
      burst.t += d;
      const tau = burst.t;
      for (let i = 0; i < BURST_N; i++) {
        const i3 = i * 3;
        if (tau < burst.tLand[i]) {
          const fall = 0.5 * BURST_G * tau * tau;
          burstPos[i3] = burst.x0[i3] + burst.v[i3] * tau;
          burstPos[i3 + 1] = burst.x0[i3 + 1] + burst.v[i3 + 1] * tau - fall;
          burstPos[i3 + 2] = burst.x0[i3 + 2] + burst.v[i3 + 2] * tau;
        } else {
          burstPos[i3] = burst.land[i3];
          burstPos[i3 + 1] = burst.land[i3 + 1];
          burstPos[i3 + 2] = burst.land[i3 + 2];
        }
      }
      pGeo.attributes.position.needsUpdate = true;

      // 落定之后整片淡出，不让它常驻
      const fadeFrom = BURST_LIFE - 0.34;
      pMat.opacity = tau < fadeFrom ? 1 : Math.max(0, (BURST_LIFE - tau) / 0.34);
      if (tau >= BURST_LIFE) {
        burst.active = false;
        points.visible = false;
        pMat.opacity = 0;
      }
    }
  }

  // -------------------------------------------------------------------------
  function setHover(id) {
    if (disposed) return;
    const next = id && byId.has(id) ? id : null;
    if (next === hoverId) return;

    hoverId = next;
    for (const it of items) it.hoverT = it.card.id === next ? 1 : 0;

    if (next) {
      const it = byId.get(next);
      const ring = it.size * 3.1;
      // 换 id 时暖光直接吸到新位置（只有一块灯，跟不上两个盒子）
      glowMesh.position.set(it.root.position.x, 0.024, it.root.position.z);
      glowMesh.scale.set(ring, 1, ring);
      glowMesh.visible = true;
    }
  }

  // -------------------------------------------------------------------------
  function playOpen(id) {
    if (disposed) return;
    const it = byId.get(id);
    if (!it) return;
    // 已经全开再点：不把盖子瞬移回原位，只重撒一次金屑
    if (!(it.lidTo === 1 && it.lid >= 1)) tweenLid(it, 1);
    startBurst(it);
  }

  // -------------------------------------------------------------------------
  // 关贺卡时把盖子放回去：0.4s easeOutCubic，落点 抬起 0 / 翻角 0。
  // 幂等：已经在合上（或已经合上）就直接返回，重复调用不会重启动画、也不会跳帧。
  function close(id) {
    if (disposed) return;
    const it = byId.get(id);
    if (!it) return;
    if (it.lidTo === 0) return;

    tweenLid(it, 0);
    // 盖子都合上了，同一次开盖的金屑就别再飘了
    if (burst.active && burst.giftId === id) {
      burst.active = false;
      points.visible = false;
      pMat.opacity = 0;
    }
  }

  // 逻辑上的开合状态：正在弹开也算 open，正在回落算已关
  function isOpen(id) {
    const it = byId.get(id);
    return !!it && it.lidTo === 1;
  }

  // -------------------------------------------------------------------------
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const g of geometries) g.dispose();
    geometries.length = 0;
    giftMat.dispose();
    shadowMat.dispose();
    glowMat.dispose();
    pMat.dispose();
    points.visible = false;
    group.clear();
    items.length = 0;
    pickables.length = 0;
    byId.clear();
  }

  return { object3D: group, pickables, update, setHover, playOpen, close, isOpen, dispose };
}
