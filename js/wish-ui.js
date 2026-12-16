// 许愿星的小面板：写一句 / 看一句
import { shareButtonLabel } from './site-config.js';

export function createWishUI({ onSave, onDelete, onShare } = {}) {
  const panel = document.getElementById('wish-panel');
  const input = document.getElementById('wish-input');
  const view = document.getElementById('wish-view');
  const saveBtn = document.getElementById('wish-save');
  const delBtn = document.getElementById('wish-delete');
  const cancelBtn = document.getElementById('wish-cancel');
  const eyebrow = document.getElementById('wish-eyebrow');
  const shareBtn = document.getElementById('wish-share');
  let currentText = '';

  let mode = 'compose';
  let currentId = null;
  let open = false;

  function compose() {
    mode = 'compose';
    currentId = null;
    eyebrow.textContent = '挂一颗星';
    view.textContent = '';
    view.style.display = 'none';
    input.style.display = '';
    input.value = '';
    saveBtn.style.display = '';
    delBtn.style.display = 'none';
    if (shareBtn) shareBtn.style.display = 'none';
    panel.classList.add('show');
    panel.setAttribute('aria-hidden', 'false');
    open = true;
    setTimeout(() => { try { input.focus({ preventScroll: true }); } catch { /* ignore */ } }, 60);
  }

  function viewWish(wish) {
    mode = 'view';
    currentId = wish.id;
    eyebrow.textContent = '这颗星上写着';
    view.textContent = wish.text;
    view.style.display = '';
    input.style.display = 'none';
    saveBtn.style.display = 'none';
    delBtn.style.display = '';
    currentText = wish.text || '';
    if (shareBtn) {
      shareBtn.style.display = '';
      shareBtn.textContent = shareButtonLabel();
    }
    panel.classList.add('show');
    panel.setAttribute('aria-hidden', 'false');
    open = true;
  }

  function close() {
    if (!open) return;
    open = false;
    panel.classList.remove('show');
    panel.setAttribute('aria-hidden', 'true');
    panel.dispatchEvent(new CustomEvent('wish-closed'));
  }

  function submit() {
    if (mode !== 'compose') return;
    const text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    if (onSave && onSave(text) === false) return;
    close();
  }

  saveBtn.addEventListener('click', submit);
  cancelBtn.addEventListener('click', close);
  if (shareBtn) {
    shareBtn.addEventListener('click', () => {
      if (onShare) onShare(currentText);
    });
  }
  delBtn.addEventListener('click', () => {
    if (onDelete && currentId != null) onDelete(currentId);
    close();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    e.stopPropagation();     // 别让页面的 E 键快捷方式抢走
  });
  // 手机上键盘弹起会挡住面板，聚焦后把它滚进可视区
  input.addEventListener('focus', () => {
    setTimeout(() => {
      try { panel.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* ignore */ }
    }, 250);
  });
  window.addEventListener('keydown', (e) => {
    if (open && e.key === 'Escape') close();
  });

  return { compose, view: viewWish, close, isOpen: () => open, mode: () => mode };
}
