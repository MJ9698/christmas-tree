// 礼盒内容编辑器 —— 纯 DOM 抽屉面板，不依赖 three、不依赖任何库
//
// 用法：
//   import { createCardEditor } from './card-editor.js';
//   const editor = createCardEditor({
//     cards,                      // 当前卡片数组（js/cards.js 的 CARDS 或本地存档合并后的）
//     onChange(list) {},          // 点「保存」，list 是完整新数组（只改 title/text/image，其余字段原样）
//     onPreview(id) {},           // 点「预览」，外层弹对应贺卡
//     onReset() {}                // 点「恢复默认」（二次确认后），外层清存档并刷新
//   });
//   editor.open(); editor.close(); editor.toggle(); editor.isOpen();
//   editor.refresh(cards);        // 外部数据变了（恢复默认等）时刷新面板
//
// 面板自己创建触发按钮与抽屉，append 到 document.body；宿主页面不用加标签。
// CSS 在 gold3d-editor.css；如果宿主没 <link>，模块会自己补一个（相对本文件位置）。
// 加 ?shot=1 时隐藏右下角触发按钮（给截图脚本用）。

const TITLE_MAX = 24;
const TEXT_MAX = 240;
const IMAGE_MAX_EDGE = 1280;
const IMAGE_QUALITY = 0.82;
const SAVE_FLASH_MS = 900;
const RESET_ARM_MS = 3600;
const MSG_MS = 2600;
const MSG_ERROR_MS = 5200;

let uid = 0;

function h(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function pickContent(card) {
  return {
    title: typeof card.title === 'string' ? card.title : '',
    text: typeof card.text === 'string' ? card.text : '',
    image: typeof card.image === 'string' ? card.image : ''
  };
}

function ensureStylesheet() {
  // 宿主可能已经 <link> 了；也可能只 import 了 JS，那就自己补一个
  const existing = document.querySelector('link[href*="gold3d-editor.css"]');
  if (existing) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('../gold3d-editor.css', import.meta.url).href;
  link.setAttribute('data-cde-style', '');
  document.head.appendChild(link);
}

// 读本地图片 → 等比缩到最长边 1280 → JPEG 0.82 的 dataURL
function compressImage(file) {
  return new Promise((resolve, reject) => {
    // 有些系统给的 type 是空的，交给解码环节兜底
    if (!file || (file.type && !file.type.startsWith('image/'))) {
      reject(new Error('这个文件不是图片'));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    let done = false;

    const finish = (err, value) => {
      if (done) return;
      done = true;
      URL.revokeObjectURL(url);
      if (err) reject(err);
      else resolve(value);
    };

    img.onload = () => {
      try {
        const nw = img.naturalWidth || img.width;
        const nh = img.naturalHeight || img.height;
        if (!nw || !nh) throw new Error('图片尺寸是 0');
        const scale = Math.min(1, IMAGE_MAX_EDGE / Math.max(nw, nh));
        const w = Math.max(1, Math.round(nw * scale));
        const h2 = Math.max(1, Math.round(nh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h2;
        const g = canvas.getContext('2d');
        if (!g) throw new Error('浏览器没给 canvas 上下文');
        // JPEG 没有透明通道，先铺一层卡片同族的深色底
        g.fillStyle = '#0a0805';
        g.fillRect(0, 0, w, h2);
        g.drawImage(img, 0, 0, w, h2);
        const dataUrl = canvas.toDataURL('image/jpeg', IMAGE_QUALITY);
        if (!dataUrl || dataUrl.length < 32) throw new Error('压缩结果为空');
        finish(null, dataUrl);
      } catch (err) {
        finish(err);
      }
    };
    img.onerror = () => finish(new Error('图片解码失败，换一张试试'));
    img.src = url;
  });
}

export function createCardEditor(options = {}) {
  ensureStylesheet();

  const onChange = typeof options.onChange === 'function' ? options.onChange : null;
  const onPreview = typeof options.onPreview === 'function' ? options.onPreview : null;
  const onReset = typeof options.onReset === 'function' ? options.onReset : null;
  const SHOT = new URLSearchParams(location.search).get('shot') === '1';

  // --- 状态 ---------------------------------------------------------------
  let base = [];                 // 宿主当前生效的卡片（保存后会换成新数组）
  let drafts = new Map();        // id -> { title, text, image }，正在编辑的内容
  let saved = new Map();         // id -> 最近一次保存/载入的内容，用来判断脏
  let order = [];                // id 列表，决定列表顺序
  let selectedId = null;
  let panelOpen = false;
  let msgTimer = 0;
  let flashTimer = 0;
  let resetArmed = false;
  let resetTimer = 0;

  const idPrefix = `cde-${++uid}`;
  const panelId = `${idPrefix}-panel`;
  const titleId = `${idPrefix}-title`;
  const textId = `${idPrefix}-text`;

  // --- DOM ----------------------------------------------------------------
  const root = h('div', 'cde-root');

  const trigger = h('button', 'cde-trigger');
  trigger.type = 'button';
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', panelId);
  trigger.setAttribute('aria-label', '打开礼盒内容编辑器');
  trigger.append(h('span', 'cde-trigger-ico', '✎'), h('span', 'cde-trigger-text', '礼盒内容'));
  if (SHOT) trigger.hidden = true;

  const panel = h('aside', 'cde-panel');
  panel.id = panelId;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'false');
  panel.setAttribute('aria-label', '礼盒内容编辑器');
  panel.setAttribute('aria-hidden', 'true');

  const head = h('header', 'cde-head');
  const headText = h('div', 'cde-head-text');
  headText.append(
    h('div', 'cde-eyebrow', 'GIFT CONTENT'),
    h('h2', 'cde-title', '礼盒内容'),
    h('div', 'cde-sub', '改完点保存 · Esc 关闭')
  );
  const closeBtn = h('button', 'cde-x', '✕');
  closeBtn.type = 'button';
  closeBtn.title = '关闭 (Esc)';
  closeBtn.setAttribute('aria-label', '关闭编辑器');
  head.append(headText, closeBtn);

  const scroll = h('div', 'cde-scroll');
  const listHead = h('div', 'cde-list-head');
  const listCount = h('span', 'cde-list-count', '共 0 个礼盒');
  listHead.append(listCount, h('span', 'cde-list-hint', '点选编辑'));

  const list = h('div', 'cde-list');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '礼盒列表');

  const formEmpty = h('div', 'cde-empty');
  formEmpty.append(
    h('div', 'cde-empty-mark', '◇'),
    h('div', 'cde-empty-text', '先在上面的列表里选一个礼盒')
  );

  const form = h('div', 'cde-form');
  form.hidden = true;

  // 标题
  const fTitle = h('div', 'cde-section');
  const titleLabel = h('label', 'cde-label');
  titleLabel.htmlFor = titleId;
  const titleCount = h('span', 'cde-count', `0/${TITLE_MAX}`);
  titleLabel.append(h('span', 'cde-label-text', '标题'), titleCount);
  const titleInput = h('input', 'cde-input cde-title-input');
  titleInput.id = titleId;
  titleInput.type = 'text';
  titleInput.maxLength = TITLE_MAX;
  titleInput.placeholder = '未命名';
  titleInput.autocomplete = 'off';
  titleInput.spellcheck = false;
  fTitle.append(titleLabel, titleInput);

  // 正文
  const fText = h('div', 'cde-section');
  const textLabel = h('label', 'cde-label');
  textLabel.htmlFor = textId;
  textLabel.append(h('span', 'cde-label-text', '正文'), h('span', 'cde-count', '支持换行'));
  const textWrap = h('div', 'cde-textwrap');
  const textInput = h('textarea', 'cde-textarea');
  textInput.id = textId;
  textInput.rows = 6;
  textInput.maxLength = TEXT_MAX;
  textInput.placeholder = '写点什么…';
  const textCount = h('span', 'cde-count cde-textcount', `0/${TEXT_MAX}`);
  textWrap.append(textInput, textCount);
  fText.append(textLabel, textWrap);

  // 照片
  const fPhoto = h('div', 'cde-section');
  const photoLabel = h('div', 'cde-label');
  photoLabel.append(h('span', 'cde-label-text', '照片'));
  const photoFrame = h('div', 'cde-photo-frame');
  const photoRow = h('div', 'cde-photo-btns');
  const photoInput = h('input', 'cde-file');
  photoInput.type = 'file';
  photoInput.accept = 'image/*';
  const removeBtn = h('button', 'cde-mini', '移除照片');
  removeBtn.type = 'button';
  photoRow.append(photoInput, removeBtn);
  const photoError = h('div', 'cde-error');
  photoError.hidden = true;
  photoError.setAttribute('role', 'alert');
  const photoNote = h('div', 'cde-note', '选图后自动压到最长边 1280px、JPEG 0.82，直接存在浏览器里。');
  fPhoto.append(photoLabel, photoFrame, photoRow, photoError, photoNote);

  // 只读信息
  const meta = h('div', 'cde-meta');
  const metaCells = {};
  for (const [key, label] of [['tint', '盒色'], ['size', '尺寸'], ['pos', '坐标']]) {
    const cell = h('div', 'cde-meta-cell');
    const dt = h('dt', 'cde-meta-key', label);
    const dd = h('dd', 'cde-meta-val', '—');
    cell.append(dt, dd);
    meta.append(cell);
    metaCells[key] = dd;
  }
  form.append(fTitle, fText, fPhoto, meta);

  scroll.append(listHead, list, formEmpty, form);

  // 底部操作
  const foot = h('footer', 'cde-foot');
  const msg = h('div', 'cde-msg');
  msg.setAttribute('aria-live', 'polite');
  const btns = h('div', 'cde-btns');
  const saveBtn = h('button', 'cde-btn cde-btn-save', '保存');
  saveBtn.type = 'button';
  const previewBtn = h('button', 'cde-btn', '预览');
  previewBtn.type = 'button';
  const exportBtn = h('button', 'cde-btn', '导出 JSON');
  exportBtn.type = 'button';
  const importBtn = h('button', 'cde-btn', '导入 JSON');
  importBtn.type = 'button';
  const resetBtn = h('button', 'cde-btn cde-btn-danger', '恢复默认');
  resetBtn.type = 'button';
  const importInput = h('input', 'cde-import-input');
  importInput.type = 'file';
  importInput.accept = 'application/json,.json';
  importInput.hidden = true;
  btns.append(saveBtn, previewBtn, exportBtn, importBtn, resetBtn);
  foot.append(msg, btns, importInput);

  panel.append(head, scroll, foot);
  root.append(trigger, panel);
  document.body.appendChild(root);

  // --- 小工具 -------------------------------------------------------------
  function cardFor(id) {
    return base.find((c) => c.id === id) || null;
  }

  function isDirty(id) {
    const d = drafts.get(id);
    const s = saved.get(id);
    if (!d || !s) return false;
    return d.title !== s.title || d.text !== s.text || d.image !== s.image;
  }

  function flashMsg(text, tone) {
    clearTimeout(msgTimer);
    msg.textContent = text || '';
    msg.className = 'cde-msg' + (tone ? ` is-${tone}` : '');
    if (!text) return;
    const life = tone === 'error' ? MSG_ERROR_MS : MSG_MS;
    msgTimer = setTimeout(() => {
      msg.textContent = '';
      msg.className = 'cde-msg';
    }, life);
  }

  function flashSaved() {
    clearTimeout(flashTimer);
    saveBtn.textContent = '已保存 ✓';
    saveBtn.classList.add('is-saved');
    flashTimer = setTimeout(() => {
      saveBtn.textContent = '保存';
      saveBtn.classList.remove('is-saved');
    }, SAVE_FLASH_MS);
  }

  function disarmReset() {
    resetArmed = false;
    clearTimeout(resetTimer);
    resetBtn.textContent = '恢复默认';
    resetBtn.classList.remove('is-armed');
  }

  function updateButtons() {
    saveBtn.disabled = order.length === 0;
    exportBtn.disabled = order.length === 0;
    previewBtn.disabled = !selectedId;
    const d = selectedId ? drafts.get(selectedId) : null;
    removeBtn.disabled = !(d && d.image);
  }

  // --- 照片缩略图 ---------------------------------------------------------
  function makeThumb(image) {
    const wrap = h('span', 'cde-thumb');
    if (image) {
      const img = h('img', 'cde-thumb-img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', () => {
        img.remove();
        wrap.classList.add('is-empty');
      });
      img.src = image;
      wrap.append(img);
    } else {
      wrap.classList.add('is-empty');
    }
    return wrap;
  }

  function setPhotoPreview(image) {
    photoFrame.textContent = '';
    if (!image) {
      photoFrame.append(h('span', 'cde-photo-empty', 'NO PHOTO'));
      return;
    }
    const img = h('img', 'cde-photo-img');
    img.alt = '照片预览';
    img.addEventListener('error', () => {
      photoFrame.textContent = '';
      photoFrame.append(h('span', 'cde-photo-empty', '照片加载失败，重新选一张'));
    });
    img.src = image;
    photoFrame.append(img);
  }

  // --- 列表 ---------------------------------------------------------------
  function updateListCount() {
    let dirty = 0;
    for (const id of order) if (isDirty(id)) dirty++;
    listCount.textContent = `共 ${order.length} 个礼盒` + (dirty ? ` · ${dirty} 处未保存` : '');
  }

  function renderList() {
    list.textContent = '';
    for (let i = 0; i < order.length; i++) {
      const id = order[i];
      const d = drafts.get(id);
      if (!d) continue;
      const untitled = !d.title.trim();

      const row = h('div', 'cde-row');
      row.dataset.id = id;
      row.tabIndex = 0;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', id === selectedId ? 'true' : 'false');
      if (id === selectedId) row.classList.add('is-active');
      if (isDirty(id)) row.classList.add('is-dirty');

      const rowTitle = h('span', 'cde-row-title' + (untitled ? ' is-untitled' : ''), untitled ? '未命名' : d.title);
      const dot = h('span', 'cde-dot');
      dot.title = '有未保存的修改';
      dot.setAttribute('aria-hidden', 'true');

      row.append(
        h('span', 'cde-row-num', `No.${pad2(i + 1)}`),
        rowTitle,
        dot,
        makeThumb(d.image)
      );

      row.addEventListener('click', () => select(id));
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          select(id);
        }
      });

      list.append(row);
    }
    updateListCount();
  }

  function refreshRow(id, updateThumb) {
    const row = Array.from(list.children).find((r) => r.dataset.id === id);
    if (!row) return;
    const d = drafts.get(id);
    if (!d) return;
    const untitled = !d.title.trim();
    const rowTitle = row.querySelector('.cde-row-title');
    rowTitle.textContent = untitled ? '未命名' : d.title;
    rowTitle.classList.toggle('is-untitled', untitled);
    if (updateThumb) {
      const oldThumb = row.querySelector('.cde-thumb');
      if (oldThumb) oldThumb.replaceWith(makeThumb(d.image));
    }
    row.classList.toggle('is-dirty', isDirty(id));
    updateListCount();
  }

  // --- 表单 ---------------------------------------------------------------
  function fillMeta(card) {
    if (!card) {
      metaCells.tint.textContent = '—';
      metaCells.size.textContent = '—';
      metaCells.pos.textContent = '—';
      return;
    }
    const gold = card.tint === 'gold';
    metaCells.tint.textContent = '';
    const sw = h('i', 'cde-swatch');
    sw.style.background = gold
      ? 'linear-gradient(160deg, #fff0c4, #c99433 60%, #7d5415)'
      : 'linear-gradient(160deg, #e05548, #8f1a20 60%, #4d0b0f)';
    metaCells.tint.append(sw, document.createTextNode(gold ? '金盒' : '红盒'));

    const size = Number(card.size);
    metaCells.size.textContent = Number.isFinite(size) ? size.toFixed(2) : '—';

    const p = Array.isArray(card.position) ? card.position : [];
    metaCells.pos.textContent = p.length >= 3
      ? p.slice(0, 3).map((n) => (Number.isFinite(Number(n)) ? Number(n).toFixed(2) : '—')).join(', ')
      : '—';
  }

  function renderForm() {
    const d = selectedId ? drafts.get(selectedId) : null;
    const card = selectedId ? cardFor(selectedId) : null;
    if (!d || !card) {
      form.hidden = true;
      formEmpty.hidden = false;
      updateButtons();
      return;
    }
    form.hidden = false;
    formEmpty.hidden = true;

    if (titleInput.value !== d.title) titleInput.value = d.title;
    if (textInput.value !== d.text) textInput.value = d.text;
    titleCount.textContent = `${d.title.length}/${TITLE_MAX}`;
    textCount.textContent = `${d.text.length}/${TEXT_MAX}`;
    setPhotoPreview(d.image);
    removeBtn.disabled = !d.image;
    photoError.hidden = true;
    photoError.textContent = '';
    fillMeta(card);
    updateButtons();
  }

  function select(id) {
    if (!drafts.has(id)) return;
    selectedId = id;
    for (const row of list.children) {
      const active = row.dataset.id === id;
      row.classList.toggle('is-active', active);
      row.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    renderForm();
  }

  function updateDirtyMark(id) {
    refreshRow(id);
  }

  // --- 读入 / 保存 --------------------------------------------------------
  function seed(cards) {
    base = cards.slice();
    drafts = new Map();
    saved = new Map();
    order = [];
    for (const card of base) {
      if (!card || typeof card.id !== 'string' || drafts.has(card.id)) continue;
      const content = pickContent(card);
      drafts.set(card.id, { ...content });
      saved.set(card.id, { ...content });
      order.push(card.id);
    }
  }

  function renderAll() {
    renderList();
    renderForm();
    updateButtons();
  }

  function doSave() {
    if (!order.length) return;
    const newList = base.map((card) => {
      const d = drafts.get(card.id);
      if (!d) return { ...card };
      return { ...card, title: d.title, text: d.text, image: d.image };
    });
    if (onChange) {
      try {
        onChange(newList);
      } catch (err) {
        console.warn('[card-editor] onChange 回调报错', err);
        flashMsg('保存失败，外层回调报错', 'error');
        return;
      }
    }
    base = newList;
    for (const card of base) {
      const d = drafts.get(card.id);
      if (d) saved.set(card.id, { ...d });
    }
    for (const row of list.children) row.classList.remove('is-dirty');
    updateListCount();
    flashSaved();
    flashMsg('已保存');
  }

  function doExport() {
    if (!order.length) {
      flashMsg('没有可导出的礼盒', 'error');
      return;
    }
    const data = base.map((card) => {
      const d = drafts.get(card.id) || pickContent(card);
      return { id: card.id, title: d.title, text: d.text, image: d.image };
    });
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'cards-content.json';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    flashMsg('已导出 cards-content.json', 'ok');
  }

  function applyImport(raw) {
    const entries = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.cards) ? raw.cards : null);
    if (!entries) throw new Error('JSON 里没有 cards 数组');
    let matched = 0;
    for (const item of entries) {
      if (!item || typeof item.id !== 'string') continue;
      const d = drafts.get(item.id);
      if (!d) continue;
      if (typeof item.title === 'string') d.title = item.title.slice(0, TITLE_MAX);
      if (typeof item.text === 'string') d.text = item.text.slice(0, TEXT_MAX);
      if (typeof item.image === 'string') d.image = item.image;
      else if (item.image === null) d.image = '';
      matched++;
      refreshRow(item.id, true);
    }
    if (!matched) throw new Error('没有匹配到任何礼盒 id');
    if (selectedId) renderForm();
    flashMsg(`已导入 ${matched} 条，记得点保存`, 'ok');
  }

  function doReset() {
    if (!onReset) {
      console.warn('[card-editor] 没有提供 onReset 回调');
      flashMsg('外层没有接 onReset', 'error');
      disarmReset();
      return;
    }
    try {
      onReset();
      flashMsg('已恢复默认');
    } catch (err) {
      console.warn('[card-editor] onReset 回调报错', err);
      flashMsg('恢复默认失败，外层回调报错', 'error');
    }
  }

  // --- 面板开关 -----------------------------------------------------------
  function open() {
    if (panelOpen) return;
    panelOpen = true;
    root.classList.add('is-open');
    panel.setAttribute('aria-hidden', 'false');
    trigger.setAttribute('aria-expanded', 'true');
    const active = list.querySelector('.cde-row.is-active');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' });
    }
  }

  function close() {
    if (!panelOpen) return;
    if (document.activeElement && panel.contains(document.activeElement)) {
      try { document.activeElement.blur(); } catch { /* 忽略 */ }
    }
    panelOpen = false;
    root.classList.remove('is-open');
    panel.setAttribute('aria-hidden', 'true');
    trigger.setAttribute('aria-expanded', 'false');
    disarmReset();
  }

  function toggle() {
    if (panelOpen) close();
    else open();
  }

  function refresh(cards) {
    if (!Array.isArray(cards)) return;
    seed(cards);
    if (!drafts.has(selectedId)) selectedId = order[0] || null;
    renderAll();
  }

  // --- 事件 ---------------------------------------------------------------
  trigger.addEventListener('click', open);
  closeBtn.addEventListener('click', close);

  titleInput.addEventListener('input', () => {
    const d = selectedId ? drafts.get(selectedId) : null;
    if (!d) return;
    d.title = titleInput.value.slice(0, TITLE_MAX);
    if (titleInput.value !== d.title) titleInput.value = d.title;
    titleCount.textContent = `${d.title.length}/${TITLE_MAX}`;
    updateDirtyMark(selectedId);
  });

  textInput.addEventListener('input', () => {
    const d = selectedId ? drafts.get(selectedId) : null;
    if (!d) return;
    d.text = textInput.value.slice(0, TEXT_MAX);
    if (textInput.value !== d.text) textInput.value = d.text;
    textCount.textContent = `${d.text.length}/${TEXT_MAX}`;
    updateDirtyMark(selectedId);
  });

  photoInput.addEventListener('change', async () => {
    const file = photoInput.files && photoInput.files[0];
    photoInput.value = '';
    if (!file || !selectedId) return;
    const id = selectedId;
    photoError.hidden = true;
    photoError.textContent = '';
    try {
      const dataUrl = await compressImage(file);
      const d = drafts.get(id);
      if (!d) return;
      d.image = dataUrl;
      if (selectedId === id) {
        setPhotoPreview(dataUrl);
        removeBtn.disabled = false;
      }
      refreshRow(id, true);
      flashMsg('照片已压好，点保存生效', 'ok');
    } catch (err) {
      console.warn('[card-editor] 照片读取失败', err);
      if (selectedId === id) {
        photoError.textContent = '照片读取失败：' + (err && err.message ? err.message : '未知错误');
        photoError.hidden = false;
      }
    }
  });

  removeBtn.addEventListener('click', () => {
    const d = selectedId ? drafts.get(selectedId) : null;
    if (!d || !d.image) return;
    d.image = '';
    setPhotoPreview('');
    removeBtn.disabled = true;
    refreshRow(selectedId, true);
    flashMsg('照片已移除，记得保存');
  });

  saveBtn.addEventListener('click', doSave);
  previewBtn.addEventListener('click', () => {
    if (!selectedId) return;
    if (!onPreview) {
      console.warn('[card-editor] 没有提供 onPreview 回调');
      return;
    }
    onPreview(selectedId);
  });

  exportBtn.addEventListener('click', doExport);

  importBtn.addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', () => {
    const file = importInput.files && importInput.files[0];
    importInput.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => flashMsg('导入失败：文件读不出来', 'error');
    reader.onload = () => {
      try {
        applyImport(JSON.parse(String(reader.result || '')));
      } catch (err) {
        console.warn('[card-editor] 导入失败', err);
        flashMsg('导入失败：' + (err && err.message ? err.message : 'JSON 格式不对'), 'error');
      }
    };
    reader.readAsText(file);
  });

  resetBtn.addEventListener('click', () => {
    if (!resetArmed) {
      resetArmed = true;
      resetBtn.textContent = '再点一次确认';
      resetBtn.classList.add('is-armed');
      clearTimeout(resetTimer);
      resetTimer = setTimeout(disarmReset, RESET_ARM_MS);
      flashMsg('会清空本地存档，恢复默认内容', 'warn');
      return;
    }
    disarmReset();
    doReset();
  });

  // 面板打开时才接管键盘；capture + 阻止冒泡，避免误触页面其它快捷键
  window.addEventListener('keydown', (e) => {
    if (!panelOpen || e.isComposing) return;
    if (e.key === 'Escape' || e.key === 'Esc') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      e.stopPropagation();
      doSave();
    }
  }, true);

  // --- 初始化 -------------------------------------------------------------
  refresh(options.cards);

  return {
    open,
    close,
    toggle,
    isOpen: () => panelOpen,
    refresh
  };
}
