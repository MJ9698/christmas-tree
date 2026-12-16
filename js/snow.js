// 圣诞树 3D 场景 —— 飘雪层
// 只负责「天空飘落的雪」：世界坐标下的粒子云，原点在树根。
// 几何体一次性建好，下落/漂移全部在顶点着色器里算，每帧只推 uTime。
import * as THREE from 'three';
import { PAL, linearRGB, rand, tickMaterial } from './core.js';

// 雪场垂直范围：y ∈ [0.05, 14.05)，下方留 0.05 保证不穿地面
const SNOW_H = 14.0;
const SNOW_Y0 = 0.05;

// 顶点着色器：GPU 循环下落 + 双频漂移 + 近处淡出
const SNOW_VERT = /* glsl */ `
  attribute float aSpeed;   // 下落速度 m/s
  attribute float aPhase;   // 每粒独立相位
  attribute float aSize;    // 世界尺寸（近大远小交给透视）
  attribute float aAlpha;   // 基础透明度
  attribute vec2 aDrift;    // 漂移振幅 (x, z)

  uniform float uTime;
  uniform float uScale;     // 像素尺寸系数 = 视口高 / (2 * tan(fov/2))

  varying float vAlpha;

  void main() {
    // 下落：y0 随时间下移，对 14m 取模回卷，+0.05 保证不穿地
    float y = mod(position.y - uTime * aSpeed, ${SNOW_H.toFixed(1)}) + ${SNOW_Y0.toFixed(2)};

    // 漂移：两条不同频率的正弦，轨迹互不重复；振幅按粒随机，不会像苍蝇
    vec3 pos = vec3(
      position.x + sin(uTime * 0.45 + aPhase * 6.2831) * aDrift.x,
      y,
      position.z + cos(uTime * 0.33 + aPhase * 4.1) * aDrift.y
    );

    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    float depth = max(-mv.z, 0.2);

    // 贴到镜头前的大片会糊屏，3m 内快速淡出；远景压暗，避免远处糊成星空噪点
    float nearFade = smoothstep(0.8, 3.0, depth);
    float depthTone = mix(0.5, 1.0, smoothstep(30.0, 7.0, depth));

    gl_PointSize = clamp(aSize * uScale / depth, 1.0, 64.0);
    gl_Position = projectionMatrix * mv;

    // 每粒按相位轻微呼吸，整体再乘 uOpacity
    float breath = 0.78 + 0.22 * sin(uTime * 1.9 + aPhase * 6.2831);
    vAlpha = aAlpha * breath * nearFade * depthTone;
  }
`;

const SNOW_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec3 uColor;
  uniform float uOpacity;

  varying float vAlpha;

  void main() {
    vec4 tex = texture2D(uMap, gl_PointCoord);
    if (tex.a < 0.02) discard;
    gl_FragColor = vec4(uColor * vAlpha * uOpacity, 1.0) * tex;
  }
`;

// 建一层雪：返回 { points, material, count }
function buildLayer({
  rng, map, count, color, opacity,
  sizeMin, sizeMax, alphaMin, alphaMax, speedMin, speedMax,
  xRange, zRange, yRange, driftScale
}) {
  const geometry = new THREE.BufferGeometry();
  const position = new Float32Array(count * 3);
  const speed = new Float32Array(count);
  const phase = new Float32Array(count);
  const size = new Float32Array(count);
  const alpha = new Float32Array(count);
  const drift = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    // 初始位置（下落回卷的基准）
    position[i * 3 + 0] = rand(rng, xRange[0], xRange[1]);
    position[i * 3 + 1] = rand(rng, yRange[0], yRange[1]);
    position[i * 3 + 2] = rand(rng, zRange[0], zRange[1]);

    speed[i] = rand(rng, speedMin, speedMax);
    phase[i] = rng();
    // 尺寸偏向小粒：大部分是细雪，少量大粒撑出层次
    size[i] = sizeMin + Math.pow(rng(), 1.35) * (sizeMax - sizeMin);
    alpha[i] = rand(rng, alphaMin, alphaMax);

    // 漂移振幅在 0.5~1.15 倍之间浮动，主轴仍按 0.35 / 0.32 的基准量级
    drift[i * 2 + 0] = 0.35 * driftScale * rand(rng, 0.55, 1.15);
    drift[i * 2 + 1] = 0.32 * driftScale * rand(rng, 0.55, 1.15);
  }

  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1));
  geometry.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geometry.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
  geometry.setAttribute('aDrift', new THREE.BufferAttribute(drift, 2));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uScale: { value: 600 },
      uMap: { value: map },
      uColor: { value: new THREE.Vector3(...linearRGB(color)) },
      uOpacity: { value: opacity }
    },
    vertexShader: SNOW_VERT,
    fragmentShader: SNOW_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending
  });
  material.userData.isTwinklePoints = true; // 与 core 的粒子材质同一约定，便于统一 fitPointsScale

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 10;
  return { points, material, count };
}

/**
 * 创建飘雪层。
 * @param {object} opts
 * @param {() => number} opts.rng 确定性随机（禁止 Math.random）
 * @param {{dot: THREE.Texture, glow: THREE.Texture, flare: THREE.Texture}} opts.sprites 共用贴图
 * @param {'high'|'low'} [opts.quality='high']
 * @returns {{ object3D: THREE.Group, update: (t: number, dt: number) => void, dispose: () => void }}
 */
export function createSnow({ rng, sprites, quality = 'high' }) {
  const high = quality !== 'low';
  const total = high ? 4800 : 1200;

  // 10~15% 换成柔光雪花：大一点、淡一点，负责景深
  const glowCount = Math.round(total * 0.14);
  const dotCount = total - glowCount;

  const root = new THREE.Group();
  root.name = 'snow';

  // 主雪粒：硬边小点，散布 ±12m
  const common = {
    rng, color: PAL.snow,
    xRange: [-12, 12], zRange: [-12, 12], yRange: [SNOW_Y0, SNOW_H + SNOW_Y0]
  };

  const dotLayer = buildLayer({
    ...common,
    map: sprites.dot,
    count: dotCount,
    opacity: 0.78,
    sizeMin: 0.03, sizeMax: 0.1,
    alphaMin: 0.55, alphaMax: 0.9,
    speedMin: 0.5, speedMax: 1.6,
    driftScale: 1.0
  });

  // 柔光雪花：大一圈、淡一截，位置错开避免和硬点重合
  const glowLayer = buildLayer({
    ...common,
    map: sprites.glow,
    count: glowCount,
    opacity: 0.34,
    sizeMin: 0.055, sizeMax: 0.16,
    alphaMin: 0.3, alphaMax: 0.55,
    speedMin: 0.5, speedMax: 1.35,
    driftScale: 1.25
  });

  // 近景虚焦层：极少量大颗雪花在相机前 3~6m 掠过，只做景深刻度
  const nearLayer = buildLayer({
    rng,
    map: sprites.glow,
    color: PAL.snow,
    count: high ? 72 : 18,
    opacity: 1.0,
    sizeMin: 0.1, sizeMax: 0.26,
    alphaMin: 0.12, alphaMax: 0.2,
    speedMin: 0.45, speedMax: 0.9,
    xRange: [-4.6, 4.6], zRange: [3.0, 6.6], yRange: [1.2, 8.2],
    driftScale: 0.45
  });

  const layers = [dotLayer, glowLayer, nearLayer];
  for (const layer of layers) root.add(layer.points);

  const materials = layers.map((l) => l.material);

  root.userData = {
    particleCount: dotCount + glowCount + nearLayer.count,
    materials
  };

  function update(t) {
    // 只推进 uTime：位置、尺寸、漂移都在 GPU 上算
    for (let i = 0; i < materials.length; i++) tickMaterial(materials[i], t);
  }

  function dispose() {
    for (const layer of layers) {
      layer.points.parent && layer.points.parent.remove(layer.points);
      layer.points.geometry.dispose();
      layer.material.dispose();
    }
    // 贴图由 core.makeSprites 统一持有，这里不释放
    if (root.parent) root.parent.remove(root);
  }

  return { object3D: root, update, dispose };
}