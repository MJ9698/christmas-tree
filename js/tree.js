// 金色圣诞树 —— 3D 主体的几何与外观
// 契约：createTree({ rng, sprites, quality }) => { object3D, update(t, dt), dispose() }
// 只依赖 three 核心与 core.js；不碰 renderer / scene / camera / DOM，不自己跑 rAF。
import * as THREE from 'three';
import {
  PAL, WORLD, coneRadiusAt, linearRGB,
  twinklePointsMaterial, tickMaterial
} from './core.js';

const TAU = Math.PI * 2;

// 枝条分层：底 13 根、顶 5 根，层高向上收窄
const LAYER_BRANCHES = [13, 12, 11, 10, 9, 8, 7, 6, 5];
const LAYER_Y0 = 0.82;
const LAYER_Y1 = 5.34;

// 暗核半径 = 该高度针叶外缘 × 系数。
// 不能用 0.93 —— 实心锥会把「正面」的枝条和近轴针叶一起吃掉，整棵树塌成一层薄壳。
// 0.46 只吃中心区域，配合下面的方位衰减，才有前亮后暗的体积。
const CORE_RATIO = 0.46;

// 针叶专用点贴图：比 core.sprites.dot 硬得多 —— 0.55 半径处就掉到 0.15，0.7 以外全空。
// 八万个软点叠起来是一团棉花，硬芯小点才数得出一根根针。
function makeNeedleTexture() {
  const size = 64;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0.00, 'rgba(255,255,255,1)');
  grad.addColorStop(0.28, 'rgba(255,255,255,0.98)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.15)');
  grad.addColorStop(0.70, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  return t;
}

export function createTree({ rng, sprites, quality = 'high' }) {
  const low = quality === 'low';
  const group = new THREE.Group();
  group.name = 'tree';

  const rr = (a, b) => a + rng() * (b - a);

  // 线性空间调色（针叶/灯芯用加法混合，颜色直接进 shader）
  const C = {
    amber: linearRGB(PAL.amber),
    gold: linearRGB(PAL.gold),
    champagne: linearRGB(PAL.champagne),
    warmWhite: linearRGB(PAL.warmWhite),
    ember: linearRGB(PAL.ember)
  };

  const needleTex = makeNeedleTexture();

  // -------------------------------------------------------------------------
  // 1. 树干：锥形圆柱，0.20 -> 0.09
  // -------------------------------------------------------------------------
  const trunkGeo = new THREE.CylinderGeometry(0.09, 0.20, 2.6, 24, 1, false);
  trunkGeo.translate(0, 1.3, 0);
  const trunkMat = new THREE.MeshStandardMaterial({
    color: 0x3a2610, metalness: 0.5, roughness: 0.6
  });
  group.add(new THREE.Mesh(trunkGeo, trunkMat));

  // -------------------------------------------------------------------------
  // 2. 枝条骨架：每根枝条是一条二次贝塞尔曲线，沿曲线摆若干段五棱柱
  // -------------------------------------------------------------------------
  const branches = [];
  const layerY = [];
  for (let L = 0; L < LAYER_BRANCHES.length; L++) {
    const f = L / (LAYER_BRANCHES.length - 1);          // 0 底 -> 1 顶
    const y = LAYER_Y0 + (LAYER_Y1 - LAYER_Y0) * Math.pow(f, 0.9);
    layerY.push(y);
    const R = coneRadiusAt(y);
    const n = LAYER_BRANCHES[L];
    const phase = rng() * TAU;

    for (let i = 0; i < n; i++) {
      const ang = phase + (i / n) * TAU + rr(-0.10, 0.10);
      const droop = rr(0.15, 0.35) * (0.75 + 0.3 * f);        // 末端下垂
      const tipR = R * rr(0.80, 0.96);
      const sweep = rr(-0.18, 0.18);                          // 侧向掠角，避免放射状呆板
      const rootR = Math.max(0.05, 0.20 - (0.11 * Math.min(y, 2.6)) / 2.6) * 0.85;
      const rootY = y + Math.min(0.09, R * 0.08);

      const x0 = Math.cos(ang) * rootR;
      const z0 = Math.sin(ang) * rootR;
      const x1 = Math.cos(ang + sweep) * tipR;
      const z1 = Math.sin(ang + sweep) * tipR;
      const car = R * rr(0.45, 0.62);
      const ca = ang + sweep * 0.5;
      const cx = Math.cos(ca) * car;
      const cz = Math.sin(ca) * car;
      const cy = y + Math.min(0.10, R * 0.10);                // 先微扬后垂
      // 最下面两层再多垂 8~12°，底部轮廓才收得住，不会变成一条横线
      const reach = Math.hypot(x1 - x0, z1 - z0);
      const extra = L < 2 ? reach * Math.tan(((L === 0 ? 10 : 8.5) * Math.PI) / 180) : 0;
      const y1 = Math.max(0.28, y - droop - extra);

      const len = Math.hypot(x1 - x0, y1 - rootY, z1 - z0) * 1.06;
      branches.push({ x0, y0: rootY, z0, cx, cy, cz, x1, y1, z1, len, layer: L, f });
    }
  }

  // 段数按枝条长度给；总量控制在 250~600
  let segTotal = 0;
  for (const b of branches) {
    b.segs = Math.max(2, Math.round(b.len * 3.4));
    segTotal += b.segs;
  }
  if (segTotal > 600) {
    const k = 600 / segTotal;
    segTotal = 0;
    for (const b of branches) {
      b.segs = Math.max(2, Math.round(b.segs * k));
      segTotal += b.segs;
    }
  }

  const branchGeo = new THREE.CylinderGeometry(0.62, 1, 1, 5, 1, true);
  const branchMat = new THREE.MeshStandardMaterial({
    color: 0x4a3418, metalness: 0.6, roughness: 0.5, emissive: 0x0a0602
  });
  const branchMesh = new THREE.InstancedMesh(branchGeo, branchMat, segTotal);
  branchMesh.frustumCulled = false;

  {
    const up = new THREE.Vector3(0, 1, 0);
    const dir = new THREE.Vector3();
    const mid = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const sc = new THREE.Vector3();
    const m4 = new THREE.Matrix4();
    const a = new THREE.Vector3();
    const bpos = new THREE.Vector3();
    let k = 0;

    for (const br of branches) {
      for (let s = 0; s < br.segs; s++) {
        const t0 = s / br.segs;
        const t1 = (s + 1) / br.segs;
        a.set(
          (1 - t0) * (1 - t0) * br.x0 + 2 * (1 - t0) * t0 * br.cx + t0 * t0 * br.x1,
          (1 - t0) * (1 - t0) * br.y0 + 2 * (1 - t0) * t0 * br.cy + t0 * t0 * br.y1,
          (1 - t0) * (1 - t0) * br.z0 + 2 * (1 - t0) * t0 * br.cz + t0 * t0 * br.z1
        );
        bpos.set(
          (1 - t1) * (1 - t1) * br.x0 + 2 * (1 - t1) * t1 * br.cx + t1 * t1 * br.x1,
          (1 - t1) * (1 - t1) * br.y0 + 2 * (1 - t1) * t1 * br.cy + t1 * t1 * br.y1,
          (1 - t1) * (1 - t1) * br.z0 + 2 * (1 - t1) * t1 * br.cz + t1 * t1 * br.z1
        );
        dir.copy(bpos).sub(a);
        const segLen = dir.length();
        if (segLen < 1e-4) continue;
        dir.divideScalar(segLen);
        mid.copy(a).add(bpos).multiplyScalar(0.5);

        const rad = 0.034 * (1 - 0.72 * t0) * (0.8 + 0.4 * (1 - br.f));
        q.setFromUnitVectors(up, dir);
        sc.set(rad, segLen * 1.12, rad);
        m4.compose(mid, q, sc);
        branchMesh.setMatrixAt(k++, m4);
      }
    }
    branchMesh.count = k;
    branchMesh.instanceMatrix.needsUpdate = true;
  }
  group.add(branchMesh);

  // -------------------------------------------------------------------------
  // 3. 针叶粒子：沿枝条采样 + 垂直方向抖动，外端更亮更密
  // -------------------------------------------------------------------------
  const needleCount = low ? 37000 : 110000;
  // low 只有 1/3 的点，靠加大粒径和透明度补密度，否则树会散成一副骨架
  const sizeBoost = low ? 1.45 : 1;
  const nPos = new Float32Array(needleCount * 3);
  const nCol = new Float32Array(needleCount * 3);
  const nSize = new Float32Array(needleCount);
  const nPhase = new Float32Array(needleCount);
  let ni = 0;

  const writeNeedle = (px, py, pz, u, dim = 1) => {
    // 逐点亮度抖动，打散「发光绳」感（前后景衰减在顶点着色器里实时算）
    // 星下方 0.4m 的点压小压暗，否则顶尖针叶会在星星下面连成一条白柱
    const topK = THREE.MathUtils.smoothstep(py, 5.59, 5.71);
    const att = dim * (0.76 + 0.3 * rng()) * (1 - 0.25 * topK);

    let base;
    if (rng() < 0.12) {
      base = C.warmWhite;                                   // 12% 暖白提亮
    } else {
      const wA = 0.85 * Math.pow(1 - u, 1.6);
      const wG = 1.5;
      const wC = 1.35 * Math.pow(u, 1.25);
      const s = rng() * (wA + wG + wC);
      base = s < wA ? C.amber : s < wA + wG ? C.gold : C.champagne;
    }

    const j = ni * 3;
    nPos[j] = px;
    nPos[j + 1] = py;
    nPos[j + 2] = pz;
    nCol[j] = base[0] * att;
    nCol[j + 1] = base[1] * att;
    nCol[j + 2] = base[2] * att;
    // 细针：0.016~0.030（枝端到 0.034），数量换颗粒感，不靠粒径
    nSize[ni] = Math.min(low ? 0.05 : 0.034, Math.max(0.016,
      (0.016 + 0.014 * Math.pow(rng(), 0.7)) * (0.95 + 0.2 * u)
      * (0.86 + 0.14 * dim) * sizeBoost * (1 - 0.45 * topK)));
    nPhase[ni] = rng() * TAU;
    ni++;
  };

  // 枝条按长度分配针叶数（短枝保底，顶尖才不会秃）
  const spikeCount = Math.round(needleCount * 0.035);
  const fillCount = Math.round(needleCount * 0.22);
  const branchBudget = needleCount - spikeCount - fillCount;
  const weights = branches.map((b) => 0.3 + Math.pow(b.len, 0.85) * 1.4);
  const wsum = weights.reduce((s, v) => s + v, 0);
  const per = branches.map((b, i) => Math.max(2, Math.floor((branchBudget * weights[i]) / wsum)));
  per[0] += branchBudget - per.reduce((s, v) => s + v, 0);

  const P = { x: 0, y: 0, z: 0 };
  const evalBez = (br, t) => {
    const s = 1 - t, a = s * s, m = 2 * s * t, c = t * t;
    P.x = a * br.x0 + m * br.cx + c * br.x1;
    P.y = a * br.y0 + m * br.cy + c * br.y1;
    P.z = a * br.z0 + m * br.cz + c * br.z1;
    return P;
  };

  for (let bi = 0; bi < branches.length; bi++) {
    const br = branches[bi];
    const cnt = per[bi];
    for (let k = 0; k < cnt; k++) {
      const t = Math.pow(rng(), 0.8);                        // 外端略密，但别全挤在枝头
      evalBez(br, t);
      // 切线
      const tx = 2 * (1 - t) * (br.cx - br.x0) + 2 * t * (br.x1 - br.cx);
      const ty = 2 * (1 - t) * (br.cy - br.y0) + 2 * t * (br.y1 - br.cy);
      const tz = 2 * (1 - t) * (br.cz - br.z0) + 2 * t * (br.z1 - br.cz);
      const tl = Math.hypot(tx, ty, tz) || 1;
      const ux = tx / tl, uy = ty / tl, uz = tz / tl;
      // 垂直于枝条的两根轴
      let n1x = -uz, n1y = 0, n1z = ux;
      const n1l = Math.hypot(n1x, n1z) || 1;
      n1x /= n1l; n1z /= n1l;
      const n2x = uy * n1z - uz * n1y;
      const n2y = uz * n1x - ux * n1z;
      const n2z = ux * n1y - uy * n1x;

      const ang = rng() * TAU;
      // 双层羽化：贴枝的一条亮脊 + 外围稀疏的针叶云，枝条才不会变成一根发光毛毛虫
      const wide = rng() < 0.55;
      const rad = wide
        ? (0.05 + 0.155 * Math.pow(rng(), 0.7)) * (0.55 + 0.6 * t)
        : (0.012 + 0.05 * Math.pow(rng(), 0.8)) * (0.5 + 0.6 * t);
      const ca = Math.cos(ang) * rad;
      const sa = Math.sin(ang) * rad;
      const along = rr(-0.05, 0.08);

      writeNeedle(
        P.x + n1x * ca + n2x * sa + ux * along,
        P.y + n1y * ca + n2y * sa + uy * along - rad * 0.32,
        P.z + n1z * ca + n2z * sa + uz * along,
        t
      );
    }
  }

  // 树尖：5.2 -> 6.05 的一段细锥，补齐最后一层到星顶之间的空隙
  for (let k = 0; k < spikeCount; k++) {
    const v = Math.pow(rng(), 0.8);
    const y = 5.2 + v * 0.85;
    // 尖锥别做成一根实心光柱：半径放宽、按面积采样，粒子上才是稀疏的针尖
    const R = Math.max(0.02, 0.105 * (1 - v) + 0.014);
    const ang = rng() * TAU;
    const rad = R * Math.pow(rng(), 0.55);
    writeNeedle(Math.cos(ang) * rad, y, Math.sin(ang) * rad, 0.85 + 0.15 * v);
  }

  // 层间补雾：枝条之间的缝隙塞一层压暗的颗粒，别让暗核露出黑色空腔。
  // 只贴在暗核外侧、跟着层高做带状聚集，所以不会变成「均匀圆锥壳」。
  for (let k = 0; k < fillCount; k++) {
    const ly = layerY[Math.floor(rng() * layerY.length)];
    const y = THREE.MathUtils.clamp(ly + rr(-0.30, 0.30), 0.68, 5.55);
    const R = coneRadiusAt(y);
    const u = Math.pow(rng(), 0.5);                       // 偏外缘
    const rad = (CORE_RATIO + (1 - CORE_RATIO) * u) * R * rr(0.88, 1.0);
    const ang = rng() * TAU;
    writeNeedle(Math.cos(ang) * rad, y, Math.sin(ang) * rad, 0.3 + 0.65 * u, 0.5);
  }

  const needleGeo = new THREE.BufferGeometry();
  needleGeo.setAttribute('position', new THREE.BufferAttribute(nPos, 3));
  needleGeo.setAttribute('aColor', new THREE.BufferAttribute(nCol, 3));
  needleGeo.setAttribute('aSize', new THREE.BufferAttribute(nSize, 1));
  needleGeo.setAttribute('aPhase', new THREE.BufferAttribute(nPhase, 1));
  const needleMat = twinklePointsMaterial({
    map: needleTex, twinkle: 0.3, opacity: 0.9
  });
  // 前后景明暗：相机会绕树转（OrbitControls autoRotate），所以按相机方位实时算，
  // 烘进顶点色的话转到背面就会整棵树变暗。近轴点几乎不参与衰减。
  needleMat.vertexShader = needleMat.vertexShader.replace(
    'vColor = aColor;',
    `
  float rxz = length(position.xz);
  vec2 camXZ = normalize(cameraPosition.xz);
  vec2 radDir = rxz > 0.001 ? position.xz / rxz : camXZ;
  float frontDot = mix(dot(radDir, camXZ), 0.3, 1.0 - step(0.12, rxz));
  vColor = aColor * (0.42 + 0.58 * smoothstep(-0.45, 0.7, frontDot));
    `
  );
  const needles = new THREE.Points(needleGeo, needleMat);
  needles.frustumCulled = false;
  group.add(needles);

  // -------------------------------------------------------------------------
  // 4. 暗核：3 段锥壳，沿角度做扇贝起伏，挡住背面、给体积
  // -------------------------------------------------------------------------
  const coreMat = new THREE.MeshStandardMaterial({
    color: 0x080604, metalness: 0.12, roughness: 0.95
  });

  const makeShell = (y0, y1, phase) => {
    const segA = low ? 26 : 42;
    const segY = low ? 5 : 7;
    const r0 = coneRadiusAt(y0) * CORE_RATIO;
    const r1 = coneRadiusAt(y1) * CORE_RATIO;
    const pos = [];
    const idx = [];

    for (let j = 0; j <= segY; j++) {
      const v = j / segY;
      const y = y0 + (y1 - y0) * v;
      const baseR = r0 + (r1 - r0) * v;
      for (let i = 0; i < segA; i++) {
        const a = (i / segA) * TAU;
        // 扇贝：大瓣 + 高频小起伏 + 每层台阶错位，正面不会露出光滑锥面
        const sc = 1
          + 0.075 * Math.sin(a * 8 + phase + j * 0.9)
          + 0.035 * Math.sin(a * 17 - phase * 1.7 + j * 2.2)
          + 0.022 * Math.sin(j * 2.4 + phase);
        const rad = baseR * sc;
        pos.push(Math.cos(a) * rad, y + 0.014 * Math.sin(a * 8 + phase), Math.sin(a) * rad);
      }
    }
    for (let j = 0; j < segY; j++) {
      for (let i = 0; i < segA; i++) {
        const a0 = j * segA + i;
        const a1 = j * segA + ((i + 1) % segA);
        const b0 = (j + 1) * segA + i;
        const b1 = (j + 1) * segA + ((i + 1) % segA);
        idx.push(a0, b0, b1, a0, b1, a1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  };

  for (const [y0, y1, ph] of [[0.80, 2.72, 0.4], [2.64, 4.22, 2.1], [4.14, 5.58, 4.0]]) {
    group.add(new THREE.Mesh(makeShell(y0, y1, ph), coreMat));
  }

  // -------------------------------------------------------------------------
  // 5. 挂饰：金球 76 颗 + 深红球 10 颗，取枝条靠外的位置，带随机下垂
  // -------------------------------------------------------------------------
  const ornBranches = branches.filter((b) => b.len > 0.32 && b.layer < LAYER_BRANCHES.length - 1);
  const ballGeo = new THREE.SphereGeometry(1, 16, 12);
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, metalness: 1, roughness: 0.22,
    emissive: 0x2a1600, emissiveIntensity: 0.5
  });
  const redMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, metalness: 0.9, roughness: 0.22,
    emissive: 0x1a0305, emissiveIntensity: 0.5
  });

  const goldCol = new THREE.Color(0xffd27a);
  const champagneCol = new THREE.Color(0xffeec4);
  const redCol = new THREE.Color(PAL.deepRed);
  const tmpCol = new THREE.Color();
  const tmpV = new THREE.Vector3();
  const tmpQ = new THREE.Quaternion();
  const tmpS = new THREE.Vector3();
  const tmpM = new THREE.Matrix4();

  const placeOrnaments = (count, mesh, baseCol, tintCol, rMin, rMax, tMin) => {
    for (let i = 0; i < count; i++) {
      const br = ornBranches[Math.floor(rng() * ornBranches.length)];
      const t = rr(tMin, 1.0);
      evalBez(br, t);
      const rl = Math.hypot(P.x, P.z) || 1;
      const rad = rr(rMin, rMax);
      tmpV.set(
        P.x + (P.x / rl) * 0.05,
        P.y - rr(0.03, 0.12),
        P.z + (P.z / rl) * 0.05
      );
      tmpQ.identity();
      tmpS.set(rad, rad, rad);
      tmpM.compose(tmpV, tmpQ, tmpS);
      mesh.setMatrixAt(i, tmpM);
      tmpCol.copy(baseCol);
      if (tintCol) tmpCol.lerp(tintCol, rng() * 0.85);
      mesh.setColorAt(i, tmpCol);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  };

  const goldMesh = new THREE.InstancedMesh(ballGeo, goldMat, low ? 60 : 76);
  placeOrnaments(low ? 60 : 76, goldMesh, goldCol, champagneCol, 0.052, 0.088, 0.7);
  group.add(goldMesh);

  const redMesh = new THREE.InstancedMesh(ballGeo, redMat, low ? 8 : 10);
  placeOrnaments(low ? 8 : 10, redMesh, redCol, null, 0.045, 0.07, 0.62);
  group.add(redMesh);

  // -------------------------------------------------------------------------
  // 6. 灯带：3 条螺旋，两层点（亮芯 + 柔光），看得出一颗颗灯珠
  // -------------------------------------------------------------------------
  const bulbCount = low ? 100 : 300;
  const bPos = new Float32Array(bulbCount * 3);
  const bCoreSize = new Float32Array(bulbCount);
  const bHaloSize = new Float32Array(bulbCount);
  const bPhase = new Float32Array(bulbCount);
  const bCoreCol = new Float32Array(bulbCount * 3);
  const bHaloCol = new Float32Array(bulbCount * 3);

  let bi = 0;
  for (let s = 0; s < 3; s++) {
    const n = Math.floor(bulbCount / 3) + (s < bulbCount % 3 ? 1 : 0);
    const a0 = (s / 3) * TAU + 0.35 * s + rng() * 0.4;
    const turns = 2.15 + rng() * 0.12;
    for (let i = 0; i < n; i++) {
      const v = n === 1 ? 0 : i / (n - 1);
      const y = 0.9 + (5.4 - 0.9) * v;
      const ang = a0 + TAU * turns * v;
      const rad = coneRadiusAt(y) * 1.01 + 0.02;   // 略微浮在针叶层外，灯珠才数得出来
      const j = bi * 3;
      bPos[j] = Math.cos(ang) * rad;
      bPos[j + 1] = y + rr(-0.012, 0.012);
      bPos[j + 2] = Math.sin(ang) * rad;

      const white = rng() < 0.55;
      const cc = white ? C.warmWhite : C.ember;
      bCoreCol[j] = cc[0];
      bCoreCol[j + 1] = cc[1];
      bCoreCol[j + 2] = cc[2];
      bHaloCol[j] = C.ember[0] * 0.85;
      bHaloCol[j + 1] = C.ember[1] * 0.85;
      bHaloCol[j + 2] = C.ember[2] * 0.85;

      const core = rr(0.045, 0.067);          // 亮芯 ×1.4，远看能读出一串灯
      bCoreSize[bi] = core;
      bHaloSize[bi] = core * rr(5.5, 7.5);
      bPhase[bi] = rng() * TAU;
      bi++;
    }
  }

  const makeBulbGeo = (sizes) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(bPos, 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(
      sizes === bCoreSize ? bCoreCol : bHaloCol, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    g.setAttribute('aPhase', new THREE.BufferAttribute(bPhase, 1));
    return g;
  };

  const bulbCoreMat = twinklePointsMaterial({ map: sprites.dot, twinkle: 0.85 });
  const bulbHaloMat = twinklePointsMaterial({ map: sprites.glow, twinkle: 0.45, opacity: 0.5 });
  const HALO_BASE = 0.5;

  const bulbCore = new THREE.Points(makeBulbGeo(bCoreSize), bulbCoreMat);
  const bulbHalo = new THREE.Points(makeBulbGeo(bHaloSize), bulbHaloMat);
  bulbCore.frustumCulled = false;
  bulbHalo.frustumCulled = false;
  bulbHalo.renderOrder = 1;
  group.add(bulbCore, bulbHalo);

  // -------------------------------------------------------------------------
  // 7. 星顶：五角星 + 十字星芒，自转 + 呼吸
  // -------------------------------------------------------------------------
  const starGroup = new THREE.Group();
  starGroup.position.set(0, WORLD.starY, 0);
  starGroup.scale.setScalar(0.62);              // 星整体缩到 0.62，别像一块贴图

  const shape = new THREE.Shape();
  const R_OUT = 0.40;
  const R_IN = R_OUT * 0.42;
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? R_OUT : R_IN;
    const a = -Math.PI / 2 + (i / 10) * TAU;     // 一个尖朝正上
    const x = Math.cos(a) * rad;
    const y = Math.sin(a) * rad;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();

  const starGeo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.08, bevelEnabled: true, bevelThickness: 0.02,
    bevelSize: 0.02, bevelSegments: 2, steps: 1
  });
  starGeo.center();

  const starMat = new THREE.MeshStandardMaterial({
    color: 0xffd27a, metalness: 0.9, roughness: 0.22,
    emissive: 0xffcf7a, emissiveIntensity: 1.1    // 靠自发光，不靠反射
  });
  const starMesh = new THREE.Mesh(starGeo, starMat);
  starGroup.add(starMesh);

  const FLARE_SIZE = 1.55;
  const flare = new THREE.Sprite(new THREE.SpriteMaterial({
    map: sprites.flare, color: 0xffe8c0, transparent: true, opacity: 0.55,
    blending: THREE.AdditiveBlending, depthWrite: false
  }));
  flare.scale.setScalar(FLARE_SIZE);
  starGroup.add(flare);

  const starGlow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: sprites.glow, color: 0xffca78, transparent: true, opacity: 0.7,
    blending: THREE.AdditiveBlending, depthWrite: false
  }));
  starGlow.scale.setScalar(1.9);
  starGroup.add(starGlow);

  // 星顶到树尖的一小段金属杆，别让星浮着
  const stemGeo = new THREE.CylinderGeometry(0.006, 0.018, 0.42, 6, 1, true);
  stemGeo.translate(0, 6.04, 0);
  group.add(new THREE.Mesh(stemGeo, new THREE.MeshStandardMaterial({
    color: 0x8a5c22, metalness: 0.6, roughness: 0.5
  })));

  group.add(starGroup);

  // -------------------------------------------------------------------------
  // update：只推进 uniform / 变换，不新建任何对象
  // -------------------------------------------------------------------------
  function update(t) {
    // 整树呼吸摆动（±0.005 rad，别晃成海草）
    group.rotation.y = Math.sin(t * 0.28) * 0.005;

    tickMaterial(needleMat, t);
    tickMaterial(bulbCoreMat, t * 1.15);
    tickMaterial(bulbHaloMat, t * 1.15);
    bulbHaloMat.uniforms.uOpacity.value = HALO_BASE * (0.82 + 0.18 * Math.sin(t * 1.05));

    // 星：绕自身轴慢转 + 呼吸，星芒始终面向相机（Sprite 天然如此）
    starGroup.rotation.y = Math.sin(t * 0.42) * 0.55;
    starGroup.rotation.z = t * 0.16;
    starMesh.scale.setScalar(0.95 + 0.17 * (0.5 + 0.5 * Math.sin(t * 1.5)));
    flare.scale.setScalar(FLARE_SIZE * (1 + 0.05 * Math.sin(t * 2.3)));
    flare.material.rotation = t * 0.06;
    starGlow.scale.setScalar(1.9 * (0.97 + 0.05 * Math.sin(t * 1.5 + 0.6)));
  }

  // -------------------------------------------------------------------------
  // dispose：sprites 是 core 统一管理的共享资源，只释放本模块自己的几何/材质/针叶贴图
  // -------------------------------------------------------------------------
  function dispose() {
    group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) m.dispose();
      }
    });
    group.clear();
    needleTex.dispose();
  }

  // 给总装用的自检信息（点云像素比例由 main 统一刷，这里只报规模）
  group.userData.stats = {
    needles: ni,
    branchInstances: branchMesh.count,
    ornaments: low ? 60 : 76,
    redOrnaments: low ? 8 : 10,
    bulbs: bi,
    layers: LAYER_BRANCHES.length
  };

  update(0);
  // bulbMaterials 给总装的「灯带感应」用：指针靠近时把 uPulsePos / uPulseAmt 写进去
  return { object3D: group, update, dispose, bulbMaterials: [bulbCoreMat, bulbHaloMat] };
}
