// 3D 金色圣诞树 · 装配层
// 负责 renderer / 相机 / 环境光照 / 交互 / 主循环，各模块（tree/ground/snow）只管自己的几何
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { makeRNG, makeSprites, coneRadiusAt } from './core.js';
import { applyEnvironment } from './env.js';
import { loadCards, saveCards, resetCards, findCard } from './cards.js';
import { createCardUI } from './card-ui.js';
import { createWishes } from './wishes.js';
import { createWishUI } from './wish-ui.js';
import { SITE } from './site-config.js';
import { createTree } from './tree.js';
import { createGround } from './ground.js';
import { createSnow } from './snow.js';

// ---------------------------------------------------------------------------
// 环境参数
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const num = (v, d) => (v === null || v === undefined || v === '' ? d : Number(v));
const vec3 = (str, d) => {
  if (!str) return d;
  const p = str.split(',').map(Number);
  return p.length === 3 && p.every((n) => Number.isFinite(n)) ? p : d;
};

const QUALITY = params.get('q') === 'low' ? 'low' : 'high';
const WARP = Math.max(0, num(params.get('warp'), 0));
const SHOT = params.get('shot') === '1';
const SPIN = params.get('spin') !== '0';
// 触摸设备：手机 DPR 高、粒子多，像素比压到 1.5，别让 GPU 先累死
const COARSE = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
const dpr = () => (QUALITY === 'low' || SHOT ? 1 : Math.min(window.devicePixelRatio || 1, COARSE ? 1.5 : 2));

// 机位：略偏 3/4 侧，正好把星顶和地面粒子海都框进来
const CAM = vec3(params.get('cam'), [2.8, 3.95, 9.45]);
const LOOK = vec3(params.get('look'), [0, 3.32, 0]);
const NOFX = params.get('nofx') === '1';   // 调试：关掉氛围层看几何本体

// 错误兜底：截图脚本会回读 window.__lastError
window.addEventListener('error', (e) => { window.__lastError = String(e.message || e.error); });
window.addEventListener('unhandledrejection', (e) => { window.__lastError = String(e.reason); });

if (SHOT) document.body.classList.add('shot');

// ---------------------------------------------------------------------------
// 文案
// ---------------------------------------------------------------------------
(() => {
  const msg = (params.get('msg') || '').slice(0, 40).trim();
  const to = (params.get('to') || '').slice(0, 20).trim();
  const from = (params.get('from') || '').slice(0, 20).trim();
  const msgEl = document.getElementById('msg');
  const metaEl = document.getElementById('meta');

  if (msg) msgEl.textContent = msg;
  // 纯中文祝福语用正体，避免斜体拉丁字体错位
  if (/[\u4e00-\u9fa5]/.test(msgEl.textContent)) msgEl.classList.add('plain');

  const bits = [];
  if (to) bits.push(`To ${to}`);
  if (from) bits.push(`From ${from}`);
  metaEl.textContent = bits.join('  ·  ');
  metaEl.style.display = bits.length ? '' : 'none';
})();

// ---------------------------------------------------------------------------
// Renderer / Scene / Camera
// ---------------------------------------------------------------------------
const canvas = document.getElementById('scene');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    canvas, antialias: true, alpha: false, powerPreference: 'high-performance', stencil: false
  });
} catch (err) {
  const fatal = document.getElementById('fatal');
  fatal.style.display = 'flex';
  fatal.textContent = '这个浏览器没能启动 WebGL2，换 Chrome / Edge 再试。';
  throw err;
}

renderer.setPixelRatio(dpr());
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x000000, 1);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000000);

const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 220);
camera.position.set(CAM[0], CAM[1], CAM[2]);

// ---------------------------------------------------------------------------
// 环境反射贴图：程序化「黑屋里几盏暖光」，只用于金属高光，不当作背景
// ---------------------------------------------------------------------------
applyEnvironment(renderer, scene, { quality: QUALITY });

// ---------------------------------------------------------------------------
// 灯光：金黄主光 + 背后暖轮廓 + 星顶自上而下的点光
// ---------------------------------------------------------------------------
const key = new THREE.DirectionalLight(0xffd7a2, 2.35);
key.position.set(5.5, 9.5, 6.5);
scene.add(key);

const rim = new THREE.DirectionalLight(0xff9c46, 1.55);
rim.position.set(-7, 4.5, -6.5);
scene.add(rim);

const topLight = new THREE.PointLight(0xffe3b0, 46, 24, 2);
topLight.position.set(0, 6.5, 0);
scene.add(topLight);

const baseLight = new THREE.PointLight(0xff9d45, 14, 9, 2);
baseLight.position.set(0, 0.55, 0);
scene.add(baseLight);

scene.add(new THREE.HemisphereLight(0x2c1c0c, 0x000000, 0.55));

// ---------------------------------------------------------------------------
// 氛围：树后的暖雾 + 地面上的一圈光池（都是加法混合的假体积光）
// ---------------------------------------------------------------------------
const sprites = makeSprites();

const halo = new THREE.Sprite(new THREE.SpriteMaterial({
  map: sprites.glow, color: 0x4a2a0c, transparent: true, opacity: 0.24,
  blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false
}));
halo.position.set(0, 3.3, -7);
halo.scale.set(30, 24, 1);
halo.renderOrder = -1;
if (!NOFX) scene.add(halo);

// 地面暖光：两层径向渐变贴着地皮，让「金粉」读成一片被树照亮的地面，
// 而不是飘在黑里的散点。都是径向贴图 + 加法混合，不会出现地板边缘。
function groundPool(size, color, opacity) {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshBasicMaterial({
      map: sprites.glow, color, transparent: true, opacity,
      blending: THREE.AdditiveBlending, depthWrite: false
    })
  );
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.015;
  m.renderOrder = -1;
  return m;
}
if (!NOFX) {
  scene.add(groundPool(12, 0x8a5418, 0.26));   // 树根亮池
  scene.add(groundPool(30, 0x3a2408, 0.16));   // 远场底光，让地面往外慢慢淡进黑
}

// ---------------------------------------------------------------------------
// 模块装配：某个模块挂掉不影响其它模块
// ---------------------------------------------------------------------------
const rng = makeRNG(20251225);
const modules = [];
const stat = {};

function mount(name, factory) {
  try {
    const m = factory({ rng, sprites, quality: QUALITY });
    if (!m || !m.object3D) throw new Error(`${name}: 工厂没返回 object3D`);
    scene.add(m.object3D);
    modules.push({ name, ...m });
    stat[name] = true;
    return m;
  } catch (err) {
    stat[name] = String(err && err.message ? err.message : err);
    console.error(`[${name}] 装配失败:`, err);
    return null;
  }
}

const treeModule = mount('tree', createTree);
mount('ground', createGround);
mount('snow', createSnow);

// 点云着色器要按视口高度换算像素尺寸，装配完统一刷一次
function refreshPointScale() {
  const h = window.innerHeight * renderer.getPixelRatio();
  const scale = h / (2 * Math.tan((camera.fov * Math.PI) / 360));
  scene.traverse((o) => {
    const mat = o.material;
    if (!mat) return;
    const list = Array.isArray(mat) ? mat : [mat];
    for (const m of list) {
      if (m.userData && m.userData.isTwinklePoints && m.uniforms && m.uniforms.uScale) {
        m.uniforms.uScale.value = scale;
      }
    }
  });
}
refreshPointScale();

// ---------------------------------------------------------------------------
// 交互
// ---------------------------------------------------------------------------
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(LOOK[0], LOOK[1], LOOK[2]);
controls.enableDamping = true;
controls.dampingFactor = 0.055;
controls.enablePan = false;
controls.rotateSpeed = 0.62;
controls.zoomSpeed = 0.75;
controls.minDistance = 4.6;
controls.maxDistance = 21;
controls.minPolarAngle = 0.45;
controls.maxPolarAngle = Math.PI * 0.495;   // 不许钻到地面以下
controls.autoRotate = SPIN;
controls.autoRotateSpeed = 0.42;
controls.update();

// 竖屏（手机）时视口很窄，同样的竖直角会把树脚和标题挤在一起 —— 按宽高比把相机往后拉一点
const BASE_OFFSET = new THREE.Vector3(
  CAM[0] - LOOK[0], CAM[1] - LOOK[1], CAM[2] - LOOK[2]
);
let userMoved = false;
controls.addEventListener('start', () => { userMoved = true; });

function applyFraming() {
  if (userMoved) return;
  const k = Math.min(1.34, Math.max(1, 0.92 / camera.aspect));
  camera.position.copy(controls.target).addScaledVector(BASE_OFFSET, k);
  camera.lookAt(controls.target);
  controls.update();
}
applyFraming();

renderer.domElement.addEventListener('pointerdown', () => document.body.classList.add('dragging'));
window.addEventListener('pointerup', () => document.body.classList.remove('dragging'));

// ---------------------------------------------------------------------------
// 礼盒 + 贺卡：礼盒模块异步装载，缺文件也不会拖垮整页
// ---------------------------------------------------------------------------
const cardUI = createCardUI({
  onOpen: () => {
    controls.autoRotate = false;
    controls.enabled = false;
  },
  onClose: (card) => {
    controls.enabled = true;
    controls.autoRotate = SPIN;
    // 贺卡收起，礼盒跟着合上（下次还能再点开）
    if (card && gifts && typeof gifts.close === 'function') gifts.close(card.id);
  }
});

let gifts = null;
const activeCards = loadCards();

// 竖屏时横向视野只有十来度，礼盒摆在外圈会整个跑到画面外 —— 按宽高比把它们往中间收
const narrow = camera.aspect < 0.85;
const giftLayoutScale = Math.min(1, Math.max(0.36, camera.aspect / 1.25));
const giftCards = activeCards.map((c) => ({
  ...c,
  // y 要保留：有的盒子是叠在别的盒子上的
  position: [c.position[0] * giftLayoutScale, c.position[1] || 0, c.position[2] * giftLayoutScale],
  size: c.size * (narrow ? 0.86 : 1)
}));

const giftsReady = import('./gifts.js')
  .then(({ createGifts }) => {
    gifts = createGifts({ rng, sprites, quality: QUALITY, cards: giftCards });
    scene.add(gifts.object3D);
    modules.push({ name: 'gifts', update: (time, dt) => gifts.update(time, dt) });
    refreshPointScale();   // 礼盒里的粒子也走同一套 uScale
    stat.gifts = true;
    window.__gifts = gifts;   // 调试用
    // 调试：把每个礼盒的世界坐标投影成屏幕像素，方便脚本化点击验证
    window.__giftScreen = () => {
      const out = {};
      gifts.object3D.children.forEach((o) => {
        if (!o.name || !o.name.startsWith('gift:')) return;
        // 用包围盒中心，盒子大小差别很大，固定偏移会点到盒子外面
        const v = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());
        v.project(camera);
        out[o.name.slice(5)] = {
          x: Math.round(((v.x + 1) / 2) * window.innerWidth),
          y: Math.round(((1 - v.y) / 2) * window.innerHeight)
        };
      });
      return out;
    };
    return gifts;
  })
  .catch((err) => {
    stat.gifts = String((err && err.message) || err);
    console.warn('[gifts] 未装载:', err);
    return null;
  });

let cardTimer = 0;
function openCard(id) {
  const card = findCard(id, activeCards);
  if (!card || cardUI.isOpen()) return;
  if (gifts && typeof gifts.playOpen === 'function') gifts.playOpen(id);
  // 先让盒盖弹开 380ms 再上卡片，否则开盖动画会被弹窗盖住
  clearTimeout(cardTimer);
  cardTimer = setTimeout(() => {
    cardUI.open(card, activeCards.indexOf(card), activeCards.length);
  }, 380);
}
window.__openCard = openCard;

// ---------------------------------------------------------------------------
// 许愿星 + 灯带感应
// ---------------------------------------------------------------------------
// 点树不是去点真实几何（18 万点云没法拾取），而是拿一个和树形一致的隐形锥体做命中，
// 再把命中点吸附到该高度的真实树半径上 —— 星就正好挂在针叶表面上。
const wishCone = new THREE.Mesh(
  new THREE.ConeGeometry(1.95, 5.0, 24, 1, true),
  new THREE.MeshBasicMaterial({ visible: false })
);
wishCone.position.set(0, 3.25, 0);
wishCone.name = 'wish-hit';
scene.add(wishCone);

const wishes = createWishes({ sprites });
scene.add(wishes.object3D);
modules.push({ name: 'wishes', update: (time) => wishes.update(time) });

// 轻提示
const toastEl = document.getElementById('toast');
let toastTimer = 0;
function toast(text, ms = 2600) {
  if (!toastEl) return;
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
}

// 把愿望发回给树的主人：复制一句话 + 一个能看见这颗星的链接
async function shareWish(text) {
  const clean = (text || '').trim();
  if (!clean) return;
  const base = location.href.split('#')[0];
  const link = `${base}#wish=${encodeURIComponent(clean)}`;
  const body = `${clean}\n—— 我在圣诞树上挂了颗星，点开看：${link}`;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(body);
    } else {
      const ta = document.createElement('textarea');
      ta.value = body;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(`已复制，去发给${SITE.ownerName || '他'}吧`);
  } catch (err) {
    console.warn('[share] 复制失败', err);
    toast('复制失败，可以长按选中这颗星上的字');
  }
}

let pendingWishPoint = null;
const wishPanel = document.getElementById('wish-panel');
const wishUI = createWishUI({
  onSave(text) {
    if (!pendingWishPoint) return false;
    const rec = wishes.add(pendingWishPoint, text);
    pendingWishPoint = null;
    return !!rec;
  },
  onDelete(id) {
    wishes.remove(id);
  },
  onShare(text) {
    shareWish(text);
  }
});
wishPanel.addEventListener('wish-closed', () => {
  controls.enabled = true;
  controls.autoRotate = SPIN;
  pendingWishPoint = null;
});

function openWishCompose() {
  controls.enabled = false;
  controls.autoRotate = false;
  wishUI.compose();
}

function openWishView(rec) {
  controls.enabled = false;
  controls.autoRotate = false;
  const id = rec.userData ? rec.userData.wishId : rec.id;
  const text = rec.userData ? rec.userData.wishText : rec.text;
  wishUI.view({ id, text });
}

// 别人把链接发过来时，那句话会挂在树上一颗新星里
(function consumeIncomingWish() {
  const m = location.hash.match(/^#wish=(.+)$/);
  if (!m) return;
  let text = '';
  try { text = decodeURIComponent(m[1]); } catch { text = m[1]; }
  text = text.trim().slice(0, 40);
  if (!text) return;
  const rec = wishes.add(new THREE.Vector3(0.22, 4.02, 0.46), text);
  history.replaceState(null, '', location.pathname + location.search);
  if (!rec) return;
  setTimeout(() => {
    toast(SITE.ownerName ? `${SITE.ownerName}，有人给你留了一句话` : '有人给你留了一句话，点那颗星看看', 4200);
    setTimeout(() => {
      if (!wishUI.isOpen() && !cardUI.isOpen()) openWishView(rec);
    }, 1600);
  }, 900);
})();

// 调试/自检入口
window.__wishes = wishes;
window.__wishUI = wishUI;
// 调试：世界坐标 → 屏幕像素
window.__screenOf = (x, y, z) => {
  const v = new THREE.Vector3(x, y, z).project(camera);
  return {
    x: Math.round(((v.x + 1) / 2) * window.innerWidth),
    y: Math.round(((1 - v.y) / 2) * window.innerHeight)
  };
};

// 灯带感应：指针靠近树时，附近灯珠被点亮，离开后慢慢暗回去
const pulse = { amount: 0, target: 0, pos: new THREE.Vector3(0, 3, 0) };
window.__pulse = pulse;
let pulseTimer = 0;
// 触摸设备没有“移开”这个动作，点一下就亮一小会儿再自己灭
function flashPulse(point) {
  pulse.pos.copy(point);
  pulse.target = 1;
  clearTimeout(pulseTimer);
  pulseTimer = setTimeout(() => { pulse.target = 0; }, 900);
}
function setPulse(point) {
  if (point) {
    pulse.pos.copy(point);
    pulse.target = 1;
  } else {
    pulse.target = 0;
  }
}

// 把屏幕点吸附到真实树半径上
function snapToTree(point) {
  const y = point.y;
  const r = coneRadiusAt(y);
  const d = Math.hypot(point.x, point.z);
  if (!Number.isFinite(r) || r < 0.08) return null;
  const s = d > 1e-4 ? (r * 1.02) / d : 0;
  return new THREE.Vector3(d > 1e-4 ? point.x * s : r * 0.7, y, d > 1e-4 ? point.z * s : 0);
}

// --- 拾取 ---
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let hoverId = null;
let pointerDown = null;

function toNDC(e) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.x = ((e.clientX - r.left) / r.width) * 2 - 1;
  ndc.y = -((e.clientY - r.top) / r.height) * 2 + 1;
}

function pickGift() {
  if (!gifts || !gifts.pickables || !gifts.pickables.length) return null;
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObjects(gifts.pickables, true);
  for (const hit of hits) {
    let node = hit.object;
    while (node && !(node.userData && node.userData.giftId)) node = node.parent;
    if (node && node.userData.giftId) return node.userData.giftId;
  }
  return null;
}

function pickTree() {
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObject(wishCone, false)[0];
  if (!hit) return null;
  // 锥体只覆盖树冠，太靠下的点不算
  if (hit.point.y < 0.9) return null;
  return hit.point;
}

function pickWishStar() {
  const list = wishes.pickables();
  if (!list.length) return null;
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObjects(list, false)[0];
  return hit ? hit.object : null;
}

let hoverQueued = false;
renderer.domElement.addEventListener('pointermove', (e) => {
  if (cardUI.isOpen() || wishUI.isOpen() || hoverQueued) return;
  hoverQueued = true;
  toNDC(e);
  requestAnimationFrame(() => {
    hoverQueued = false;
    const id = pickGift();
    if (id !== hoverId) {
      hoverId = id;
      if (gifts && typeof gifts.setHover === 'function') gifts.setHover(id);
      document.body.classList.toggle('gift-hover', !!id);
    }
    // 悬停在礼盒上时不触发灯带感应，避免两套高亮打架
    setPulse(id ? null : pickTree());
  });
});

  renderer.domElement.addEventListener('pointerleave', () => {
  if (!hoverId) return;
  hoverId = null;
  if (gifts && typeof gifts.setHover === 'function') gifts.setHover(null);
  document.body.classList.remove('gift-hover');
  setPulse(null);
});

renderer.domElement.addEventListener('pointerdown', (e) => {
  pointerDown = { x: e.clientX, y: e.clientY, t: performance.now() };
});

renderer.domElement.addEventListener('pointerup', (e) => {
  if (!pointerDown) return;
  const dx = e.clientX - pointerDown.x;
  const dy = e.clientY - pointerDown.y;
  const held = performance.now() - pointerDown.t;
  pointerDown = null;
  // 拖动过、或者按住太久，都不算点击
  if (held > 600 || Math.hypot(dx, dy) > 6) return;
  if (cardUI.isOpen()) return;
  // 点场景任意处先收起许愿面板（不顺手再开一个新愿望）
  if (wishUI.isOpen()) {
    wishUI.close();
    return;
  }
  toNDC(e);
  const id = pickGift();
  if (id) {
    openCard(id);
    return;
  }
  const star = pickWishStar();
  if (star) {
    openWishView(star);
    return;
  }
  const treePoint = pickTree();
  if (treePoint) {
    flashPulse(treePoint);   // 点一下，附近灯珠亮一下（手机上尤其需要这个反馈）
    const snapped = snapToTree(treePoint);
    if (snapped) {
      pendingWishPoint = snapped;
      openWishCompose();
    }
  }
});

// 调试参数：?card=g3 直接开卡，?hover=g2 预置悬停
const AUTO_CARD = params.get('card');
const AUTO_HOVER = params.get('hover');
if (AUTO_CARD || AUTO_HOVER) {
  giftsReady.then((g) => {
    if (!g) return;
    if (AUTO_HOVER && g.setHover) g.setHover(AUTO_HOVER);
    if (AUTO_CARD) setTimeout(() => openCard(AUTO_CARD), 350);
  });
}

// ---------------------------------------------------------------------------
// 内容编辑器：改标题/正文/照片，存 localStorage；截图模式下不挂载
// ---------------------------------------------------------------------------
const EDIT = params.get('edit') === '1';
let editor = null;

if (!SHOT || EDIT) {
  import('./card-editor.js')
    .then(({ createCardEditor }) => {
      editor = createCardEditor({
        cards: activeCards,
        onChange(list) {
          // 先写存档，再替换内存里的内容（礼盒几何不动，只换卡面）
          const ok = saveCards(list);
          activeCards.length = 0;
          activeCards.push(...list);
          // 让面板重新读一遍内容，顺手清掉「未保存」小圆点
          if (editor && editor.refresh) editor.refresh(activeCards);
          if (!ok) {
            console.warn('[editor] 存档失败：图片可能超过浏览器 localStorage 限额');
          }
          return ok;
        },
        onPreview(id) {
          openCard(id);
        },
        onReset() {
          resetCards();
          const fresh = loadCards();
          activeCards.length = 0;
          activeCards.push(...fresh);
          if (editor && editor.refresh) editor.refresh(activeCards);
        }
      });
      window.__cardEditor = editor;
      if (EDIT) editor.open();
    })
    .catch((err) => {
      console.warn('[editor] 未装载:', err);
    });
}

// 键盘：E 开关编辑器（输入框里、贺卡打开时不抢键）
window.addEventListener('keydown', (e) => {
  if (e.key !== 'e' && e.key !== 'E') return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = (e.target && e.target.tagName) || '';
  if (/INPUT|TEXTAREA|SELECT/.test(tag) || cardUI.isOpen()) return;
  if (editor && editor.toggle) editor.toggle();
});

// 提示语淡出
const hint = document.getElementById('hint');
if (hint && COARSE) hint.textContent = '单指旋转 · 双指缩放 · 点礼盒开贺卡 · 点树挂星';
setTimeout(() => hint && hint.classList.add('gone'), 7000);

// ---------------------------------------------------------------------------
// 主循环
// ---------------------------------------------------------------------------
const clock = new THREE.Clock();
let t = WARP;
let frames = 0;

function updateAll(time, dt) {
  for (const m of modules) {
    try {
      if (typeof m.update === 'function') m.update(time, dt);
    } catch (err) {
      if (!stat[m.name + 'UpdateError']) {
        stat[m.name + 'UpdateError'] = String(err && err.message ? err.message : err);
        console.error(`[${m.name}] update 报错:`, err);
      }
    }
  }
}

function frame() {
  const dt = Math.min(clock.getDelta(), 0.05);
  t += dt;
  updateAll(t, dt);

  // 灯带感应：亮度向目标平滑靠拢，避免指针一动就跳
  pulse.amount += (pulse.target - pulse.amount) * Math.min(1, dt * 7);
  if (treeModule && treeModule.bulbMaterials) {
    for (const m of treeModule.bulbMaterials) {
      if (!m.uniforms || !m.uniforms.uPulseAmt) continue;
      m.uniforms.uPulseAmt.value = pulse.amount;
      m.uniforms.uPulseRadius.value = 1.15;
      m.uniforms.uPulsePos.value.copy(pulse.pos);
    }
  }

  controls.update();
  renderer.render(scene, camera);

  frames++;
  if (frames === 2) {
    window.__sceneInfo = {
      quality: QUALITY,
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      points: renderer.info.render.points,
      modules: stat
    };
  }
  requestAnimationFrame(frame);
}

// warp：把时间快进到稳定态（headless 里 rAF 不推进，第一帧就是最终画面）
if (WARP > 0) {
  for (let i = 0; i < 8; i++) updateAll(WARP - (8 - i) * 0.016, 0.016);
  controls.update();
}

requestAnimationFrame(frame);

// ---------------------------------------------------------------------------
// 尺寸变化
// ---------------------------------------------------------------------------
let resizeTimer = 0;
function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(dpr());
  renderer.setSize(w, h);
  refreshPointScale();
  applyFraming();
}
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(onResize, 120);
});

// 离线缓存：HTTPS（或本机）下注册 service worker，第一次打开后断网也能玩
if ('serviceWorker' in navigator && (location.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname))) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('[sw] 注册失败', err));
  });
}