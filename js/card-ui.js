// 贺卡弹层：纯 DOM，不碰 three
// 关掉的时候只是移除 .show，元素留着重开不用重建
import { drawCover } from './cards.js';

export function createCardUI({ onOpen, onClose } = {}) {
  const root = document.getElementById('card-overlay');
  const canvas = document.getElementById('card-canvas');
  const img = document.getElementById('card-img');
  const titleEl = document.getElementById('card-title');
  const textEl = document.getElementById('card-text');
  const eyebrowEl = document.getElementById('card-eyebrow');
  const closeBtn = document.getElementById('card-close');

  let open = false;
  let current = null;

  function renderCover(card) {
    // 有照片就显示照片，加载失败或不填就画一张程序化封面
    if (card.image) {
      img.hidden = false;
      canvas.hidden = true;
      img.onerror = () => {
        img.hidden = true;
        canvas.hidden = false;
        drawCover(canvas, card);
      };
      img.src = card.image;
    } else {
      img.hidden = true;
      canvas.hidden = false;
      drawCover(canvas, card);
    }
  }

  function show(card, index, total) {
    current = card;
    titleEl.textContent = card.title || '';
    textEl.textContent = card.text || '';
    textEl.style.display = card.text ? '' : 'none';
    eyebrowEl.textContent = `No.${String(index + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;
    root.style.setProperty('--accent', card.accent || '#ffd27a');
    renderCover(card);

    root.classList.add('show');
    root.setAttribute('aria-hidden', 'false');
    open = true;
    // 卡片入场后再给焦点，避免移动端键盘弹出
    setTimeout(() => { try { closeBtn.focus({ preventScroll: true }); } catch { /* 老浏览器 */ } }, 260);
    onOpen && onOpen(card);
  }

  function hide() {
    if (!open) return;
    open = false;
    root.classList.remove('show');
    root.setAttribute('aria-hidden', 'true');
    const card = current;
    current = null;
    onClose && onClose(card);
  }

  closeBtn.addEventListener('click', hide);
  root.addEventListener('click', (e) => {
    // 点卡片外面才算关闭
    if (e.target === root || e.target.classList.contains('card-scrim')) hide();
  });
  window.addEventListener('keydown', (e) => {
    if (open && (e.key === 'Escape' || e.key === 'Esc')) {
      e.preventDefault();
      hide();
    }
  });

  return {
    open: show,
    close: hide,
    isOpen: () => open
  };
}