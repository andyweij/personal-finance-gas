import { THEME_PACKS, type ThemePack } from './themePackLogic';

const chenAvatar = '/pet/chen/lock-avatar.webp';
const shield = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
const flyingSword = '<path d="M12 1l2 7v10h-4V8zM6 18h12m-6 0v5"/>';
const pinShapes = {
  pug: '<ellipse cx="12" cy="16" rx="5.5" ry="3.5"/><circle cx="5" cy="11" r="1.6"/><circle cx="9" cy="7" r="1.6"/><circle cx="15" cy="7" r="1.6"/><circle cx="19" cy="11" r="1.6"/>',
  shiba: '<path d="M12 4c3-4 7 0 6 4 5-1 6 5 2 7 2 4-3 7-6 4-2 5-8 3-8-1-5-1-6-6-2-8-1-4 4-7 8-6z"/>',
  chen: '<path fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM9 9h6v6H9z"/>',
} as const;

export function renderGuardian(slot: HTMLElement, pack: ThemePack): void {
  if (slot.dataset.guardian === pack) return;
  slot.dataset.guardian = pack;
  if (pack === 'classic') {
    slot.innerHTML = shield;
    return;
  }
  if (pack === 'chen') {
    slot.innerHTML = `<span class="guardian-seal" aria-hidden="true">安</span>
      <svg class="guardian-sword first" viewBox="0 0 24 24" aria-hidden="true">${flyingSword}</svg>
      <svg class="guardian-sword second" viewBox="0 0 24 24" aria-hidden="true">${flyingSword}</svg>`;
    const avatar = slot.ownerDocument.createElement('img');
    avatar.alt = '陳平安';
    avatar.addEventListener('load', () => {
      if (slot.dataset.guardian !== 'chen' || slot.querySelector('img')) return;
      slot.appendChild(avatar);
    });
    avatar.src = chenAvatar;
    return;
  }
  const pug = pack === 'pug';
  slot.innerHTML = `<svg class="guardian-dog" viewBox="0 0 80 80" role="img" aria-label="${pug ? '小平安' : '栗栗'}">
    <path class="guardian-ears" fill="${pug ? '#654234' : '#C26347'}" d="${pug ? 'M22 19Q8 12 7 42l13 5 8-22m30-6q14-7 15 23l-13 5-8-22' : 'M20 37 14 10q0-6 5-3l19 17m22 13 6-27q0-6-5-3L42 24'}"/>
    <path fill="${pug ? '#DDAB79' : '#E99861'}" d="M14 43c0-33 52-33 52 0 0 31-52 33-52 0Z"/>
    <path fill="${pug ? '#856355' : '#FFF0DB'}" d="M20 45q9-6 20 4 11-10 20-4c8 21-48 24-40 0Z"/>
    <path fill="#31252A" d="M35 45q5-3 10 0l-5 5z"/>
    <path class="guardian-calm" d="M28 39h1m22 0h1M34 54q6 6 12 0"/>
    <path class="guardian-upset" d="${pug ? 'm26 40 5-3m18 0 5 3m-21 17q7-8 14 0' : 'm25 36 6 4m18 0 6-4m-20 19h10'}"/>
  </svg>`;
}

export function renderThemedPinDots(box: HTMLElement, pack: ThemePack, entered: number): void {
  const count = Math.max(4, entered);
  if (pack === 'classic') {
    box.innerHTML = '';
    for (let i = 0; i < count; i++) {
      const dot = document.createElement('span');
      dot.className = 'pin-dot' + (i < entered ? ' filled' : '');
      box.appendChild(dot);
    }
    if (box.dataset) delete box.dataset.pinPack;
    return;
  }
  if (box.dataset.pinPack !== pack) {
    box.dataset.pinPack = pack;
    box.replaceChildren();
  }
  while (box.children.length > count) box.lastElementChild?.remove();
  while (box.children.length < count) {
    const dot = box.ownerDocument.createElement('span');
    dot.className = 'pin-dot pin-dot-shaped';
    dot.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${pinShapes[pack]}</svg>`;
    box.appendChild(dot);
  }
  for (const [index, dot] of Array.from(box.children).entries()) dot.classList.toggle('filled', index < entered);
}

export function renderLockTheme(doc: Document, pack: ThemePack): void {
  const slot = doc.getElementById('lockGuardianSlot');
  const title = doc.getElementById('lockTitle');
  if (slot) renderGuardian(slot, pack);
  if (title) title.textContent = THEME_PACKS[pack].title;
}

// Warm the optional image only on devices using this theme, including after a new SW takes control.
export function warmLockAvatar(pack: ThemePack): void {
  if (pack !== 'chen') return;
  const image = new Image();
  image.src = chenAvatar;
}
