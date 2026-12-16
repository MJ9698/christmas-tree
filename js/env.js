// 环境反射贴图（equirect → PMREM）
// 黑色空间里金属要「读得出来是金色」，靠的不是灯光强度，而是环境里有暖色渐变可反射。
// 所以这张图不是纯黑，而是一个很暗的暖色穹顶 + 两处高光 + 地平线暖带。
import * as THREE from 'three';
import { makeRNG } from './core.js';

export function buildEnvironmentCanvas() {
  const W = 1024, H = 512;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');

  // 1) 底色：暗暖穹顶，顶部略亮、地平线最暖、底部全黑
  const base = g.createLinearGradient(0, 0, 0, H);
  base.addColorStop(0.00, '#161009');
  base.addColorStop(0.30, '#4a3014');
  base.addColorStop(0.47, '#6f4a22');
  base.addColorStop(0.53, '#3f2811');
  base.addColorStop(0.72, '#120b05');
  base.addColorStop(1.00, '#010101');
  g.fillStyle = base;
  g.fillRect(0, 0, W, H);

  const ellipse = (x, y, rx, ry, stops) => {
    g.save();
    g.translate(x, y);
    g.scale(1, ry / rx);
    const grad = g.createRadialGradient(0, 0, 0, 0, 0, rx);
    for (const [p, col] of stops) grad.addColorStop(p, col);
    g.fillStyle = grad;
    g.beginPath();
    g.arc(0, 0, rx, 0, Math.PI * 2);
    g.fill();
    g.restore();
  };

  // 2) 主光：右上方一片很亮暖白（金属高光的主要来源）
  ellipse(W * 0.20, H * 0.22, 300, 250, [
    [0.00, 'rgba(255,250,238,1.00)'],
    [0.28, 'rgba(255,222,164,0.92)'],
    [0.60, 'rgba(210,140,52,0.42)'],
    [1.00, 'rgba(0,0,0,0)']
  ]);
  // 3) 副光：左后方一片偏橙的中等亮区（形成双面高光，金球不至于只有一点亮）
  ellipse(W * 0.72, H * 0.34, 210, 180, [
    [0.00, 'rgba(255,208,148,0.80)'],
    [0.55, 'rgba(180,112,42,0.30)'],
    [1.00, 'rgba(0,0,0,0)']
  ]);
  // 4) 地平线暖带：树底部一圈微弱反光
  ellipse(W * 0.5, H * 0.56, 620, 70, [
    [0.00, 'rgba(196,132,58,0.62)'],
    [0.65, 'rgba(96,58,22,0.24)'],
    [1.00, 'rgba(0,0,0,0)']
  ]);

  // 5) 细碎高光：金球上零星的星点反射
  const rng = makeRNG(4177);
  for (let i = 0; i < 34; i++) {
    const x = rng() * W;
    const y = H * (0.06 + rng() * 0.5);
    const r = 3 + rng() * 10;
    ellipse(x, y, r, r * (0.55 + rng() * 0.9), [
      [0.00, 'rgba(255,250,235,0.95)'],
      [1.00, 'rgba(0,0,0,0)']
    ]);
  }

  return c;
}

// 生成 PMREM 环境贴图；low 画质时返回 null（主光只靠灯光）
export function applyEnvironment(renderer, scene, { quality = 'high' } = {}) {
  if (quality === 'low') return null;
  const src = new THREE.CanvasTexture(buildEnvironmentCanvas());
  src.mapping = THREE.EquirectangularReflectionMapping;
  src.colorSpace = THREE.SRGBColorSpace;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const env = pmrem.fromEquirectangular(src).texture;
  src.dispose();
  pmrem.dispose();

  scene.environment = env;
  scene.environmentIntensity = 1.18;
  return env;
}
