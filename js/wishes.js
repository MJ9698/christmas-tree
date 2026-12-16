// 许愿星：点树身任意位置写一句话，它会变成一颗星挂在那儿
// 只依赖 three 与 core；数据存 localStorage（键 xmas-wishes-v1）
import * as THREE from 'three';

const KEY = 'xmas-wishes-v1';
const MAX = 24;

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list
      .filter((w) => w && Array.isArray(w.position) && typeof w.text === 'string')
      .slice(0, MAX);
  } catch (err) {
    console.warn('[wishes] 读取失败', err);
    return [];
  }
}

function save(list) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
    return true;
  } catch (err) {
    console.warn('[wishes] 保存失败（可能超出 localStorage 限额）', err);
    return false;
  }
}

// 许愿星自己的贴图：实心五角星 + 烘焙一圈柔光，比十字星芒更像“一颗挂上去的星”
function makeStarTexture(size = 160) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const cx = size / 2, cy = size / 2;
  const R = size * 0.33, r = R * 0.42;
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const ang = (Math.PI / 5) * i - Math.PI / 2;
    const rad = i % 2 ? r : R;
    const x = cx + Math.cos(ang) * rad;
    const y = cy + Math.sin(ang) * rad;
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.closePath();
  g.shadowColor = 'rgba(255, 236, 200, 0.95)';
  g.shadowBlur = size * 0.16;
  g.fillStyle = '#fffaf0';
  g.fill();
  g.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

export function createWishes({ sprites } = {}) {
  const group = new THREE.Group();
  group.name = 'wishes';
  const stars = new Map();   // id -> { id, text, sprite, phase, born }
  const items = load();
  const starTex = makeStarTexture();

  const material = new THREE.SpriteMaterial({
    map: starTex,
    color: 0xfff6e2,
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true
  });
  // 星背后垫一层柔光，否则在密集金针叶里会被淹没
  const haloMat = new THREE.SpriteMaterial({
    map: sprites.glow,
    color: 0xffd9a0,
    transparent: true,
    opacity: 0.5,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true
  });

  function makeStar(wish, animate) {
    const holder = new THREE.Group();
    const sprite = new THREE.Sprite(material.clone());
    const halo = new THREE.Sprite(haloMat.clone());
    const base = 0.62 + (wish.text.length % 3) * 0.06;
    sprite.scale.set(base, base, 1);
    halo.scale.set(base * 2.6, base * 2.6, 1);
    sprite.userData.wishId = wish.id;
    sprite.userData.wishText = wish.text;
    sprite.userData.base = base;
    holder.position.set(wish.position[0], wish.position[1], wish.position[2]);
    holder.add(halo, sprite);
    group.add(holder);
    const rec = {
      id: wish.id, text: wish.text, position: wish.position,
      holder, sprite, halo, base,
      phase: (wish.id % 97) / 97, born: performance.now(), growing: !!animate
    };
    stars.set(wish.id, rec);
    return rec;
  }

  for (const w of items) makeStar(w, false);

  function add(position, text) {
    const clean = (text || '').trim().slice(0, 40);
    if (!clean) return null;
    const id = Date.now() % 100000000 + Math.floor(Math.random() * 1000);
    const wish = { id, text: clean, position: [position.x, position.y, position.z] };
    // 超过上限就把最早的那颗淡出
    if (stars.size >= MAX) {
      const first = stars.keys().next().value;
      remove(first, true);
    }
    makeStar(wish, true);
    const list = snapshot();
    save(list);
    return stars.get(id);
  }

  function remove(id, silent) {
    const rec = stars.get(id);
    if (!rec) return;
    group.remove(rec.holder);
    rec.sprite.material.dispose();
    rec.halo.material.dispose();
    stars.delete(id);
    if (!silent) save(snapshot());
  }

  function snapshot() {
    return [...stars.values()].map((r) => ({ id: r.id, text: r.text, position: r.position }));
  }

  function pickables() {
    return [...stars.values()].map((r) => r.sprite);
  }

  function update(t) {
    const now = performance.now();
    for (const rec of stars.values()) {
      const bob = Math.sin(t * 1.3 + rec.phase * 6.28) * 0.035;
      rec.holder.position.y = rec.position[1] + bob;
      const tw = 0.82 + 0.18 * Math.sin(t * 2.4 + rec.phase * 9.1);
      let grow = 1;
      if (rec.growing) {
        const p = Math.min(1, (now - rec.born) / 700);
        grow = 0.2 + 0.8 * (1 - Math.pow(1 - p, 3));
        if (p >= 1) rec.growing = false;
      }
      const s = rec.base * tw * grow;
      rec.sprite.scale.set(s, s, 1);
      rec.halo.scale.set(s * 2.6, s * 2.6, 1);
      rec.halo.material.opacity = 0.32 + 0.18 * tw;
      rec.sprite.material.opacity = 0.75 + 0.25 * tw;
    }
  }

  function dispose() {
    for (const rec of stars.values()) {
      group.remove(rec.holder);
      rec.sprite.material.dispose();
      rec.halo.material.dispose();
    }
    stars.clear();
    material.dispose();
    haloMat.dispose();
    starTex.dispose();
  }

  return { object3D: group, add, remove, pickables, update, dispose, all: snapshot, count: () => stars.size };
}
