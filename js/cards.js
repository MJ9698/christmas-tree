// 贺卡内容 —— 想换文案/照片只改这一个文件（或者在页面右下角「✎ 礼盒内容」里直接改）
//
// 每个礼盒对应一张卡：
//   id        礼盒与卡片的唯一标识（gifts.js 用它给 mesh 打 userData.giftId）
//   title     卡片标题
//   text      正文，可以用 \n 换行
//   image     照片路径（相对 gold3d.html），例如 'cards/01.jpg'；留 null 就画一张金色封面
//   position  礼盒在世界坐标里的位置（地面 y=0），树在原点
//   rotate    礼盒绕 Y 轴的朝向（弧度）
//   size      礼盒边长（世界单位，0.42~0.66 比较合适）
//   tint      'red'（深红盒金缎带）或 'gold'（金盒深红缎带）
//   accent    卡片强调色
//
// 浏览器里的编辑结果存在 localStorage（键 xmas-cards-v1），只覆盖 title/text/image 三项；
// 上面的 DEFAULT_CARDS 永远是出厂值，点编辑器里的「恢复默认」就是清掉本地覆盖。
import { makeRNG } from './core.js';

export const DEFAULT_CARDS = [
  // ---- 堆 A：左下（大盒打底，小盒叠在上面） ----
  {id: 'g1',title: '给你',text: '这棵树是黑的底、金的粒子，一层层长出来的。\n你点开了第一个盒子，说明你愿意在这儿停一下。',image: 'cards/01.jpg',position: [-2.85,0,0.5],rotate: 0.42,size: 0.72,tint: 'red',accent: '#ffc46b'},
  {id: 'g2',title: '今年做成的那些事',text: '从一堆散点，到看得见枝条下垂、灯带绕身、星星在呼吸。\n中途推倒重来过两版，值得。',image: 'cards/02.jpg',position: [-2.13,0,0.8],rotate: 0.42,size: 0.46,tint: 'gold',accent: '#ffe0a3'},
  {id: 'g3',title: '这里本来该有张照片',text: '现在还空着。\n把你的照片丢进 cards/ 文件夹，命名 03.jpg；或者在编辑器里直接传一张图。',image: 'cards/03.jpg',position: [-2.55,0,1.36],rotate: 0.42,size: 0.34,tint: 'red',accent: '#ffb47a'},
  {id: 'g4',title: '明年',text: '这一格我故意没写。\n留白的东西，才有位置放明年的打算。',image: 'cards/04.jpg',position: [-2.85,0.623,0.5],rotate: 0.42,size: 0.26,tint: 'gold',accent: '#f7d38a'},
  // ---- 堆 B：右下（同样一只大盒 + 一只叠上去的） ----
  {id: 'g5',title: '彩蛋',text: '你找到这一堆了？\n关掉这一页，把树转一圈，另一侧还有两堆。',image: 'cards/05.jpg',position: [3.15,0,-0.9],rotate: -0.46,size: 0.66,tint: 'gold',accent: '#ffcf7d'},
  {id: 'g6',title: '凌晨三点的那种调试',text: '所有「看起来快好了」的时刻，都在这个点。\n如果你也干这行，这句你懂的。',image: null,position: [2.43,0,-0.64],rotate: -0.46,size: 0.44,tint: 'red',accent: '#ffd9a0'},
  {id: 'g7',title: '一个没舍得删的版本',text: '在这棵树之前，有一版糊得像棉花的。\n没删，留在 ref/ 里当反面教材。',image: null,position: [2.87,0,-0.18],rotate: -0.46,size: 0.32,tint: 'gold',accent: '#ffc07a'},
  {id: 'g8',title: '如果今年过得不容易',text: '那就先把这一页关掉，去喝口热的。\n树在这儿，不会跑。',image: null,position: [3.15,0.572,-0.9],rotate: -0.46,size: 0.24,tint: 'red',accent: '#ffe6b8'},
  // ---- 堆 C：左后（三只挤在一起） ----
  {id: 'g9',title: '给你的下一棵树',text: '这个盒子先空着。\n等你下次说「我又有个想法」的时候，它就有内容了。',image: null,position: [-2.95,0,-1.75],rotate: 0.32,size: 0.58,tint: 'red',accent: '#ffbe8a'},
  {id: 'g10',title: '小声说一句',text: '点开这么多盒子的人不多。\n所以这句只写给走到这里的人：圣诞快乐。',image: null,position: [-2.31,0,-1.65],rotate: 0.32,size: 0.42,tint: 'gold',accent: '#fff0cf'},
  {id: 'g11',title: '写字的人',text: '这些字是我写的，盒子是你点的。\n剩下那些空着的位置，等你来填。',image: null,position: [-3.59,0,-1.65],rotate: 0.32,size: 0.32,tint: 'gold',accent: '#ffe2b4'},
  // ---- 堆 D：右后（三只小盒） ----
  {id: 'g12',title: '留了一格',text: '这一格我没写，因为还没发生。\n明年你会往里放什么？',image: null,position: [1.9,0,-2.6],rotate: -0.3,size: 0.54,tint: 'gold',accent: '#ffd9a0'},
  {id: 'g13',title: '小声的约定',text: '明年这会儿，再做一棵。\n比这棵好，或者干脆推倒重来。',image: null,position: [1.26,0,-2.72],rotate: -0.3,size: 0.38,tint: 'red',accent: '#ffc7a0'},
  {id: 'g14',title: '十四个都点完的人',text: '写到这儿我词穷了。\n圣诞快乐，明年见。',image: null,position: [2.46,0,-2.4],rotate: -0.3,size: 0.3,tint: 'red',accent: '#fff0cf'}
];

// 兼容旧名字：外部还有地方 import { CARDS }
export const CARDS = DEFAULT_CARDS;

const STORAGE_KEY = 'xmas-cards-v1';
const CONTENT_FIELDS = ['title', 'text', 'image'];

// 合并本地存档：只覆盖内容字段，几何（位置/尺寸/配色）永远以代码里的为准
function mergeWithDefaults(saved) {
  if (!Array.isArray(saved)) return DEFAULT_CARDS.map((c) => ({ ...c }));
  return DEFAULT_CARDS.map((base) => {
    const hit = saved.find((s) => s && s.id === base.id);
    if (!hit) return { ...base };
    const merged = { ...base };
    for (const key of CONTENT_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(hit, key)) merged[key] = hit[key];
    }
    return merged;
  });
}

export function loadCards() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_CARDS.map((c) => ({ ...c }));
    return mergeWithDefaults(JSON.parse(raw));
  } catch (err) {
    console.warn('[cards] 本地存档读取失败，用默认内容', err);
    return DEFAULT_CARDS.map((c) => ({ ...c }));
  }
}

// 返回 false 表示没存上（多半是 localStorage 配额满了，照片太大）
export function saveCards(list) {
  try {
    const payload = list.map((c) => {
      const item = { id: c.id };
      for (const key of CONTENT_FIELDS) item[key] = c[key] ?? null;
      return item;
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch (err) {
    console.warn('[cards] 本地存档写入失败（可能是图片太大）', err);
    return false;
  }
}

export function resetCards() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (err) {
    console.warn('[cards] 清除本地存档失败', err);
  }
}

export function findCard(id, list = DEFAULT_CARDS) {
  return list.find((c) => c.id === id) || null;
}

// 没有照片时，程序化画一张封面：暗金渐变 + 虚焦金点 + 一道弧线 + 小星
export function drawCover(canvas, card) {
  const W = (canvas.width = 880);
  const H = (canvas.height = 560);
  const g = canvas.getContext('2d');
  const rng = makeRNG([...card.id].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0);

  const base = g.createRadialGradient(W * 0.52, H * 0.42, 0, W * 0.5, H * 0.5, W * 0.72);
  base.addColorStop(0, '#3a2410');
  base.addColorStop(0.45, '#1a1008');
  base.addColorStop(1, '#050303');
  g.fillStyle = base;
  g.fillRect(0, 0, W, H);

  for (let i = 0; i < 90; i++) {
    const x = rng() * W;
    const y = rng() * H;
    const r = 2 + Math.pow(rng(), 2) * 26;
    const d = Math.hypot((x - W / 2) / W, (y - H / 2) / H);
    const a = (0.05 + rng() * 0.4) * Math.max(0, 1 - d * 1.5);
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(255, 226, 168, ${a})`);
    grad.addColorStop(0.6, `rgba(210, 150, 60, ${a * 0.45})`);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }

  g.save();
  g.strokeStyle = 'rgba(255, 205, 130, 0.30)';
  g.lineWidth = 1.4;
  g.beginPath();
  g.arc(W * 0.5, H * 1.06, W * 0.46, Math.PI * 1.16, Math.PI * 1.86);
  g.stroke();
  g.restore();

  const sx = W * 0.5;
  const sy = H * 0.30;
  const R = 26;
  const r2 = 10;
  g.save();
  g.translate(sx, sy);
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const ang = (Math.PI / 5) * i - Math.PI / 2;
    const rad = i % 2 === 0 ? R : r2;
    if (i === 0) g.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
    else g.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
  }
  g.closePath();
  const starGrad = g.createRadialGradient(0, 0, 0, 0, 0, R);
  starGrad.addColorStop(0, 'rgba(255, 250, 232, 0.95)');
  starGrad.addColorStop(0.6, 'rgba(255, 214, 150, 0.55)');
  starGrad.addColorStop(1, 'rgba(255, 190, 110, 0)');
  g.fillStyle = starGrad;
  g.fill();
  g.restore();

  const vig = g.createRadialGradient(W / 2, H / 2, W * 0.28, W / 2, H / 2, W * 0.62);
  vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
  vig.addColorStop(1, 'rgba(0, 0, 0, 0.85)');
  g.fillStyle = vig;
  g.fillRect(0, 0, W, H);
}