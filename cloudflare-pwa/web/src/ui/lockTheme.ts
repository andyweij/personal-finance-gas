import { THEME_PACKS, type ThemePack } from './themePackLogic';

const chenAvatar = '/pet/chen/lock-avatar.webp';
const lockBadge = `<svg class="guardian-classic" viewBox="0 0 80 80" fill="none" aria-hidden="true">
  <rect x="12" y="12" width="56" height="56" rx="18" fill="var(--primary-soft)" stroke="currentColor" stroke-width="2"/>
  <rect x="25" y="36" width="30" height="22" rx="5" fill="currentColor"/>
  <path d="M31 36V29a9 9 0 0 1 18 0v7" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"/>
  <circle cx="40" cy="47" r="3" fill="var(--surface)"/>
</svg>`;

const dogPortraits = {
  pug: `<svg class="guardian-dog" role="img" aria-label="小平安" viewBox="0 0 96 96" fill="none">
    <circle cx="48" cy="50" r="38" fill="#F5DEC3" stroke="#8C5832" stroke-width="2.5"/>
    <path d="M16 36 C10 22, 26 16, 33 26 C26 32, 21 38, 18 44 Z" fill="#4A3222" stroke="#362216" stroke-width="2"/>
    <path d="M80 36 C86 22, 70 16, 63 26 C70 32, 75 38, 78 44 Z" fill="#4A3222" stroke="#362216" stroke-width="2"/>
    <ellipse cx="48" cy="52" rx="27" ry="24" fill="#E8C396" stroke="#5C3D28" stroke-width="2.4"/>
    <path d="M40 35 Q48 39 56 35" stroke="#8C5832" stroke-width="2" stroke-linecap="round"/>
    <ellipse cx="48" cy="58" rx="13" ry="10" fill="#4A3222"/>
    <ellipse cx="48" cy="54" rx="4" ry="2.6" fill="#1F140E"/>
    <g class="guardian-calm">
      <path d="M43 59 Q48 64 53 59" stroke="#FDEEE0" stroke-width="2" stroke-linecap="round"/>
      <ellipse cx="48" cy="63" rx="3.2" ry="3.8" fill="#F28B96"/>
    </g>
    <g class="guardian-upset">
      <path d="M43 62 Q48 58 53 62" stroke="#FDEEE0" stroke-width="2" stroke-linecap="round"/>
    </g>
    <circle cx="35" cy="48" r="5" fill="#2B1B12"/>
    <circle cx="33.5" cy="46.5" r="1.8" fill="#FFF"/>
    <circle cx="61" cy="48" r="5" fill="#2B1B12"/>
    <circle cx="59.5" cy="46.5" r="1.8" fill="#FFF"/>
    <circle cx="72" cy="72" r="12" fill="#FFF8F0" stroke="#C87A41" stroke-width="2"/>
    <circle cx="72" cy="74" r="4" fill="#C87A41"/>
    <circle cx="67.5" cy="68.5" r="2" fill="#C87A41"/>
    <circle cx="72" cy="67" r="2" fill="#C87A41"/>
    <circle cx="76.5" cy="68.5" r="2" fill="#C87A41"/>
  </svg>`,
  shiba: `<svg class="guardian-dog" role="img" aria-label="栗栗" viewBox="0 0 96 96" fill="none">
    <circle cx="48" cy="50" r="38" fill="#FFE4EC" stroke="#E05A7A" stroke-width="2.2"/>
    <path d="M23 40 L18 17 L38 28 Z" fill="#E68A3E" stroke="#6E3818" stroke-width="2.3" stroke-linejoin="round"/>
    <path d="M24 36 L21 22 L34 29 Z" fill="#FFF5EB"/>
    <path d="M73 40 L78 17 L58 28 Z" fill="#E68A3E" stroke="#6E3818" stroke-width="2.3" stroke-linejoin="round"/>
    <path d="M72 36 L75 22 L62 29 Z" fill="#FFF5EB"/>
    <ellipse cx="48" cy="53" rx="26" ry="23" fill="#EA9247" stroke="#6E3818" stroke-width="2.3"/>
    <path d="M24 54 Q34 45 48 53 Q62 45 72 54 C71 68 60 76 48 76 C36 76 25 68 24 54 Z" fill="#FFFDF9"/>
    <ellipse cx="38" cy="42" rx="3.2" ry="2" fill="#FFFDF9"/>
    <ellipse cx="58" cy="42" rx="3.2" ry="2" fill="#FFFDF9"/>
    <circle cx="37" cy="49" r="3.8" fill="#2D1810"/>
    <circle cx="36" cy="47.8" r="1.3" fill="#FFF"/>
    <circle cx="59" cy="49" r="3.8" fill="#2D1810"/>
    <circle cx="58" cy="47.8" r="1.3" fill="#FFF"/>
    <ellipse cx="31" cy="55" rx="4" ry="2.2" fill="#F9A8B8" opacity="0.75"/>
    <ellipse cx="65" cy="55" rx="4" ry="2.2" fill="#F9A8B8" opacity="0.75"/>
    <ellipse cx="48" cy="55" rx="3.5" ry="2.5" fill="#2D1810"/>
    <g class="guardian-calm">
      <path d="M42 59 Q45 63 48 59 Q51 63 54 59" stroke="#6E3818" stroke-width="2.1" stroke-linecap="round"/>
    </g>
    <g class="guardian-upset">
      <path d="M43 63 Q48 59 53 63" stroke="#6E3818" stroke-width="2.1" stroke-linecap="round"/>
    </g>
    <g transform="translate(66, 20)">
      <circle cx="8" cy="8" r="7.5" fill="#FF85A2"/>
      <circle cx="8" cy="8" r="2.8" fill="#FFE066"/>
    </g>
  </svg>`,
} as const;

const chenSwords = `<svg class="guardian-swords" viewBox="0 0 144 112" fill="none" aria-hidden="true">
  <circle class="guardian-sword-trail" cx="72" cy="58" r="50" stroke-width="1.3" stroke-dasharray="5 7"/>
  <g class="guardian-sword first">
    <path class="guardian-sword-trail" d="M13 36Q8 54 17 74" stroke-width="1.6"/>
    <path d="m13 24 8 32" stroke="currentColor" stroke-width="3.1"/>
    <path d="m13 24 8 32" stroke="#D8F3DC" opacity=".7"/>
    <path d="m10.5 32 10-3" stroke="#B58938" stroke-width="2.5"/>
    <circle cx="12" cy="21.5" r="1.7" fill="#B58938"/>
  </g>
  <g class="guardian-sword second">
    <path class="guardian-sword-trail" d="M131 36q5 18-4 38" stroke-width="1.6"/>
    <path d="m131 24-8 32" stroke="currentColor" stroke-width="3.1"/>
    <path d="m131 24-8 32" stroke="#D8F3DC" opacity=".7"/>
    <path d="m123.5 29 10 3" stroke="#B58938" stroke-width="2.5"/>
    <circle cx="132" cy="21.5" r="1.7" fill="#B58938"/>
  </g>
</svg>`;

const pinShapes = {
  pug: '<ellipse cx="12" cy="16" rx="5.5" ry="3.5"/><circle cx="5" cy="11" r="1.6"/><circle cx="9" cy="7" r="1.6"/><circle cx="15" cy="7" r="1.6"/><circle cx="19" cy="11" r="1.6"/>',
  shiba: '<path d="M12 4c3-4 7 0 6 4 5-1 6 5 2 7 2 4-3 7-6 4-2 5-8 3-8-1-5-1-6-6-2-8-1-4 4-7 8-6z"/>',
  chen: '<path fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM9 9h6v6H9z"/>',
} as const;

export function renderGuardian(slot: HTMLElement, pack: ThemePack): void {
  // The chen portrait may have failed to load earlier (e.g. first open offline): retry while the seal is still shown.
  const chenPending = pack === 'chen' && !slot.querySelector('img');
  if (slot.dataset.guardian === pack && !chenPending) return;
  slot.dataset.guardian = pack;
  if (pack === 'classic') {
    slot.innerHTML = lockBadge;
    return;
  }
  if (pack !== 'chen') {
    slot.innerHTML = dogPortraits[pack];
    return;
  }

  slot.innerHTML = `<span class="guardian-seal" aria-hidden="true">安</span>${chenSwords}`;
  const fallback = slot.firstElementChild;
  const avatar = slot.ownerDocument.createElement('img');
  avatar.alt = '陳平安';
  avatar.addEventListener('load', () => fallback?.replaceWith(avatar), { once: true });
  avatar.src = chenAvatar;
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
