// v2.2.1 smoke test: both 介面版本 (經典版 / 簡潔版) — every tab and every entry is opened once, and any page error
// fails the run. 「更多」rows are generated from web/src/ui/featureEntries.ts; each row's data-expect says where it
// must lead, so a new 「更多」 entry is covered automatically.
// Usage: npm run build:web && node tests/e2e/ui-variants.e2e.mjs   (uses the pre-installed Playwright Chromium)
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../dist/web');
if (!existsSync(resolve(root, 'index.html'))) throw new Error('run `npm run build:web` first');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    res.writeHead(503, { 'content-type': 'application/json' });
    return res.end('{"error":"offline test"}');
  }
  let file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) file = resolve(root, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://localhost:${server.address().port}`;

const failures = [];
const checked = [];
function check(name, ok, detail = '') {
  checked.push(name);
  if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
}

async function openApp(browser, variant) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await context.addInitScript((v) => localStorage.setItem('finance_ui_variant', v), variant);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockAi(page);
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  // no backend in this test: hide the sign-in / lock overlays and use the app on its local data
  await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
  await page.waitForTimeout(300);
  return { context, page, errors };
}

const activeTab = (page) => page.evaluate(() => document.querySelector('.tab-view.active')?.id || '');
const isOpen = (page, id) => page.evaluate((i) => document.getElementById(i)?.classList.contains('open') === true, id);
const isVisible = (page, id) =>
  page.evaluate((i) => {
    const n = document.getElementById(i);
    if (!n) return false;
    const r = n.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== 'hidden';
  }, id);

async function closeOverlays(page) {
  if (await isOpen(page, 'calcBackdrop')) await page.click('#calcCloseBtn');
  if (await isOpen(page, 'modalBackdrop')) await page.click('#closeModalBtn');
  if (await isOpen(page, 'quickAddBackdrop')) await page.click('#quickAddCloseBtn');
  await page.waitForTimeout(100);
}

// v2.14.0: tapping 小平安 opens its quick menu; the menu stays on screen and each action does what it says
async function checkPetMenu(page, variant) {
  const pet = page.locator('#petBuddy .pet-sprite');
  const menuOpen = () => page.evaluate(() => document.getElementById('petMenu')?.classList.contains('open') === true);
  const openMenu = async () => {
    if (await menuOpen()) return;
    // the pet can't be tapped while the page is scrolling (it turns see-through)
    await page.waitForFunction(() => !document.getElementById('petBuddy')?.classList.contains('scrolling'), null, { timeout: 3000 });
    await pet.click({ force: true });
    await page.waitForTimeout(250);
  };
  await openMenu();
  check(`${variant}: pet tap opens quick menu`, await menuOpen());
  const box = await page.evaluate(() => {
    const r = document.getElementById('petMenu')?.getBoundingClientRect();
    return r ? { l: r.left, t: r.top, r: r.right, b: r.bottom, w: innerWidth, h: innerHeight } : null;
  });
  check(`${variant}: pet menu inside the screen`, !!box && box.l >= 0 && box.t >= 0 && box.r <= box.w && box.b <= box.h, JSON.stringify(box));
  const actions = await page.$$eval('#petMenu [data-pet-action]', (bs) => bs.map((b) => b.dataset.petAction));
  check(`${variant}: pet menu items`, ['add', 'ai', 'photo', 'budget', 'mask', 'sleep'].every((a) => actions.includes(a)), actions.join(','));
  await page.waitForFunction(() => !document.getElementById('petBuddy')?.classList.contains('scrolling'), null, { timeout: 3000 });
  await pet.click({ force: true });
  await page.waitForTimeout(250);
  check(`${variant}: tapping the pet again closes the menu`, !(await menuOpen()));

  await openMenu();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  check(`${variant}: Escape closes the pet menu`, !(await menuOpen()));

  const masked = () => page.evaluate(() => document.getElementById('maskBtn')?.classList.contains('active') === true);
  const before = await masked();
  await openMenu();
  await page.click('#petMenu [data-pet-action="mask"]');
  await page.waitForTimeout(150);
  check(`${variant}: pet menu toggles 隱藏金額`, (await masked()) !== before);
  await openMenu();
  await page.click('#petMenu [data-pet-action="mask"]');
  await page.waitForTimeout(150);
  check(`${variant}: pet menu toggles it back`, (await masked()) === before);

  await openMenu();
  await page.click('#petMenu [data-pet-action="add"]');
  await page.waitForTimeout(250);
  if (variant === 'simple') check('simple: pet 記一筆 opens the sheet', await isOpen(page, 'quickAddBackdrop'));
  else check('classic: pet 記一筆 goes to the entry form', (await activeTab(page)) === 'tab-log', await activeTab(page));
  await closeOverlays(page);
  await page.waitForTimeout(400); // let the toast from the mask toggle clear
}

// v2.15.0: AI 一句話記帳 — the backend is mocked: status says a key is set, quick-entry returns two entries
const petTalkRequests = [];
async function mockAi(page) {
  // v2.23.0 小平安 AI 對話: lines follow the chosen tone
  await page.route('**/api/ai/pet-talk', (route) => {
    const body = route.request().postDataJSON() || {};
    petTalkRequests.push(body);
    const tag = body.style === 'strict' ? 'AI嚴格' : 'AI溫柔';
    return route.fulfill({ json: { usedToday: 8, dailyLimit: 60, lines: [1, 2, 3, 4].map((i) => `${tag}台詞${i}`) } });
  });
  // v2.21.0 水電分攤拍照帶入
  await page.route('**/api/ai/meter-read', (route) =>
    route.fulfill({ json: { usedToday: 7, dailyLimit: 60, reading: { kind: 'meter', reading: 1250, digits: 4, confidence: 'high', label: '', period: '' } } })
  );
  // v2.19.0 月度健檢: the page sends statistics, the AI writes the insights
  await page.route('**/api/ai/health-check', (route) => {
    const stats = route.request().postDataJSON()?.stats || {};
    return route.fulfill({
      json: {
        usedToday: 6,
        dailyLimit: 60,
        report: stats.entryCount > 0
          ? { headline: `AI健檢 ${stats.month}`, insights: [{ tone: 'good', title: '記帳很勤快', detail: '這個月有記帳' }, { tone: 'warn', title: '餐飲偏高', detail: '留意聚餐' }] }
          : { headline: '', insights: [] },
      },
    });
  });
  // v2.18.0 問問帳本: the AI only returns conditions; the app adds up its own entries
  await page.route('**/api/ai/ledger-query', (route) =>
    route.fulfill({
      json: {
        usedToday: 5,
        dailyLimit: 60,
        query: { title: '吃飯花了多少', dateFrom: null, dateTo: null, types: [], categories: ['餐飲', '不存在'], keywords: [], account: null, minAmount: null, maxAmount: null, metric: 'expense', groupBy: 'month', sort: 'date' },
      },
    })
  );
  await page.route('**/api/ai/status', (route) =>
    route.fulfill({ json: { available: true, configured: true, keyHint: 'abcd', model: 'gemini-2.5-flash', defaultModel: 'gemini-2.5-flash', usedToday: 0, dailyLimit: 60 } })
  );
  await page.route('**/api/ai/quick-entry', (route) => {
    const req = route.request().postDataJSON() || {};
    // v2.16.0: a photo arrives as a shrunk JPEG
    if (req.image) {
      const ok = req.image.mimeType === 'image/jpeg' && String(req.image.data || '').startsWith('/9j/');
      return route.fulfill({
        json: {
          usedToday: 2,
          dailyLimit: 60,
          entries: ok
            ? [{ date: '2026-12-04', type: '日常花費', category: '餐飲', itemName: 'AI收據便利商店', amount: 89, currency: 'TWD', account: null, note: '飯糰、咖啡' }]
            : [],
        },
      });
    }
    // v2.17.0: AA split
    if (String(req.text || '').includes('均分')) {
      return route.fulfill({
        json: {
          usedToday: 3,
          dailyLimit: 60,
          entries: [
            { date: '2026-12-03', type: '日常花費', category: '餐飲', itemName: 'AI拆帳燒肉', amount: 3600, currency: 'TWD', account: null, note: '', splitWith: [{ name: '小明', amount: null }, { name: '阿華', amount: null }], myShare: null },
          ],
        },
      });
    }
    return route.fulfill({
      json: {
        usedToday: 1,
        dailyLimit: 60,
        entries: [
          { date: '2026-12-03', type: '日常花費', category: '餐飲', itemName: 'AI測試拉麵', amount: 1200, currency: 'JPY', account: null, note: '' },
          { date: '2026-12-04', type: '日常花費', category: '不存在的分類', itemName: 'AI測試地鐵', amount: 240, currency: 'JPY', account: null, note: '' },
        ],
      },
    });
  });
}

// 1x1 PNG; the app turns it into a JPEG before sending
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

// v2.23.0: 設定 → 說話語氣「嚴格守財」，點小狗會說 AI 依語氣寫的台詞（只送百分比／天數，不送金額）
async function checkPetTalk(page, variant) {
  await closeOverlays(page);
  // 簡潔版把設定放在「更多」裡（頂端按鈕藏起來），直接叫出同一個設定視窗
  await page.evaluate(() => document.getElementById('securityBtn').click());
  const strictBtn = '#modalBody .pet-style-seg [data-pet-style="strict"]';
  await page.waitForSelector(strictBtn, { timeout: 3000 }).catch(() => {});
  check(`${variant}: pet talk style setting shown`, (await page.$(strictBtn)) !== null);
  check(`${variant}: pet AI talk toggle shown`, (await page.$('#modalBody .pet-ai-talk-seg [data-pet-ai-talk="on"].active')) !== null);
  await page.click(strictBtn);
  const saved = await page.evaluate(() => localStorage.getItem('finance_pet_talk_style'));
  check(`${variant}: pet talk style saved`, saved === 'strict' && (await page.$eval(strictBtn, (n) => n.classList.contains('active'))), saved);
  await closeOverlays(page);

  const pet = page.locator('#petBuddy .pet-sprite');
  let said = '';
  for (let i = 0; i < 10 && !said.startsWith('AI嚴格'); i++) {
    await page.waitForFunction(() => !document.getElementById('petBuddy')?.classList.contains('scrolling'), null, { timeout: 3000 }).catch(() => {});
    await pet.click({ force: true });
    await page.waitForTimeout(250);
    said = await page.evaluate(() => document.querySelector('#petMenu .pet-menu-head')?.textContent || '');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
  check(`${variant}: pet says an AI line in the chosen tone`, said.startsWith('AI嚴格'), said);
  const req = petTalkRequests.filter((r) => r.style === 'strict').at(-1);
  check(
    `${variant}: pet talk sends stats without amounts`,
    !!req && typeof req.stats?.streakDays === 'number' && !JSON.stringify(req).match(/amount|twd/i),
    JSON.stringify(req)
  );
  check(`${variant}: pet talk is cached (one request per tone)`, petTalkRequests.filter((r) => r.style === 'strict').length === 1, String(petTalkRequests.length));
  // back to the default tone so the other variant starts clean
  await page.evaluate(() => {
    localStorage.removeItem('finance_pet_talk_style');
    localStorage.removeItem('finance_pet_ai_lines');
  });
  petTalkRequests.length = 0;
}

async function checkAiQuickEntry(page, variant) {
  if (variant === 'simple') {
    await page.click('#simpleAddBtn');
  } else {
    await page.click('#bottomNav .nav-btn[data-tab="log"]');
  }
  await page.waitForFunction(() => !document.getElementById('aiQuickEntry')?.hidden, null, { timeout: 5000 }).catch(() => {});
  check(`${variant}: AI quick entry shown when a key is set`, await isVisible(page, 'aiQuickEntryInput'));
  await page.fill('#aiQuickEntryInput', '昨天拉麵 1200 日圓、地鐵 240 日圓');
  await page.press('#aiQuickEntryInput', 'Enter');
  await page.waitForSelector('#aiQuickEntryList [data-ai-draft]', { timeout: 5000 }).catch(() => {});
  const cards = await page.$$eval('#aiQuickEntryList [data-ai-draft]', (n) => n.map((c) => c.textContent || ''));
  check(`${variant}: AI drafts previewed`, cards.length === 2, String(cards.length));
  check(`${variant}: Enter in the AI box does not submit the entry form`, cards.length === 2 && cards[0].includes('AI測試拉麵'));
  check(`${variant}: unknown category flagged`, cards[1]?.includes('改為其他') === true, cards[1]);
  await page.click('#aiQuickEntrySaveAll');
  await page.waitForTimeout(400);
  check(`${variant}: AI drafts cleared after saving`, (await page.$$eval('#aiQuickEntryList [data-ai-draft]', (n) => n.length)) === 0);
  const saved = await page.evaluate(() => document.body.innerText.includes('已記帳 2 筆'));
  check(`${variant}: AI drafts saved`, saved);

  // v2.17.0: AA split draft → 編輯 opens the 拆帳 form filled in; 全部記帳 writes it as a split
  if (variant === 'simple' && !(await isOpen(page, 'quickAddBackdrop'))) await page.click('#simpleAddBtn');
  await page.fill('#aiQuickEntryInput', '昨天跟小明、阿華吃燒肉 3600 均分');
  await page.press('#aiQuickEntryInput', 'Enter');
  await page.waitForSelector('#aiQuickEntryList .ai-draft-split', { timeout: 5000 }).catch(() => {});
  const splitText = await page.$eval('#aiQuickEntryList .ai-draft-split', (n) => n.textContent || '').catch(() => '');
  check(`${variant}: AI split draft shows 3-way split`, splitText.includes('3 人均分') && splitText.includes('小明') && splitText.includes('1,200'), splitText);
  await page.click('#aiQuickEntryList [data-ai-draft] .ai-draft-actions button:first-child');
  await page.waitForTimeout(250);
  const names = await page.$$eval('#modalBody .split-part-row input[type="text"]', (n) => n.map((i) => i.value));
  check(`${variant}: AI split 編輯 opens the 拆帳 form filled in`, names.join(',') === '小明,阿華', names.join(','));
  await page.click('#closeModalBtn');
  await page.waitForTimeout(150);
  await page.click('#aiQuickEntrySaveAll');
  await page.waitForTimeout(500);
  const splitSaved = await page.evaluate(() => document.body.innerText.includes('含 1 筆拆帳'));
  check(`${variant}: AI split saved as a split`, splitSaved);

  // v2.16.0: receipt photo → draft (simple: from the 首頁 button, which also reopens the sheet; classic: the 📷 next to the box)
  const receipt = { name: 'receipt.png', mimeType: 'image/png', buffer: TINY_PNG };
  if (variant === 'simple') {
    await closeOverlays(page);
    await page.click('#simpleNav [data-simple-tab="home"]');
    await page.waitForTimeout(150);
    check('simple: AI entry on 首頁', await isVisible(page, 'homeAiTextBtn'));
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 3000 }), page.click('#homeAiPhotoBtn')]);
    await chooser.setFiles(receipt);
    check('simple: 首頁 photo button opens the 記一筆 sheet', await isOpen(page, 'quickAddBackdrop'));
  } else {
    check(`${variant}: AI photo button shown`, await isVisible(page, 'aiQuickEntryPhoto'));
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 3000 }), page.click('#aiQuickEntryPhoto')]);
    await chooser.setFiles(receipt);
  }
  await page.waitForSelector('#aiQuickEntryList [data-ai-draft]', { timeout: 5000 }).catch(() => {});
  const photoCards = await page.$$eval('#aiQuickEntryList [data-ai-draft]', (n) => n.map((c) => c.textContent || ''));
  check(`${variant}: AI photo sent as JPEG and drafted`, photoCards.length === 1 && photoCards[0].includes('AI收據便利商店'), photoCards.join('|'));
  check(`${variant}: AI photo thumbnail shown`, await isVisible(page, 'aiQuickEntryThumb'));
  await page.click('#aiQuickEntrySaveAll');
  await page.waitForTimeout(400);
  check(`${variant}: AI photo thumbnail cleared after saving`, !(await isVisible(page, 'aiQuickEntryThumb')));

  // v2.18.0: 問問帳本 (simple: 首頁 button; classic: 「✨ 問 AI」 next to the ledger search)
  await closeOverlays(page);
  if (variant === 'simple') {
    await page.click('#simpleNav [data-simple-tab="home"]');
    await page.waitForTimeout(150);
    await page.click('#homeAiAskBtn');
  } else {
    await page.click('#bottomNav .nav-btn[data-tab="log"]');
    await page.click('#logSubtabBar [data-log-sub="ledger"]');
    await page.waitForTimeout(150);
    check('classic: 問 AI button by the ledger search', await isVisible(page, 'ledgerAiAskBtn'));
    await page.click('#ledgerAiAskBtn');
  }
  await page.waitForTimeout(200);
  await page.fill('#aiAskInput', '吃飯花了多少？');
  await page.press('#aiAskInput', 'Enter');
  await page.waitForSelector('#aiAskResult .ai-ask-hero-value', { timeout: 5000 }).catch(() => {});
  const ask = await page.evaluate(() => ({
    value: document.querySelector('#aiAskResult .ai-ask-hero-value')?.textContent || '',
    chips: [...document.querySelectorAll('#aiAskResult .ai-ask-chip')].map((n) => n.textContent).join('|'),
    warn: document.querySelector('#aiAskResult .ai-draft-warn')?.textContent || '',
    items: document.querySelectorAll('#aiAskResult .ai-ask-item').length,
  }));
  check(`${variant}: 問問帳本 adds up local entries`, /NT\$ [1-9]/.test(ask.value) && ask.items > 0, JSON.stringify(ask));
  check(`${variant}: 問問帳本 shows the conditions and drops unknown categories`, ask.chips.includes('分類：餐飲') && ask.warn.includes('不存在'), JSON.stringify(ask));
  await closeOverlays(page);

  // v2.19.0: 月度健檢 on 總覽 (the AI entries above are dated 2026-12)
  if (variant === 'simple') {
    await page.click('#simpleNav [data-simple-tab="home"]');
    await page.click('#homeOverviewLink');
  } else {
    await page.click('#bottomNav .nav-btn[data-tab="overview"]');
  }
  await page.waitForTimeout(200);
  for (let i = 0; i < 36 && (await page.$eval('#overviewMonthLabel', (n) => n.textContent)) > '2026-12'; i++) {
    await page.click('#prevMonthBtn');
  }
  check(`${variant}: 健檢 card on 總覽`, await isVisible(page, 'overviewAiHealthCard'));
  await page.click('#aiHealthGo');
  await page.waitForSelector('#overviewAiHealthCard .ai-health-headline', { timeout: 5000 }).catch(() => {});
  const health = await page.evaluate(() => ({
    headline: document.querySelector('#overviewAiHealthCard .ai-health-headline')?.textContent || '',
    insights: document.querySelectorAll('#overviewAiHealthCard .ai-health-insight').length,
    button: document.getElementById('aiHealthGo')?.textContent || '',
  }));
  check(`${variant}: 健檢 report shown and kept`, health.headline === 'AI健檢 2026-12' && health.insights === 2 && health.button === '重新產生', JSON.stringify(health));

  // v2.21.0: 水電分攤 photo → pick the meter (classic: 工具 → 水電分攤)
  if (variant === 'classic') {
    await page.click('#bottomNav .nav-btn[data-tab="tools"]');
    // 水電分攤 is shown per account (showUtilityTab); there is no signed-in user here, so reveal it directly
    await page.evaluate(() => {
      const b = document.querySelector('#toolsSubtabBar [data-tools-sub="utility"]');
      b.style.display = '';
      b.click();
    });
    await page.waitForTimeout(200);
    check('classic: 水電 photo button shown', await isVisible(page, 'utAiPhotoBtn'));
    // last period's readings (normally filled from the previous record; the inputs sit in a folded section)
    await page.evaluate(() => {
      document.getElementById('utPrevB').value = '1200';
      document.getElementById('utPrevA').value = '5000';
    });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 3000 }), page.click('#utAiPhotoBtn')]);
    await chooser.setFiles({ name: 'meter.png', mimeType: 'image/png', buffer: TINY_PNG });
    await page.waitForSelector('#modalBody .ai-meter-field.suggested', { timeout: 5000 }).catch(() => {});
    const suggested = await page.$eval('#modalBody .ai-meter-field.suggested', (n) => n.dataset.meterField).catch(() => '');
    check('classic: 水電 photo suggests the meter by last reading', suggested === 'utCurB', suggested);
    await page.click('#modalBody .ai-meter-field.suggested');
    await page.waitForTimeout(200);
    check('classic: 水電 photo fills the reading', (await page.$eval('#utCurB', (n) => n.value)) === '1250');

    // v2.22.0: export a separate picture per floor (5F must not show 6F, and vice versa)
    await page.evaluate(() => {
      const vals = {
        utPeriod: '11509', utPrevTotal: '59341', utCurTotal: '61261', utPrev6F: '6607', utCur6F: '7762',
        utTotalElec: '8214', utTotalWater: '494', utF6People: '2', utF5People: '3',
        utPrevA: '9826', utCurA: '105', utPrevB: '5732', utCurB: '5852', utPrevC: '6295', utCurC: '6374',
      };
      for (const [id, v] of Object.entries(vals)) {
        const n = document.getElementById(id);
        n.value = v;
        n.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await page.waitForTimeout(200);
    for (const floor of ['5F', '6F']) {
      await closeOverlays(page);
      await page.click(`#utImg${floor}Btn`);
      await page.waitForSelector('#modalBody .ut-sheet-img', { timeout: 5000 }).catch(() => {});
      await page.waitForFunction(() => document.querySelector('#modalBody .ut-sheet-img')?.complete, null, { timeout: 5000 }).catch(() => {});
      const info = await page.evaluate(() => {
        const w = document.querySelector('#modalBody .ut-sheet-preview');
        const img = w?.querySelector('img');
        return { floor: w?.dataset.floor, width: img?.naturalWidth || 0, height: img?.naturalHeight || 0 };
      });
      check(`classic: 水電 ${floor} picture rendered`, info.floor === floor && info.width === 1440 && info.height > 600, JSON.stringify(info));
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 3000 }).catch(() => null),
        page.click('#utSheetDownloadBtn'),
      ]);
      check(`classic: 水電 ${floor} picture downloads`, download?.suggestedFilename() === `utility-11509-${floor}.png`, download?.suggestedFilename());
    }
  }
  await closeOverlays(page);
}

const browser = await chromium.launch();
try {
  // ---------- 經典版 ----------
  {
    const { context, page, errors } = await openApp(browser, 'classic');
    check('classic: data-ui', (await page.evaluate(() => document.documentElement.dataset.ui)) === 'classic');
    check('classic: bottom nav visible', await isVisible(page, 'bottomNav'));
    check('classic: simple nav hidden', !(await isVisible(page, 'simpleNav')));
    const tabs = await page.$$eval('#bottomNav .nav-btn', (bs) => bs.map((b) => b.dataset.tab));
    for (const tab of tabs) {
      await page.click(`#bottomNav .nav-btn[data-tab="${tab}"]`);
      await page.waitForTimeout(150);
      check(`classic: tab ${tab}`, (await activeTab(page)) === `tab-${tab}`, await activeTab(page));
    }
    await page.click('#bottomNav .nav-btn[data-tab="tools"]');
    const subs = await page.$$eval('#toolsSubtabBar [data-tools-sub]', (bs) =>
      bs.filter((b) => b.style.display !== 'none').map((b) => b.dataset.toolsSub)
    );
    for (const sub of subs) {
      await page.click(`#toolsSubtabBar [data-tools-sub="${sub}"]`);
      await page.waitForTimeout(100);
      check(`classic: tools/${sub}`, await isVisible(page, `subtab-${sub}`));
    }
    await page.click('#bottomNav .nav-btn[data-tab="log"]');
    check('classic: entry form in log tab', (await page.evaluate(() => document.getElementById('expenseForm')?.closest('.tab-view')?.id)) === 'tab-log');
    await page.click('#calcFabBtn');
    await page.waitForTimeout(150);
    check('classic: floating calculator opens', await isOpen(page, 'calcBackdrop'));
    await closeOverlays(page);
    await page.click('#securityBtn');
    await page.waitForTimeout(200);
    check('classic: settings has 介面版本', (await page.textContent('#modalBody'))?.includes('介面版本') === true);
    await closeOverlays(page);
    await checkPetMenu(page, 'classic');
    await checkAiQuickEntry(page, 'classic');
    await checkPetTalk(page, 'classic');
    check('classic: no page errors', errors.length === 0, errors.join(' | '));
    await context.close();
  }

  // ---------- 簡潔版 ----------
  {
    const { context, page, errors } = await openApp(browser, 'simple');
    check('simple: data-ui', (await page.evaluate(() => document.documentElement.dataset.ui)) === 'simple');
    check('simple: starts on 首頁', (await activeTab(page)) === 'tab-home', await activeTab(page));
    check('simple: classic nav hidden', !(await isVisible(page, 'bottomNav')));
    check('simple: floating calculator hidden', !(await isVisible(page, 'calcFabBtn')));

    const tabs = await page.$$eval('#simpleNav [data-simple-tab]', (bs) => bs.map((b) => b.dataset.simpleTab));
    for (const tab of tabs) {
      await page.click(`#simpleNav [data-simple-tab="${tab}"]`);
      await page.waitForTimeout(150);
      check(`simple: tab ${tab}`, (await activeTab(page)) === `tab-${tab}`, await activeTab(page));
    }
    check('simple: 明細 shows the ledger', await page.evaluate(() => {
      document.querySelector('#simpleNav [data-simple-tab="log"]').click();
      return getComputedStyle(document.getElementById('ledgerPanel')).display !== 'none';
    }));

    // ＋記一筆
    await page.click('#simpleAddBtn');
    await page.waitForTimeout(200);
    check('simple: quick-add sheet opens', await isOpen(page, 'quickAddBackdrop'));
    check('simple: entry form is in the sheet', (await page.evaluate(() => document.getElementById('expenseForm')?.parentElement?.id)) === 'quickAddBody');
    check('simple: 更多選項 starts expanded', await isVisible(page, 'noteInput'));
    await page.click('#qaMoreToggle');
    check('simple: 更多選項 collapses', !(await isVisible(page, 'noteInput')));
    await page.click('#qaMoreToggle');
    check('simple: 更多選項 expands again', await isVisible(page, 'noteInput'));
    // v2.24.0: 多幣別與匯率 from the sheet (the top-bar rate pill is hidden in 簡潔版)
    check('simple: 幣別／匯率 button in the sheet', await isVisible(page, 'qaFxBtn'));
    await page.click('#qaFxBtn');
    await page.waitForTimeout(200);
    check('simple: 幣別／匯率 opens the settings', (await page.textContent('#modalTitle')) === '多幣別與匯率設定' && (await isOpen(page, 'quickAddBackdrop')));
    await page.click('#modalBody .chip-group .chip-btn:has-text("JPY")');
    await page.click('#modalBody button[type="submit"]');
    await page.waitForTimeout(300);
    const currs = await page.$$eval('#logCurrencySeg [data-curr]', (bs) => bs.map((b) => b.dataset.curr));
    check('simple: enabled currency shows in the sheet', currs.includes('JPY') && (await isOpen(page, 'quickAddBackdrop')), currs.join(','));
    await page.click('#logCurrencySeg [data-curr="JPY"]');
    await page.fill('#amountInput', '1000');
    await page.waitForTimeout(150);
    const fx = await page.textContent('#fxPreview');
    check('simple: foreign amount shows the TWD preview', /NT\$|TWD|≈/.test(fx || ''), fx);
    await page.click('#logCurrencySeg [data-curr="TWD"]');
    await page.fill('#amountInput', '');
    await page.click('#amountCalcBtn');
    await page.waitForTimeout(150);
    check('simple: amount calculator opens', await isOpen(page, 'calcBackdrop'));
    check('simple: calculator targets the amount', (await page.textContent('#calcTargetBadge'))?.startsWith('目標') === true);
    await closeOverlays(page);
    check('simple: quick-add closes', !(await isOpen(page, 'quickAddBackdrop')));

    // links into the secondary tabs, and back
    const links = [['home', '#homeOverviewLink', 'overview']];
    for (const [from, selector, to] of links) {
      await page.click(`#simpleNav [data-simple-tab="${from}"]`);
      await page.click(selector);
      await page.waitForTimeout(150);
      check(`simple: ${from} → ${to}`, (await activeTab(page)) === `tab-${to}`, await activeTab(page));
      await page.click(`#tab-${to} [data-simple-back]`);
      await page.waitForTimeout(150);
      check(`simple: back from ${to} → ${from}`, (await activeTab(page)) === `tab-${from}`, await activeTab(page));
    }

    // v2.3.0: 持股 is in the bottom nav; the assets page row still leads there
    await page.click('#simpleNav [data-simple-tab="assets"]');
    await page.click('#simpleStocksRow');
    await page.waitForTimeout(150);
    check('simple: assets row → stocks', (await activeTab(page)) === 'tab-stocks', await activeTab(page));
    check('simple: 持股 highlighted in nav', await page.evaluate(() => document.querySelector('#simpleNav [data-simple-tab="stocks"]')?.classList.contains('active') === true));

    // 「更多」 is the top-bar button
    check('simple: settings button hidden (inside 更多)', !(await isVisible(page, 'securityBtn')));
    await page.click('#simpleMoreBtn');
    await page.waitForTimeout(150);
    check('simple: top-bar 更多 → more', (await activeTab(page)) === 'tab-more', await activeTab(page));

    // every visible 「更多」 row leads where featureEntries.ts says
    const rows = await page.$$eval('#moreEntries [data-more-action]', (rs) =>
      rs.filter((r) => r.style.display !== 'none').map((r) => ({ id: r.dataset.moreAction, expect: JSON.parse(r.dataset.expect || '{}') }))
    );
    check('simple: 更多 has entries', rows.length >= 5, String(rows.length));
    for (const row of rows) {
      await page.click('#simpleMoreBtn');
      await page.waitForTimeout(100);
      await page.click(`#moreEntries [data-more-action="${row.id}"]`);
      await page.waitForTimeout(250);
      const exp = row.expect;
      if (exp.kind === 'tab') {
        check(`simple: 更多/${row.id} → ${exp.tab}`, (await activeTab(page)) === `tab-${exp.tab}`, await activeTab(page));
        if (exp.elementId) check(`simple: 更多/${row.id} shows #${exp.elementId}`, await isVisible(page, exp.elementId));
      } else if (exp.kind === 'modal') {
        check(`simple: 更多/${row.id} opens a dialog`, await isOpen(page, 'modalBackdrop'));
      } else if (exp.kind === 'calculator') {
        check(`simple: 更多/${row.id} opens the calculator`, await isOpen(page, 'calcBackdrop'));
      } else {
        check(`simple: 更多/${row.id} has a known outcome`, false, JSON.stringify(exp));
      }
      await closeOverlays(page);
    }

    // v2.8.0 Memo: 首頁「＋ Memo」→ 編輯 → 清單自動延續 → 置頂 → 首頁卡片 → 勾選待辦
    await page.click('#simpleNav [data-simple-tab="home"]');
    await page.waitForTimeout(150);
    check('simple: home ＋ Memo visible', await isVisible(page, 'homeMemoAddBtn'));
    await page.click('#homeMemoAddBtn');
    await page.waitForTimeout(200);
    check('memo: sheet opens in edit mode', await page.evaluate(() => document.getElementById('memoSheet')?.classList.contains('editing') === true));
    await page.fill('#memoTitleInput', '採買');
    await page.click('#memoBodyInput');
    await page.keyboard.type('- [ ] 牛奶');
    await page.keyboard.press('Enter');
    await page.keyboard.type('雞蛋');
    check('memo: Enter continues the checklist', (await page.inputValue('#memoBodyInput')) === '- [ ] 牛奶\n- [ ] 雞蛋');
    await page.click('#memoPinBtn');
    await page.click('#memoEditBtn');
    await page.waitForTimeout(200);
    check('memo: view renders tasks', (await page.$$eval('#memoView input[data-task-line]', (n) => n.length)) === 2);
    await page.click('#memoBackBtn');
    await page.waitForTimeout(400);
    check('memo: pinned card on home', (await page.$$eval('#homeMemoBlock .memo-card', (n) => n.length)) === 1);
    await page.click('#homeMemoBlock .memo-line-check');
    await page.waitForTimeout(400);
    check('memo: task ticked from the home card', (await page.$eval('#homeMemoBlock .memo-line-check', (n) => n.checked)) === true);

    await checkPetMenu(page, 'simple');
    await checkAiQuickEntry(page, 'simple');
    await checkPetTalk(page, 'simple');

    // switch back to 經典版 from 更多
    await page.click('#simpleMoreBtn');
    await page.click('#moreUiVariantSeg [data-ui-variant="classic"]');
    await page.waitForTimeout(200);
    check('switch: data-ui classic', (await page.evaluate(() => document.documentElement.dataset.ui)) === 'classic');
    check('switch: classic nav visible', await isVisible(page, 'bottomNav'));
    check('switch: entry form back in log tab', (await page.evaluate(() => document.getElementById('expenseForm')?.closest('.tab-view')?.id)) === 'tab-log');
    check('switch: remembered', (await page.evaluate(() => localStorage.getItem('finance_ui_variant'))) === 'classic');
    check('simple: no page errors', errors.length === 0, errors.join(' | '));
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}

console.log(`${checked.length} checks`);
if (failures.length) {
  console.error('UI variants e2e FAILED:\n- ' + failures.join('\n- '));
  process.exit(1);
}
console.log('UI variants e2e OK');
