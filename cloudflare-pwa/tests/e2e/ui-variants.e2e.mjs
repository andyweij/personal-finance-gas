// v2.2.1 smoke test: both 介面版本 (經典版 / 簡潔版) — every tab and every entry is opened once, and any page error
// fails the run. 「更多」rows are generated from web/src/ui/featureEntries.ts; each row's data-expect says where it
// must lead, so a new 「更多」 entry is covered automatically.
// Usage: npm run build:web && node tests/e2e/ui-variants.e2e.mjs   (uses the pre-installed Playwright Chromium)
import { createServer } from 'node:http';
import { pbkdf2Sync } from 'node:crypto';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../dist/web');
if (!existsSync(resolve(root, 'index.html'))) throw new Error('run `npm run build:web` first');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp' };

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

async function openApp(browser, variant, contextOptions = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', ...contextOptions });
  await context.addInitScript((v) => localStorage.setItem('finance_ui_variant', v), variant);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockAi(page);
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => !document.getElementById('launchSplash'), null, { timeout: 5000 });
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

// v2.62.0（Pkg M1）: 「年度與進階工具」預設收合，點裡面的列之前要先展開
async function clickMoreRow(page, id) {
  const row = page.locator(`#moreEntries [data-more-action="${id}"]`);
  if (await row.evaluate((r) => Boolean(r.closest('details:not([open])')))) await page.click('#moreLowFreqFold > summary');
  await row.click();
}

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
  await openMenu();
  await page.click('#petMenu [data-pet-action="afford"]');
  await page.locator('#affordabilityForm').waitFor({ state: 'visible' });
  check(`${variant}: pet shortcut opens 買前問問`, await isVisible(page, 'affordabilityForm'));
  await closeOverlays(page);
  await page.waitForTimeout(400); // let the toast from the mask toggle clear
}

// v2.15.0: AI 一句話記帳 — the backend is mocked: status says a key is set, quick-entry returns two entries
const petTalkRequests = [];
const voiceRequests = [];
const aiCategorizeRequests = [];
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
  // v2.70.0 (Pkg AC1) AI 補分類: options are c000… in the order of the request's categories;
  // 「捷運AI測試」is a sure 交通, 「模糊AI測試」is unsure (餐飲 50% / 日用品 30%)
  await page.route('**/api/ai/categorize', (route) => {
    const req = route.request().postDataJSON() || {};
    aiCategorizeRequests.push(req);
    const type = req.types?.[0];
    const cats = req.categoriesByType?.[type] || [];
    const id = (name) => `c${String(cats.indexOf(name)).padStart(3, '0')}`;
    const picks = [];
    for (const item of req.items || []) {
      let ranked = [];
      if (item.itemName === '捷運AI測試') ranked = [{ option: id('交通'), p: 0.93 }, { option: id('其他'), p: 0.04 }];
      if (item.itemName === '模糊AI測試') ranked = [{ option: id('餐飲'), p: 0.5 }, { option: id('日用品'), p: 0.3 }, { option: id('其他'), p: 0.02 }];
      // v2.72.0（Pkg AC2）：發票匯入的批次分類
      if (item.itemName === '星巴克') ranked = [{ option: id('餐飲'), p: 0.88 }, { option: id('其他'), p: 0.05 }];
      if (ranked.length) picks.push({ key: item.key, ranked });
    }
    return route.fulfill({ json: { decisionUsedToday: aiCategorizeRequests.length, decisionDailyLimit: 300, picks } });
  });
  await page.route('**/api/ai/status', (route) =>
    route.fulfill({ json: { available: true, configured: true, keyHint: 'abcd', model: 'gemini-2.5-flash', defaultModel: 'gemini-2.5-flash', usedToday: 0, dailyLimit: 60 } })
  );
  await page.route('**/api/ai/quick-entry', (route) => {
    const req = route.request().postDataJSON() || {};
    // v2.73.0（Pkg V1）：錄音記帳 —— 瀏覽器要先轉成 16 kHz 單聲道 16-bit PCM 的 WAV
    if (req.audio) {
      const head = Buffer.from(String(req.audio.data || '').slice(0, 64), 'base64');
      const wavOk = req.audio.mimeType === 'audio/wav' && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WAVE'
        && head.readUInt16LE(22) === 1 && head.readUInt32LE(24) === 16000 && head.readUInt16LE(34) === 16;
      voiceRequests.push({ wavOk, text: req.text, hasImage: Boolean(req.image) });
      return route.fulfill({ json: { usedToday: 3, dailyLimit: 60, heard: '今天吃了早餐，紅茶總共30元', entries: wavOk
        ? [{ date: '2026-12-05', type: '日常花費', category: '餐飲', itemName: '錄音測試紅茶', amount: 30, currency: 'TWD', account: null, note: '' }]
        : [] } });
    }
    // v2.16.0: a photo arrives as a shrunk JPEG
    if (req.image) {
      const ok = req.image.mimeType === 'image/jpeg' && String(req.image.data || '').startsWith('/9j/');
      if (ok && String(req.text || '').includes('保固')) {
        const entry = { date: '2026-01-31', type: '日常花費', category: '其他', amount: 500, currency: 'TWD' };
        const suggestedMemo = { title: '原始保固', modelOrSpec: 'Model X', warrantyMonths: 12, serialOrOrderNo: 'SN-123', checklistItems: ['註冊'] };
        return route.fulfill({ json: { usedToday: 2, dailyLimit: 60, entries: [
          { ...entry, itemName: '保固測試相機', suggestedMemo },
          { ...entry, itemName: '保固測試鏡頭', suggestedMemo: { ...suggestedMemo, title: '鏡頭保固' } },
          { ...entry, itemName: '保固測試螢幕', suggestedMemo: { ...suggestedMemo, title: '螢幕保固' } },
          { ...entry, itemName: '保固測試提袋' },
        ] } });
      }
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
    // v2.37.0: 沒提到付款方式（account null）跟表單一樣；現金 → 不連動
    if (String(req.text || '').includes('連動測試')) {
      const entry = { date: '2026-12-05', type: '日常花費', category: '餐飲', currency: 'TWD', note: '' };
      return route.fulfill({ json: { usedToday: 4, dailyLimit: 60, entries: [
        { ...entry, itemName: '連動測試早餐', amount: 80, account: null },
        { ...entry, itemName: '連動測試現金午餐', amount: 120, account: '不連動' },
      ] } });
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
  // v2.47.1: tap item name on the first draft to edit inline and commit via 完成
  await page.click('#aiQuickEntryList [data-ai-draft="0"] .ai-draft-name');
  await page.fill('#aiQuickEntryList [data-ai-draft="0"] [data-draft-field="itemName"]', 'AI測試豚骨拉麵');
  await page.fill('#aiQuickEntryList [data-ai-draft="0"] [data-draft-field="amount"]', '1350');
  await page.locator('#aiQuickEntryList [data-ai-draft="0"] .ai-draft-actions button', { hasText: '完成' }).click();
  const editedCard = await page.$eval('#aiQuickEntryList [data-ai-draft="0"]', (n) => n.textContent || '');
  check(`${variant}: AI draft inline edit updates name and amount`, editedCard.includes('AI測試豚骨拉麵') && editedCard.includes('1,350'), editedCard);
  // v2.47.1: editing amount on the second draft and clicking 全部記帳 directly auto-commits
  await page.click('#aiQuickEntryList [data-ai-draft="1"] .ai-draft-amount');
  await page.fill('#aiQuickEntryList [data-ai-draft="1"] [data-draft-field="amount"]', '260');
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
  await page.click('#aiQuickEntryEdit');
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
  // v2.60.1: 總覽的自由現金流標示帳本範圍（預設計入總資產），和記帳頁的「本帳本」區分
  const kpiLabels = await page.$$eval('#overviewKpis .kpi-label', (ns) => ns.map((n) => n.textContent));
  check(`${variant}: 總覽自由現金流標示範圍`, kpiLabels.includes('自由現金流（計入總資產）'), JSON.stringify(kpiLabels));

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

async function checkWarrantyMemo(page, variant) {
  await closeOverlays(page);
  if (variant === 'simple') await page.click('#simpleAddBtn');
  else {
    await page.click('#bottomNav [data-tab="log"]');
    await page.click('#logSubtabBar [data-log-sub="entry"]');
  }
  await page.fill('#aiQuickEntryInput', '整理保固');
  await page.locator('#aiQuickEntryFile').setInputFiles({ name: 'warranty.png', mimeType: 'image/png', buffer: TINY_PNG });
  const cards = page.locator('#aiQuickEntryList [data-ai-draft]');
  const camera = cards.filter({ hasText: '保固測試相機' });
  await camera.waitFor({ state: 'visible' });
  check(`${variant}: warranty defaults to checked only on eligible drafts`,
    await camera.getByRole('checkbox').isChecked()
    && await cards.filter({ hasText: '保固測試提袋' }).getByRole('checkbox').count() === 0);
  await camera.getByText('編輯保固資料', { exact: true }).click();
  await camera.getByLabel('Memo 標題').fill('相機保固已確認');
  await camera.getByLabel('保固月數').fill('1');
  await cards.filter({ hasText: '保固測試螢幕' }).getByRole('checkbox').uncheck();
  if (variant === 'classic') {
    await camera.getByRole('button', { name: '編輯', exact: true }).click();
    const editingCard = page.locator('#aiQuickEntryList [data-ai-draft].is-editing');
    await editingCard.getByRole('button', { name: '帶入表單', exact: true }).click();
    check('classic: draft edit carries the warranty editor into the entry form',
      await page.locator('#expenseForm > .ai-warranty').getByLabel('Memo 標題').inputValue() === '相機保固已確認');
    await page.click('#submitBtn');
    await page.waitForFunction(() => document.querySelector('#toast')?.textContent?.includes('保固測試相機'));
  }
  await page.click('#aiQuickEntrySaveAll');
  await page.waitForFunction(() => document.querySelectorAll('#aiQuickEntryList [data-ai-draft]').length === 0);
  const saved = await page.evaluate(async () => {
    const snapshot = await new Promise((resolve, reject) => {
      const request = indexedDB.open('personal-finance-pwa-db');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const get = db.transaction('kv', 'readonly').objectStore('kv').get('snapshot');
        get.onerror = () => { db.close(); reject(get.error); };
        get.onsuccess = () => { db.close(); resolve(get.result); };
      };
    });
    return snapshot.cashflowLogs.filter((entry) => entry.itemName.startsWith('保固測試')).map((entry) => ({
      name: entry.itemName,
      memos: (snapshot.memos || []).filter((memo) => memo.ledgerId === entry.ledgerId
        && memo.linkedCashflowIds.length === 1 && memo.linkedCashflowIds[0] === entry.id),
    }));
  });
  const cameraMemo = saved.find(({ name }) => name === '保固測試相機')?.memos?.[0];
  const lensMemos = saved.find(({ name }) => name === '保固測試鏡頭')?.memos;
  check(`${variant}: receipt memos link only the selected cashflows`, saved.length === 4
    && saved.filter(({ memos }) => memos.length === 0).length === 2 && lensMemos?.length === 1
    && cameraMemo?.title === '相機保固已確認' && cameraMemo.body.includes('2026-02-28') && cameraMemo.tags.includes('保固'));
}

async function checkLedgerViews(page, variant) {
  const classic = variant === 'classic';
  const ledgerMode = (mode) => `#ledgerModeToggle [data-ledger-mode="${mode}"]`;
  await page.click(classic ? '#bottomNav [data-tab="log"]' : '#simpleNav [data-simple-tab="log"]');
  if (classic) await page.click('#logSubtabBar [data-log-sub="ledger"]');
  await page.click(ledgerMode('calendar'));
  check(`${variant}: calendar shows full weeks`, await page.locator('#calendarGrid > *').count() % 7 === 0);
  check(`${variant}: calendar choice saved`, await page.evaluate(() => localStorage.getItem('finance_ledger_view_v1')) === 'calendar');

  const firstDay = page.locator('#calendarGrid button').first();
  const date = (await firstDay.getAttribute('aria-label')).slice(0, 10);
  await firstDay.click();
  await page.click('#calQuickAddBtn');
  check(`${variant}: add from calendar prefills the date`, await page.inputValue('#dateInput') === date);
  await page.click(classic ? '#logTypeChips [data-type="日常花費"]' : '#qaTypeSeg [data-qa-type="日常花費"]');
  await page.fill('#itemNameInput', '月曆測試午餐');
  await page.fill('#amountInput', '95');
  await page.click('#submitBtn');
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('月曆測試午餐'));
  await closeOverlays(page);
  if (classic) await page.click('#logSubtabBar [data-log-sub="ledger"]');

  check(`${variant}: calendar shows spending heat`, await page.locator('#calendarGrid button.selected[data-heat]').count() === 1);
  const filterOutLunch = async () => {
    await page.fill('#ledgerSearchInput', '無符合的月曆關鍵字');
    await page.getByText('當日有交易，未符合目前篩選', { exact: true }).waitFor();
  };
  await filterOutLunch();
  check(`${variant}: a filtered expense day is never marked as a no-spend day`,
    await page.locator('#calendarGrid button.selected .cal-no-spend').count() === 0);
  await page.getByRole('button', { name: '清除篩選，查看當日交易' }).click();
  await page.locator('#calDayList').getByText('月曆測試午餐', { exact: true }).waitFor();
  check(`${variant}: clearing filters restores transactions on the same selected day`,
    (await page.textContent('#calSelectedTitle')).startsWith(date) && await page.inputValue('#ledgerSearchInput') === '');
  if (!classic) {
    await filterOutLunch();
    await page.click('#simpleNav [data-simple-tab="home"]');
    await page.click('#homeAllLedgerBtn');
    await page.locator('#calDayList').getByText('月曆測試午餐', { exact: true }).waitFor();
    check('simple: all details opens the current month without prior filters',
      (await page.textContent('#calSelectedTitle')).startsWith(date) && await page.inputValue('#ledgerSearchInput') === '');
  }
  if (!classic) {
    // v2.64.0（Pkg M3 §5.3）：預設「本月」時只留月份列，日期範圍列收進「篩選」
    check('simple: date preset row is folded on the default month',
      !(await isVisible(page, 'ledgerDatePresetRow')) && await isVisible(page, 'ledgerMonthNav'));
    check('simple: e-invoice import button is hidden on the ledger', !(await isVisible(page, 'ledgerEinvoiceImportBtn')));
    await page.click('#ledgerFilterToggleBtn');
  }
  await page.click('#ledgerDatePresetRow [data-date-preset="all"]');
  check(`${variant}: cross-month calendar unavailable`, await page.locator(ledgerMode('calendar')).isDisabled() && await isVisible(page, 'ledgerCalendarHint'));
  if (!classic) {
    await page.click('#ledgerFilterToggleBtn');
    check('simple: a cross-month preset keeps the date preset row visible', await isVisible(page, 'ledgerDatePresetRow'));
  }
  await page.click('#ledgerDatePresetRow [data-date-preset="month"]');
  if (!classic) check('simple: back on the month preset folds the row again', !(await isVisible(page, 'ledgerDatePresetRow')));
  await page.click(ledgerMode('list'));

  const row = page.locator('#recentList .ledger-swipe').filter({ hasText: '月曆測試午餐' });
  const swipe = async () => {
    const init = { pointerId: 1, pointerType: 'touch', isPrimary: true, bubbles: true, clientY: 80 };
    await row.dispatchEvent('pointerdown', { ...init, clientX: 180 });
    await row.dispatchEvent('pointerup', { ...init, clientX: 80 });
    await row.locator('.ledger-swipe-actions').waitFor({ state: 'visible' });
    check(`${variant}: swiping opens row actions`, await row.evaluate((el) => el.classList.contains('swipe-open')));
  };
  check(`${variant}: list displays a daily subtotal`, (await row.locator('xpath=../..').locator('.ledger-day-total').textContent()).includes('95'));
  // a long note in a no-wrap row must be truncated, not widen the grid track (and the whole page) on phones
  await row.locator('.item-sub').evaluate((sub) => { sub.textContent += ' · ' + '很長的備註文字'.repeat(30); });
  check(`${variant}: a long note does not widen the page`,
    await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
  await swipe();
  await row.getByRole('button', { name: '複製', exact: true }).click();
  check(`${variant}: copy fills name and amount`, await page.inputValue('#itemNameInput') === '月曆測試午餐' && await page.inputValue('#amountInput') === '95');
  await closeOverlays(page);
  if (classic) await page.click('#logSubtabBar [data-log-sub="ledger"]');

  await swipe();
  await row.getByRole('button', { name: '刪除', exact: true }).click();
  check(`${variant}: pending deletion hides the row`, await row.count() === 0);
  await page.click('#ledgerUndoBtn');
  check(`${variant}: undo restores the row`, await row.count() === 1);

  await swipe();
  await row.getByRole('button', { name: '刪除', exact: true }).click();
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.visibilityState;
  });
  check(`${variant}: backgrounding immediately commits the pending deletion`, !(await isVisible(page, 'ledgerUndoToast')));
}

async function checkAssetSections(page) {
  await page.click('#simpleNav [data-simple-tab="assets"]');
  check('assets: chart follows the hero', await page.evaluate(() =>
    document.getElementById('assetsHeroCard')?.nextElementSibling?.id === 'networthChartCard'
  ));
  const card = page.locator('#assetCardsSection');
  check('assets: empty credit card section starts collapsed', await card.getAttribute('open') === null);
  await card.locator('summary').click();
  check('assets: opening a section is remembered', await page.evaluate(() =>
    JSON.parse(localStorage.getItem('finance_assets_collapsed_v1')).assetCardsSection === false
  ));
  // v2.64.0（Pkg M3 §5.2）：上方入口列取代下方重複清單，低頻按鈕改從「更多」進入
  check('assets: accounts row replaces the duplicated savings list',
    await isVisible(page, 'simpleAccountsRow') && !(await isVisible(page, 'savingsAccountsList')));
  check('assets: snapshot history starts collapsed', await page.locator('#assetHistorySection').getAttribute('open') === null);
  check('assets: alloc toggle, card picker and insurance buttons are hidden', !(await isVisible(page, 'allocModeToggle'))
    && !(await page.locator('#openCardPickerBtn').isVisible()) && !(await page.locator('#openInsuranceBtn').isVisible()));
}

async function checkCashflowForecast(context, page, variant) {
  await page.evaluate(async () => {
    const date = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    const stamp = new Date().toISOString();
    const request = indexedDB.open('personal-finance-pwa-db');
    await new Promise((resolve, reject) => {
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction('kv', 'readwrite');
        const store = transaction.objectStore('kv');
        const snapshot = store.get('snapshot');
        snapshot.onsuccess = () => {
          const bank = {
            itemName: '預警測試活存', id: 'forecast-bank', ledgerId: 'default', majorType: '資產',
            subCategory: '活存', liquidity: '高', isLinkedSavings: true, isDefaultSavings: true,
            currency: 'TWD', quantityOrAmount: 100, unitPrice: 1, ticker: '', updateMode: '手動快照',
            note: '', createdAt: stamp, updatedAt: stamp,
          };
          store.put({
            ...snapshot.result,
            assetItems: [bank, { ...bank, id: 'forecast-source', itemName: '備用活存', isDefaultSavings: false, quantityOrAmount: 5000 }],
            cashflowLogs: [], savingsAdjustments: [], installmentPlans: [], sinkingItems: [],
            recurringItems: [{
              id: 'forecast-bill', ledgerId: 'default', linkedAccountId: bank.id, itemName: '預警測試房租',
              amount: 800, type: '固定支出', currency: 'TWD', category: '房租',
              cycle: '一次性', billingSpec: date.slice(0, 7), postDay: Number(date.slice(-2)), status: '啟用',
              note: '', createdAt: stamp, updatedAt: stamp,
            }],
          }, 'snapshot');
        };
        transaction.oncomplete = () => { db.close(); resolve(); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
      };
    });
    localStorage.setItem('finance_masked', '0');
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });

  const classic = variant === 'classic';
  const warning = classic ? '#logForecastWarnings' : '#homeForecastWarnings';
  // This suite blocks Service Workers to mock API routes. Load the transfer UI before disabling network.
  await page.click(classic ? '#bottomNav [data-tab="assets"]' : '#simpleNav [data-simple-tab="assets"]');
  await page.locator('#assetsForecast summary').waitFor({ state: 'visible' });
  await context.setOffline(true);
  try {
    await page.click(classic ? '#bottomNav [data-tab="log"]' : '#simpleNav [data-simple-tab="home"]');
    await page.locator(warning).waitFor({ state: 'visible' });
    check(`${variant}: forecast warning works offline`, (await page.textContent(warning)).includes('700'));
    await page.locator(warning).getByRole('button', { name: /轉帳補款/ }).click();
    check(`${variant}: transfer presets destination and shortfall`,
      await page.inputValue('#trToAcc') === 'forecast-bank' && await page.inputValue('#trAmt') === '700');
    await closeOverlays(page);
    await page.click(classic ? '#bottomNav [data-tab="assets"]' : '#simpleNav [data-simple-tab="assets"]');
    await page.click('#assetsForecast summary');
    check(`${variant}: assets show forecast source and amount`,
      (await page.textContent('#assetsForecastTimeline')).includes('預警測試房租')
      && (await page.textContent('#assetsForecastTimeline')).includes('800'));
    await page.click('#maskBtn');
    const masked = await page.textContent('#assetsForecastTimeline');
    check(`${variant}: forecast masks amounts and retains account`,
      masked.includes('預警測試活存') && !masked.includes('800') && !(await page.textContent('#assetsForecastWarnings')).includes('700'));
    await page.click('#maskBtn');
  } finally {
    await context.setOffline(false);
  }
}

// Pkg J1 (v2.57.0): 預估股利 — the forecast card and the 持股配息月曆 show estimates derived from last year's dividend
async function checkDividendForecast(page, variant) {
  const editSnapshot = (mode) => page.evaluate(async (m) => {
    const tomorrow = new Date(Date.now() + 86_400_000);
    const next = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(tomorrow);
    const source = `${Number(next.slice(0, 4)) - 1}${next.slice(4)}`.replace('-02-29', '-02-28');
    const stamp = new Date().toISOString();
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('personal-finance-pwa-db');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('kv', 'readwrite');
      const store = transaction.objectStore('kv');
      const get = store.get('snapshot');
      get.onsuccess = () => {
        const snap = get.result;
        const keep = (list) => (list || []).filter((item) => item.id !== 'div-stock' && item.id !== 'div-stock-tx');
        store.put({
          ...snap,
          assetItems: m === 'add' ? [...keep(snap.assetItems), {
            id: 'div-stock', itemName: '股利測試股', ledgerId: 'default', majorType: '資產', subCategory: '台股', liquidity: '中',
            currency: 'TWD', quantityOrAmount: 1000, unitPrice: 100, ticker: '9999', updateMode: '手動快照',
            note: '', createdAt: stamp, updatedAt: stamp,
          }] : keep(snap.assetItems),
          stockTransactions: m === 'add' ? [...keep(snap.stockTransactions), {
            id: 'div-stock-tx', assetId: 'div-stock', date: source, txType: 'cash_dividend', shares: 0, totalAmount: 1234, fee: 0,
            note: '', createdAt: stamp, updatedAt: stamp,
          }] : keep(snap.stockTransactions),
        }, 'snapshot');
      };
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    });
    localStorage.setItem('finance_masked', '0');
    return next.slice(0, 4);
  }, mode);
  const reload = async () => {
    await page.reload({ waitUntil: 'networkidle' });
    await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
  };
  const classic = variant === 'classic';
  const year = await editSnapshot('add');
  // Pkg J2: 近期除息來自唯讀端點（e2e 伺服器的 /api 一律 503，這裡攔截這一支）
  await page.route('**/api/dividend-schedule', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      items: [{ code: '9999', exDate: '2099-01-01', source: 'twse', cashPerShare: 2 }, { code: '1101', exDate: '2099-01-02', source: 'twse', cashPerShare: 1 }],
      tpexDataPresent: false, holdsTaiwanStocks: true,
    }),
  }));
  try {
    await reload();
    await page.click(classic ? '#bottomNav [data-tab="assets"]' : '#simpleNav [data-simple-tab="assets"]');
    await page.locator('#assetsForecast summary').waitFor({ state: 'visible' });
    await page.click('#assetsForecast summary');
    const timeline = await page.textContent('#assetsForecastTimeline');
    check(`${variant}: forecast lists 預估股利`,
      timeline.includes('股利測試股 股利（預估）') && timeline.includes('預估股利') && timeline.includes('不計入最低餘額') && timeline.includes('1,234'), timeline);

    await page.click(classic ? '#bottomNav [data-tab="stocks"]' : '#simpleNav [data-simple-tab="stocks"]');
    const select = page.locator('#stocksDividendCard select.div-year-select');
    if (classic) {
      await select.waitFor({ state: 'visible' });
      const layout = await page.evaluate(() => {
        const section = document.getElementById('stocksAnalyticsSection');
        const list = document.getElementById('stocksPortfolioList');
        return { open: section.open, hidden: section.hidden, sectionBottom: section.getBoundingClientRect().bottom,
          listTop: list.getBoundingClientRect().top, summary: getComputedStyle(document.getElementById('stocksAnalyticsSummary')).display };
      });
      check('classic: stock analytics stay above the holdings list, without a fold',
        layout.open && !layout.hidden && layout.listTop > layout.sectionBottom && layout.summary === 'none', JSON.stringify(layout));
    } else {
      // v2.64.0（Pkg M3 §5.1）：持股清單先出現，分析區移到下方並預設收合
      await page.locator('#stocksAnalyticsSection').waitFor({ state: 'visible' });
      check('simple: holdings list comes before the collapsed analytics section', await page.evaluate(() => {
        const section = document.getElementById('stocksAnalyticsSection');
        const list = document.getElementById('stocksPortfolioList');
        return !section.open && list.getBoundingClientRect().bottom <= section.getBoundingClientRect().top;
      }));
      check('simple: duplicate refresh and dividend tax buttons are hidden on stocks',
        !(await page.locator('#stocksRefreshMarketBtn').isVisible()) && !(await page.locator('#openDividendTaxBtn').isVisible()));
      await page.click('#stocksAnalyticsSummary');
      check('simple: opening the analytics section is remembered',
        await page.evaluate(() => localStorage.getItem('finance_stocks_analytics_open_v1')) === '1');
    }
    await select.waitFor({ state: 'visible' });
    await select.selectOption(year);
    const card = await page.textContent('#stocksDividendCard');
    check(`${variant}: 配息月曆 shows the estimate`,
      card.includes('含預估') && card.includes('預估') && card.includes('1,234') && card.includes('僅供參考'), card);
    check(`${variant}: 近期除息 lists the held stock only, with an estimate and the 上櫃 note`,
      card.includes('近期除息') && card.includes('股利測試股') && card.includes('每股 2 元（稅前）') && card.includes('2,000')
      && !card.includes('1101') && card.includes('上櫃股票的除息資料'), card);
    // 只有管理員能設定 Worker secret。這個 e2e 沒有登入（不是管理員），所以只顯示「暫時無法取得」，沒有設定說明連結
    check(`${variant}: 上櫃說明不對一般成員顯示設定連結`,
      card.includes('上櫃股票的除息資料暫時無法取得') && (await page.locator('#stocksDividendCard a', { hasText: '查看設定說明' }).count()) === 0, card);
    check(`${variant}: 配息月曆 draws a projected bar`, (await page.locator('#stocksDividendCard .div-bar-fill-projected').count()) > 0);
  } finally {
    await page.unroute('**/api/dividend-schedule');
    await editSnapshot('remove');
    await reload();
  }
}

// Pkg K0（SDD_stocks_tab_split.md §2）：持股頁各視窗的 e2e 安全網，拆分 stocksTab.ts 前後行為必須一致
async function checkStocksTab(page, variant) {
  const classic = variant === 'classic';
  const HOLD = 'k0-stock';
  const WATCH = 'k0-watch';
  const editSnapshot = (mode) => page.evaluate(async ({ m, hold, watch }) => {
    const stamp = new Date().toISOString();
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('personal-finance-pwa-db');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('kv', 'readwrite');
      const store = transaction.objectStore('kv');
      const get = store.get('snapshot');
      get.onsuccess = () => {
        const snap = get.result;
        const assets = (snap.assetItems || []).filter((item) => item.id !== hold && item.id !== watch);
        const txs = (snap.stockTransactions || []).filter((tx) => tx.assetId !== hold && tx.assetId !== watch);
        const base = { ledgerId: 'default', majorType: '資產', subCategory: '台股', liquidity: '高流動', currency: 'TWD',
          updateMode: '手動快照', note: '', createdAt: stamp, updatedAt: stamp };
        store.put({
          ...snap,
          assetItems: m === 'add' ? [...assets,
            { ...base, id: hold, itemName: 'K0測試股', ticker: '9998', quantityOrAmount: 1000, unitPrice: 120, costBasis: 100000 },
            { ...base, id: watch, itemName: 'K0觀察股', ticker: '9997', quantityOrAmount: 0, unitPrice: 50, isWatchlist: true },
          ] : assets,
          stockTransactions: txs,
        }, 'snapshot');
      };
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    });
    localStorage.setItem('finance_masked', '0');
    localStorage.setItem('finance_stock_card_mode', 'list');
  }, { m: mode, hold: HOLD, watch: WATCH });
  const reload = async () => {
    await page.reload({ waitUntil: 'networkidle' });
    await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
  };
  const modalText = async () => (await page.textContent('#modalBody')) || '';
  const modalTitle = async () => (await page.textContent('#modalTitle')) || '';
  const modal = page.locator('#modalBody');
  const card = () => page.locator('#stocksPortfolioList .stock-card').filter({ hasText: 'K0測試股' });
  const closeModalNow = async () => {
    if (await isOpen(page, 'modalBackdrop')) await page.click('#closeModalBtn');
    await page.waitForTimeout(150);
  };

  await editSnapshot('add');
  try {
    await reload();
    await page.click(classic ? '#bottomNav [data-tab="stocks"]' : '#simpleNav [data-simple-tab="stocks"]');
    await card().waitFor({ state: 'visible' });

    // 1. 持股卡片
    const cardText = (await card().textContent()) || '';
    check(`${variant}: K0 holding card shows name, shares and market value`,
      cardText.includes('K0測試股') && cardText.includes('持有 1,000 股') && cardText.includes('120,000'), cardText);

    // 2. 翻牌
    await page.click('#stockCardModeToggle [data-card-mode="flip"]');
    const scene = page.locator('#stocksPortfolioList .stock-flip-scene').filter({ hasText: 'K0測試股' });
    await scene.waitFor({ state: 'visible' });
    await scene.locator('.stock-flip-front').click();
    await page.waitForTimeout(150);
    const flipped = await scene.locator('.stock-flip-inner').evaluate((n) => n.classList.contains('is-flipped'));
    const backText = (await scene.locator('.stock-flip-back').textContent()) || '';
    await scene.locator('.stock-flip-back .flip-top-row').click();
    await page.waitForTimeout(150);
    const unflipped = await scene.locator('.stock-flip-inner').evaluate((n) => !n.classList.contains('is-flipped'));
    check(`${variant}: K0 flip card turns over to the metrics and back`,
      flipped && backText.includes('配息扣成本') && unflipped, backText);
    await page.click('#stockCardModeToggle [data-card-mode="list"]');
    await card().waitFor({ state: 'visible' });

    // 3. 買進（單價模式）
    await card().getByRole('button', { name: '+ 加碼' }).click();
    await modal.getByRole('button', { name: '輸入每股成交價（如 39）' }).click();
    await page.fill('#trShares', '100');
    await page.fill('#trAmount', '110');
    const buyPreview = (await modal.locator('.stock-live-preview').filter({ hasText: '總投入' }).textContent()) || '';
    check(`${variant}: K0 buy preview shows shares after buying and the new average`,
      buyPreview.includes('買後持有 1,100 股') && buyPreview.includes('新均價 100.91/股'), buyPreview);
    await modal.getByRole('button', { name: '確認加碼並累算成本' }).click();
    await page.waitForTimeout(300);
    check(`${variant}: K0 buy updates the card to 1,100 shares`,
      !(await isOpen(page, 'modalBackdrop')) && ((await card().textContent()) || '').includes('持有 1,100 股'),
      (await card().textContent()) || '');

    // 4. 賣出（單價模式，超賣警告，不送出）
    await card().getByRole('button', { name: '賣出' }).click();
    await modal.getByRole('button', { name: '輸入每股賣出價' }).click();
    await page.fill('#trAmount', '130');
    await page.fill('#trShares', '2000');
    const warn = modal.locator('.stock-warn-box');
    const oversellWarn = await warn.isVisible() && ((await warn.textContent()) || '').includes('超過目前持有股數');
    await page.fill('#trShares', '100');
    const sellPreview = (await modal.locator('.stock-live-preview').filter({ hasText: '實拿' }).textContent()) || '';
    check(`${variant}: K0 sell warns on overselling, then previews realized P&L`,
      oversellWarn && !(await warn.isVisible()) && sellPreview.includes('預估本次已實現損益'), sellPreview);
    await closeModalNow();

    // 5. 配息：現金（有成本 → 回本試算）與股票配股
    await card().getByRole('button', { name: '配息/配股' }).click();
    await page.fill('#dvCashVal', '5000');
    const divPreview = modal.locator('.stock-live-preview').last();
    const cashText = (await divPreview.textContent()) || '';
    await modal.getByRole('button', { name: '📈 股票配股（增股數）' }).click();
    const stockEmpty = (await divPreview.textContent()) || '';
    await page.fill('#dvStockVal', '50');
    const stockText = (await divPreview.textContent()) || '';
    check(`${variant}: K0 cash dividend previews cost recovery`,
      cashText.includes('實領 NT$ 5,000 → 未回本成本') && cashText.includes('（回本'), cashText);
    check(`${variant}: K0 stock dividend previews the new share count`,
      stockEmpty.includes('股票配股會增加持有股數') && stockText.includes('配得 +50 股 → 總股數 1,100 → 1,150 股'),
      `${stockEmpty} | ${stockText}`);
    await closeModalNow();

    // 6. 交易歷史
    await card().getByRole('button', { name: '明細 (1)' }).click();
    const history = await modalText();
    check(`${variant}: K0 history lists the buy`, history.includes('買入加碼') && history.includes('+100 股'), history);

    // 7. 編輯持股：成本單位切成每股均價
    await modal.getByRole('button', { name: '編輯期初/設定' }).click();
    await modal.getByRole('button', { name: '輸入總投入成本（如 39000）' }).click();
    await modal.getByRole('button', { name: '輸入每股均價（如 39）' }).click();
    const costPreview = (await modal.locator('.stock-live-preview').filter({ hasText: '換算' }).textContent()) || '';
    check(`${variant}: K0 baseline modal converts the per-share cost`,
      (await modalTitle()).includes('K0測試股') && (await page.inputValue('#stCostVal')) === '100'
      && costPreview.includes('總成本 NT$ 100,000'), costPreview);
    await closeModalNow();

    // 8. 觀察清單編輯
    await page.click('#stocksSubtabBar [data-stocks-sub="watchlist"]');
    const watchCard = page.locator('#stocksWatchlistList .stock-card').filter({ hasText: 'K0觀察股' });
    await watchCard.getByRole('button', { name: '編輯' }).click();
    check(`${variant}: K0 watchlist edit modal`,
      (await modalTitle()) === '編輯觀察標的 · K0觀察股' && (await page.inputValue('#wlTicker')) === '9997'
      && (await page.inputValue('#wlName')) === 'K0觀察股', await modalTitle());
    await closeModalNow();
    await page.click('#stocksSubtabBar [data-stocks-sub="holdings"]');
    await card().waitFor({ state: 'visible' });

    // 9. 快速分類 → 分類管理 → 完成
    await card().locator('.stock-cat-btn').click();
    const pickerTitle = await modalTitle();
    await modal.getByRole('button', { name: '管理所有分類與批次設定持股' }).click();
    const managerTitle = await modalTitle();
    await modal.getByRole('button', { name: '完成並檢視「持股分類」圖表' }).click();
    await page.waitForTimeout(200);
    check(`${variant}: K0 category picker and manager open, 完成 closes and re-renders`,
      pickerTitle === '設定持股分類 · K0測試股' && managerTitle === '持股分類管理與快速標記'
      && !(await isOpen(page, 'modalBackdrop')) && await card().isVisible(), `${pickerTitle} | ${managerTitle}`);

    // 10. 手機寬度沒有水平捲軸
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${variant}: K0 stocks tab has no horizontal scroll`, overflow <= 0, String(overflow));
  } finally {
    await closeModalNow();
    await editSnapshot('remove');
    await reload();
  }
}

// v2.35.0: 現金與活存頁 — from 資產 and from a forecast warning; list → detail → back, no horizontal scroll on phones
async function checkCashAccounts(page, variant) {
  const classic = variant === 'classic';
  const noHScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  await page.click(classic ? '#bottomNav [data-tab="assets"]' : '#simpleNav [data-simple-tab="assets"]');
  await page.click(classic ? '#savingsViewAllBtn' : '#simpleAccountsRow');
  await page.locator('#accountsList').waitFor({ state: 'visible' });
  check(`${variant}: accounts page opens from assets`, (await activeTab(page)) === 'tab-accounts');
  const listText = await page.textContent('#accountsList');
  check(`${variant}: accounts list shows accounts and the 30-day warning`,
    listText.includes('預警測試活存') && listText.includes('備用活存') && listText.includes('未來 30 天'));
  check(`${variant}: assets nav stays highlighted on the accounts page`, await page.evaluate((c) =>
    document.querySelector(c ? '#bottomNav [data-tab="assets"]' : '#simpleNav [data-simple-tab="assets"]')?.classList.contains('active') === true, classic));
  check(`${variant}: accounts list does not widen the page`, await noHScroll());
  const totalGap = await page.evaluate(() => {
    const total = document.getElementById('accountsTotalCard').getBoundingClientRect();
    const first = document.querySelector('#accountsList .account-card').getBoundingClientRect();
    return Math.round(first.top - total.bottom);
  });
  check(`${variant}: summary card is spaced like the other cards`, totalGap >= 10, `${totalGap}px`);
  await page.click('#accountsList [data-account-id="forecast-bank"]');
  await page.locator('#accountDetailCard').waitFor({ state: 'visible' });
  check(`${variant}: tapping a card opens the account detail`,
    (await page.textContent('#accountsTitle')) === '預警測試活存' && await isVisible(page, 'accountActivityCard'));
  check(`${variant}: account detail does not widen the page`, await noHScroll());
  await page.click('#tab-accounts [data-accounts-back]');
  check(`${variant}: back returns to the account list`, await isVisible(page, 'accountsList'));
  await page.click('#tab-accounts [data-accounts-back]');
  check(`${variant}: back again returns to assets`, (await activeTab(page)) === 'tab-assets');

  const warning = classic ? '#logForecastWarnings' : '#homeForecastWarnings';
  await page.click(classic ? '#bottomNav [data-tab="log"]' : '#simpleNav [data-simple-tab="home"]');
  await page.locator(warning).getByRole('button', { name: '查看帳戶' }).click();
  await page.locator('#accountDetailCard').waitFor({ state: 'visible' });
  check(`${variant}: forecast warning links to the account detail`,
    (await activeTab(page)) === 'tab-accounts' && (await page.textContent('#accountsTitle')) === '預警測試活存');
  await page.click('#tab-accounts [data-accounts-back]');
  await page.click('#tab-accounts [data-accounts-back]');
  check(`${variant}: back from a linked detail returns to where it was opened`,
    (await activeTab(page)) === (classic ? 'tab-log' : 'tab-home'));
}

// v2.36.0: 金額欄位的幣別換算 — JPY 活存存入用台幣換算，日圓取整數、備註附上換算資訊，手機不出現橫向捲動
async function checkFxConvert(page, variant) {
  const classic = variant === 'classic';
  await page.evaluate(async () => {
    const stamp = new Date().toISOString();
    const request = indexedDB.open('personal-finance-pwa-db');
    await new Promise((resolve, reject) => {
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction('kv', 'readwrite');
        const store = transaction.objectStore('kv');
        const snapshot = store.get('snapshot');
        snapshot.onsuccess = () => {
          const snap = snapshot.result;
          const jpy = {
            itemName: '日圓活存', id: 'fx-jpy', ledgerId: 'default', majorType: '資產',
            subCategory: '活存', liquidity: '高', isLinkedSavings: true, isDefaultSavings: false,
            currency: 'JPY', quantityOrAmount: 1000, unitPrice: 1, ticker: '', updateMode: '手動快照',
            note: '', createdAt: stamp, updatedAt: stamp,
          };
          store.put({
            ...snap,
            assetItems: [...snap.assetItems.filter((a) => a.id !== 'fx-jpy'), jpy],
            settings: {
              ...snap.settings, enabledCurrencies: ['TWD', 'JPY'],
              fxRates: { ...(snap.settings.fxRates || {}), JPY: 0.215 }, fxUpdatedAt: stamp,
            },
          }, 'snapshot');
        };
        transaction.oncomplete = () => { db.close(); resolve(); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
      };
    });
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
  const noHScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

  await page.click(classic ? '#bottomNav [data-tab="assets"]' : '#simpleNav [data-simple-tab="assets"]');
  await page.click(classic ? '#savingsViewAllBtn' : '#simpleAccountsRow');
  await page.click('#accountsList [data-account-id="fx-jpy"]');
  await page.locator('#accountDetailCard').getByRole('button', { name: '存入／轉出' }).click();
  await page.fill('#adjNote', '旅費');
  await page.click('#adjAmt ~ .fx-convert-btn');
  const panel = page.locator('#modalBody .fx-convert-panel');
  await panel.waitFor({ state: 'visible' });
  check(`${variant}: converter defaults to TWD for a JPY field`,
    await panel.locator('.fx-convert-from').inputValue() === 'TWD' && (await panel.textContent()).includes('JPY'));
  await panel.locator('.fx-convert-amount').fill('10000');
  check(`${variant}: converter panel does not widen the page`, await noHScroll());
  await panel.locator('.fx-convert-apply').click();
  const amount = await page.inputValue('#adjAmt');
  const note = await page.inputValue('#adjNote');
  check(`${variant}: TWD 10,000 converts to whole yen`, amount === '46512', amount);
  check(`${variant}: conversion info is appended to the note`,
    note.startsWith('旅費｜換算：') && note.endsWith('（1 TWD = 4.6512 JPY）'), note);
  check(`${variant}: panel closes after applying`, !(await panel.isVisible()));
  await closeOverlays(page);

  if (classic) {
    await page.click('#bottomNav [data-tab="log"]');
    await page.click('#logSubtabBar [data-log-sub="entry"]');
    await page.click('#logCurrencySeg [data-curr="JPY"]');
    await page.click('#amountInput ~ .fx-convert-btn');
    const logPanel = page.locator('.amount-box + .fx-convert-panel');
    await logPanel.waitFor({ state: 'visible' });
    check('classic: log amount converter follows the selected currency',
      (await logPanel.locator('.fx-convert-title').textContent()).includes('JPY'));
    await logPanel.getByRole('button', { name: '取消' }).click();
    await page.click('#logCurrencySeg [data-curr="TWD"]');
  }
}

// iOS zooms the page when a field under 16px gets focus and does not zoom back: on touch devices every field must be ≥ 16px
async function checkTouchFieldSizes(browser, variant) {
  const { context, page } = await openApp(browser, variant, { hasTouch: true, isMobile: true });
  try {
    if (variant === 'simple') await page.click('#simpleAddBtn');
    await page.waitForTimeout(300);
    const small = await page.evaluate(() => [...document.querySelectorAll('input, select, textarea')]
      .filter((n) => !['checkbox', 'radio', 'hidden', 'file', 'range', 'color'].includes(n.type))
      .filter((n) => parseFloat(getComputedStyle(n).fontSize) < 16)
      .map((n) => `${n.id || n.className} ${getComputedStyle(n).fontSize}`));
    check(`${variant}: every field is at least 16px on touch devices (no iOS focus zoom)`, small.length === 0, small.join(', '));
  } finally {
    await context.close();
  }
}

// v2.37.0: AI 草稿的連動帳戶 — 沒提到時跟記帳表單目前選的一樣，「現金」不連動，預覽卡上可以直接改
async function checkAiAccountChoice(page, variant) {
  if (variant === 'simple') await page.click('#simpleAddBtn');
  else {
    await page.click('#bottomNav [data-tab="log"]');
    await page.click('#logSubtabBar [data-log-sub="entry"]');
  }
  await page.locator('#logSavingsChips button', { hasText: '備用活存' }).click();
  await page.fill('#aiQuickEntryInput', '連動測試');
  await page.press('#aiQuickEntryInput', 'Enter');
  await page.waitForFunction(() => document.querySelectorAll('#aiQuickEntryList [data-ai-draft]').length === 2, null, { timeout: 5000 });
  const active = () => page.$$eval('#aiQuickEntryList [data-ai-draft]', (cards) =>
    cards.map((c) => c.querySelector('.ai-draft-accounts .chip-btn.active')?.textContent || ''));
  const [first, second] = await active();
  check(`${variant}: AI draft without a payment method follows the entry form's account`, first === '備用活存', first);
  check(`${variant}: AI draft paid in cash is not linked`, second === '不連動', second);
  await page.click('#aiQuickEntryList [data-ai-draft="0"] [data-account-choice="forecast-bank"]');
  const [changed] = await active();
  check(`${variant}: account can be changed on the AI preview card`, changed === '預警測試活存', changed);
  check(`${variant}: account chips do not widen the page`, await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
  await page.locator('#aiQuickEntryList .ai-qe-footer button', { hasText: '清除' }).click();
  await page.locator('#logSavingsChips button', { hasText: '不連動' }).click();
  await page.fill('#aiQuickEntryInput', '連動測試');
  await page.press('#aiQuickEntryInput', 'Enter');
  await page.waitForFunction(() => document.querySelectorAll('#aiQuickEntryList [data-ai-draft]').length === 2, null, { timeout: 5000 });
  const [unlinked] = await active();
  check(`${variant}: choosing 不連動 in the form makes AI drafts unlinked by default`, unlinked === '不連動', unlinked);
  await page.locator('#aiQuickEntryList .ai-qe-footer button', { hasText: '清除' }).click();
  await closeOverlays(page);
}

async function checkBillAlertSetting(page, variant) {
  let prefs = { dailyReminder: true, reminderHour: 21, budgetAlert: true, billAlert: true };
  await page.evaluate(() => {
    Object.defineProperty(Notification, 'permission', { configurable: true, value: 'granted' });
    Object.defineProperty(navigator.serviceWorker, 'ready', {
      configurable: true,
      value: Promise.resolve({
        pushManager: { getSubscription: async () => ({ endpoint: 'https://push.example.test/device' }) },
      }),
    });
  });
  await page.route('**/api/push/config', (route) => route.fulfill({ json: { available: true, publicKey: 'test-public-key' } }));
  await page.route('**/api/push/subscription/status', (route) => route.fulfill({ json: { subscribed: true, prefs } }));
  await page.route('**/api/push/subscription/prefs', (route) => {
    prefs = route.request().postDataJSON().prefs;
    return route.fulfill({ json: { prefs } });
  });
  if (variant === 'classic') await page.click('#securityBtn');
  else {
    await page.click('#simpleMoreBtn');
    await clickMoreRow(page, 'settings');
  }
  const toggle = page.getByRole('radiogroup', { name: '帳單與到期提醒' });
  await toggle.getByRole('radio', { name: '關', exact: true }).click();
  await toggle.locator('[aria-checked="true"]').filter({ hasText: '關' }).waitFor({ state: 'visible' });
  check(`${variant}: bill alert switch saves the device preference`, prefs.billAlert === false && prefs.budgetAlert === true);
  await closeOverlays(page);
}

async function checkAffordability(context, page, variant) {
  const calls = [];
  await page.route('**/api/ai/affordability', (route) => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: {
      recommendation: 'next_month', comment: '可先等預算寬鬆再買。還差 500 元。', usedToday: 1, dailyLimit: 60,
    } });
  });
  if (variant === 'classic') {
    await page.click('#bottomNav [data-tab="log"]');
    await page.click('#logSubtabBar [data-log-sub="entry"]');
  } else {
    await page.click('#simpleNav [data-simple-tab="home"]');
  }
  // Cold offline imports are exercised with a real Service Worker in pwa-offline.e2e.mjs.
  await page.click(variant === 'classic' ? '#entryAffordabilityBtn' : '#homeAffordabilityBtn');
  const form = page.locator('#affordabilityForm');
  await form.waitFor({ state: 'visible' });
  await context.setOffline(true);
  try {
    await form.getByLabel('品項').fill('私密測試用品');
    await form.getByLabel('金額').fill('1200');
    await form.getByRole('button', { name: '試算影響' }).click();
    try {
      await page.locator('#affordabilityResult table').waitFor({ state: 'visible', timeout: 3000 });
    } catch (error) {
      throw new Error(`試算未顯示：${await page.locator('#toast').textContent()}`, { cause: error });
    }
    check(`${variant}: affordability compares payment plans offline without an AI call`, calls.length === 0);
  } finally {
    await context.setOffline(false);
  }

  const result = page.locator('#affordabilityResult');
  await result.getByRole('button', { name: '請小狗給建議' }).click();
  await result.getByRole('status').filter({ hasText: '下個月再買' }).waitFor();
  check(`${variant}: advice sends one anonymized request and suppresses generated amounts`,
    calls.length === 1 && !JSON.stringify(calls[0]).includes('私密測試用品')
    && !(await result.getByRole('status').textContent()).includes('500'));
  if (variant === 'classic') {
    await result.getByLabel('要帶入的方案').selectOption('3');
    await result.getByRole('button', { name: /決定買了/ }).click();
    check('classic: buy handoff prefills the first payment in the real entry form',
      await page.inputValue('#itemNameInput') === '私密測試用品' && await page.inputValue('#amountInput') === '400');
  } else {
    await result.getByRole('button', { name: /忍住了/ }).click();
    await page.locator('#memoSheet.editing').waitFor({ state: 'visible' });
    check('simple: skip handoff opens a savings memo draft',
      (await page.inputValue('#memoTitleInput')).includes('私密測試用品')
      && (await page.inputValue('#memoBodyInput')).includes('1,200'));
    await page.click('#memoBackBtn');
  }
}

async function checkStockScreenshot(page, variant) {
  let calls = 0;
  await page.route('**/api/ai/stock-tx', (route) => {
    calls += 1;
    return route.fulfill({ json: {
      transactions: [
        { ticker: '2330', market: 'TW', txType: 'sell', date: '113/12/06',
          shares: 2, grossAmount: 600, fee: 10, tax: 5, currency: 'TWD' },
        { ticker: '2330.TW', market: 'TW', txType: 'buy', date: '113/12/04',
          shares: 5, grossAmount: 1000, fee: 20, tax: 0, currency: 'TWD' },
        { ticker: '2330', market: 'TW', txType: 'cash_dividend', date: '113/12/05',
          shares: null, grossAmount: 90, fee: 0, tax: 10, currency: 'TWD' },
      ],
      usedToday: 1, dailyLimit: 60,
    } });
  });
  await page.click(variant === 'classic'
    ? '#bottomNav [data-tab="stocks"]' : '#simpleNav [data-simple-tab="stocks"]');
  const button = page.locator('#stockScreenshotBtn');
  await button.waitFor();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
  await chooser.setFiles({ name: 'brokerage.png', mimeType: 'image/png', buffer: TINY_PNG });
  const drafts = page.locator('.brokerage-draft');
  const buy = drafts.nth(1);
  const dividend = drafts.nth(2);
  await dividend.waitFor();
  check(`${variant}: one screenshot produces separate buy, sell and dividend previews`,
    calls === 1 && await drafts.count() === 3 && await buy.getByLabel('日期').inputValue() === '2024-12-04'
    && (await buy.textContent()).includes('1,020') && (await dividend.textContent()).includes('80')
    && (await drafts.first().textContent()).includes('585'));
  await buy.getByRole('checkbox', { name: '新增持股並入帳' }).check();
  await buy.getByLabel('新持股名稱').fill('券商台積電');
  await buy.getByLabel('流水帳／活存連動').selectOption(':cashflow');
  await dividend.getByRole('checkbox', { name: '新增持股並入帳' }).check();
  await page.getByRole('button', { name: '確認寫入所選交易' }).click();
  try {
    await page.locator('#toast').filter({ hasText: '已寫入 3 筆券商交易。' }).waitFor({ timeout: 8000 });
  } catch (error) {
    throw new Error(`券商草稿入帳失敗：${await page.locator('#toast').textContent()}`, { cause: error });
  }
  const saved = await page.evaluate(async () => {
    const snapshot = await new Promise((resolve, reject) => {
      const request = indexedDB.open('personal-finance-pwa-db');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const get = db.transaction('kv', 'readonly').objectStore('kv').get('snapshot');
        get.onerror = () => { db.close(); reject(get.error); };
        get.onsuccess = () => { db.close(); resolve(get.result); };
      };
    });
    const holdings = snapshot.assetItems.filter((entry) => entry.ticker === '2330.TW');
    const transactions = snapshot.stockTransactions.filter((entry) => entry.assetId === holdings[0]?.id);
    const purchase = transactions.find((entry) => entry.txType === 'buy');
    return {
      holdings, purchase, dividend: transactions.find((entry) => entry.txType === 'cash_dividend'),
      sale: transactions.find((entry) => entry.txType === 'sell'),
      cashflow: snapshot.cashflowLogs.find((entry) => entry.id === purchase?.linkedCashflowId),
    };
  });
  check(`${variant}: confirmation reuses one holding and creates only the chosen cashflow`,
    saved.holdings.length === 1 && saved.holdings[0].itemName === '券商台積電'
    && saved.purchase?.totalAmount === 1020 && saved.purchase?.fee === 20 && saved.cashflow?.amount === 1020
    && saved.sale?.totalAmount === 585 && saved.sale?.fee === 15 && !saved.sale?.linkedCashflowId
    && saved.dividend?.totalAmount === 80 && saved.dividend?.fee === 10 && !saved.dividend?.linkedCashflowId);
}

async function checkMonthlyWrapped(page, variant) {
  const classic = variant === 'classic';
  await page.evaluate((useShare) => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (value, ...args) {
      if (this.canvas.closest('.monthly-wrapped')) {
        this.canvas.dataset.drawnText = (this.canvas.dataset.drawnText || '') + '|' + value;
      }
      return fillText.call(this, value, ...args);
    };
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => useShare });
    Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ files }) => {
      window.sharedWrapped = { name: files[0].name, type: files[0].type };
    } });
  }, !classic);
  let selectedMonth = '';
  if (classic) {
    await page.click('#bottomNav [data-tab="overview"]');
    await page.click('#prevMonthBtn');
    selectedMonth = await page.locator('#overviewMonthLabel').textContent();
    await page.click('#overviewMonthlyWrappedBtn');
  } else {
    await page.click('#simpleMoreBtn');
    await clickMoreRow(page, 'monthly_wrapped');
  }
  const dialog = page.locator('.monthly-wrapped');
  const canvas = dialog.locator('canvas');
  const privacy = dialog.getByRole('checkbox', { name: '隱藏絕對金額' });
  const share = dialog.getByRole('button', { name: '分享圖片' });
  await canvas.waitFor();
  const renderState = () => canvas.evaluate((node) => ({
    text: node.dataset.drawnText, pixel: [...node.getContext('2d').getImageData(0, 0, 1, 1).data],
  }));
  const first = await renderState();
  check(`${variant}: review has the selected month and omits amounts by default`,
    await privacy.isChecked() && first.text.includes('真實儲蓄率') && !first.text.includes('NT$')
    && (!classic || (await page.locator('#modalTitle').textContent()).startsWith(selectedMonth)));
  await dialog.getByLabel('底圖').selectOption('dark');
  await canvas.waitFor();
  check(`${variant}: dark theme changes the PNG background`, String((await renderState()).pixel) !== String(first.pixel));
  await privacy.uncheck();
  await canvas.waitFor();
  check(`${variant}: opting in draws private amounts`, (await renderState()).text.includes('收入 NT$'));
  await canvas.evaluate((node) => { node.dataset.drawnText = ''; });
  await privacy.check();
  await canvas.waitFor();
  check(`${variant}: re-enabling privacy replaces the PNG`, !(await renderState()).text.includes('NT$'));
  if (classic) {
    const [download] = await Promise.all([
      page.waitForEvent('download'), dialog.getByRole('button', { name: '下載 PNG' }).click(),
    ]);
    const png = readFileSync(await download.path());
    check('classic: download produces a 1080 × 1440 PNG when sharing is unavailable',
      !(await share.isVisible()) && download.suggestedFilename().includes(selectedMonth)
      && png.subarray(1, 4).toString() === 'PNG' && png.readUInt32BE(16) === 1080 && png.readUInt32BE(20) === 1440);
  } else {
    await share.click();
    const sent = await page.evaluate(() => window.sharedWrapped);
    check('simple: Web Share receives the rendered PNG file', sent?.type === 'image/png' && sent.name.endsWith('.png'));
  }
  await closeOverlays(page);
  if (!classic) {
    const [year, month] = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit',
    }).format(new Date()).split('-').map(Number);
    await page.clock.setFixedTime(new Date(Date.UTC(year, month, 0, 6)));
    await page.click('#simpleNav [data-simple-tab="home"]');
    if (await isVisible(page, 'homeCurrentMonthBtn')) await page.click('#homeCurrentMonthBtn');
    await page.click('#homeMonthlyWrappedBtn');
    check('simple: last-day home entry opens the review', await isOpen(page, 'modalBackdrop'));
    await closeOverlays(page);
  }
}

async function checkMobileFilterReset(browser, variant) {
  const { context, page } = await openApp(browser, variant, {
    viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true,
  });
  try {
    const classic = variant === 'classic';
    await page.click(classic ? '#bottomNav [data-tab="log"]' : '#simpleNav [data-simple-tab="log"]');
    if (classic) await page.click('#logSubtabBar [data-log-sub="ledger"]');
    await page.click('#ledgerModeToggle [data-ledger-mode="calendar"]');
    // v2.64.0（Pkg M3 §5.3）：簡潔版預設「本月」時日期範圍列收在「篩選」裡
    if (!classic) await page.click('#ledgerFilterToggleBtn');
    await page.click('#ledgerDatePresetRow [data-date-preset="custom"]');
    const startDate = page.locator('#ledgerDateFromInput');
    await startDate.fill('2026-01-01');
    await page.locator('#ledgerSearchSummaryBar').waitFor({ state: 'visible' });
    const reset = page.locator('#ledgerResetFiltersBtn');
    await reset.scrollIntoViewIfNeeded();
    const before = await reset.evaluate((button) => button.getBoundingClientRect().top);
    await reset.tap();
    const layout = await reset.evaluate((button) => {
      const root = document.documentElement;
      return {
        top: button.getBoundingClientRect().top,
        atScrollLimit: window.scrollY <= 1 || window.scrollY + window.innerHeight >= root.scrollHeight - 1,
        width: root.clientWidth,
        scrollWidth: root.scrollWidth,
        focused: document.activeElement === button,
      };
    });
    check(`${variant}: mobile reset clears filters and keeps the drawer in place`,
      await reset.isVisible() && layout.focused && (Math.abs(layout.top - before) <= 2 || layout.atScrollLimit)
      && layout.scrollWidth === layout.width && await startDate.inputValue() === ''
      && await page.locator('#ledgerCalendarMode').isVisible()
      && await page.locator('#ledgerDatePresetRow [data-date-preset="month"]').evaluate((button) => button.classList.contains('active')),
    JSON.stringify({ before, ...layout }));
    check(`${variant}: mobile search and date controls use 16 px text`,
      await startDate.evaluate((input) => getComputedStyle(input).fontSize) === '16px'
      && await page.locator('#ledgerSearchInput').evaluate((input) => getComputedStyle(input).fontSize) === '16px');
  } finally {
    await context.close();
  }
}

// v2.49.0: deep link /?action=add-expense opens the entry form with 日常花費 and strips ?action= from URL
async function checkQuickActionDeepLink(browser, variant) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await context.addInitScript((v) => {
    localStorage.setItem('finance_ui_variant', v);
    localStorage.setItem('finance_last_account_v1', JSON.stringify({ id: 'e2e-user', username: 'e2e', displayName: 'E2E' }));
  }, variant);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(base + '/?action=add-expense', { waitUntil: 'networkidle' });
    await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
    await page.waitForTimeout(350);
    const formVisible = await isVisible(page, 'expenseForm');
    const activeType = await page.evaluate(() => document.querySelector('#logTypeChips .chip-btn.active')?.dataset?.type || '');
    const search = await page.evaluate(() => window.location.search);
    check(`${variant}: ?action=add-expense shows entry form`, formVisible);
    check(`${variant}: ?action=add-expense selects 日常花費`, activeType === '日常花費', activeType);
    check(`${variant}: ?action=add-expense clears URL query`, !search.includes('action='), search);
    check(`${variant}: ?action=add-expense no page errors`, errors.length === 0, errors.join(' | '));
  } finally {
    await context.close();
  }
}

// v2.50.0 & v2.51.0: auto category rules modal + e-invoice CSV import wizard (both variants)
async function checkCategoryRulesAndEinvoice(page, variant) {
  const fixturePath = resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures/einvoice/mof-pipe-utf8.csv');
  // 1. Open Auto Category Rules modal
  if (variant === 'classic') {
    await page.click('#bottomNav .nav-btn[data-tab="log"]');
    await page.click('#logSubtabBar [data-log-sub="entry"]');
    await page.click('#openCategoryRulesBtn');
  } else {
    await page.click('#simpleMoreBtn');
    await clickMoreRow(page, 'category_rules');
  }
  await page.locator('#categoryRuleForm').waitFor({ state: 'visible' });
  await page.fill('#crKeywordInput', '全聯');
  await page.selectOption('#crCategorySelect', '日用品');
  await page.click('#crSaveRuleBtn');
  await page.waitForTimeout(200);
  await page.fill('#crTestInput', '全聯實業股份有限公司');
  const testOut = await page.textContent('#crTestResult');
  check(`${variant}: category rule live test matches 全聯`, (testOut || '').includes('日用品'), testOut || '');
  await closeOverlays(page);

  // 2. Open E-Invoice Import wizard, load fixture, check 4 tabs, commit, verify ledger updated
  if (variant === 'classic') {
    await page.click('#bottomNav .nav-btn[data-tab="log"]');
    await page.click('#logSubtabBar [data-log-sub="ledger"]');
    await page.click('#ledgerEinvoiceImportBtn');
  } else {
    await page.click('#simpleMoreBtn');
    await clickMoreRow(page, 'einvoice_import');
  }
  await page.locator('#einvoicePickFileBtn').waitFor({ state: 'visible' });
  await page.setInputFiles('#einvoiceFileInput', fixturePath);
  await page.locator('#einvoicePreviewTabs').waitFor({ state: 'visible' });
  const tabKeys = await page.$$eval('#einvoicePreviewTabs [data-einv-tab]', (bs) => bs.map((b) => b.dataset.einvTab));
  check(`${variant}: einvoice wizard renders 4 preview tabs`, tabKeys.join(',') === 'new,possible,imported,skipped', tabKeys.join(','));

  // v2.72.0（Pkg AC2）：未分類的列按一下交給 AI，一次請求、只送店名
  const aiBtn = page.locator('#einvoiceAiCategorizeBtn');
  const aiBtnText = (await aiBtn.count()) ? await aiBtn.textContent() : '';
  check(`${variant}: einvoice offers AI for the unclassified rows`, (aiBtnText || '').includes('1 筆'), aiBtnText || '(no button)');
  const aiBefore = aiCategorizeRequests.length;
  if (aiBtnText) {
    await aiBtn.click();
    await page.waitForFunction(() => !document.getElementById('einvoiceAiCategorizeBtn'), null, { timeout: 3000 }).catch(() => {});
  }
  const aiReqs = aiCategorizeRequests.slice(aiBefore);
  const sent = JSON.stringify(aiReqs);
  check(`${variant}: einvoice AI sends one request with store names only`,
    aiReqs.length === 1 && aiReqs[0].items?.length === 1 && aiReqs[0].items[0].itemName === '星巴克' && !sent.includes('155') && !sent.includes('美式'), sent);
  const aiRow = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#einvoicePreviewList .einv-row')].find((r) => r.textContent.includes('星巴克'));
    return row ? `${row.querySelector('.einv-src-badge')?.textContent}|${row.querySelector('.einv-cat-select')?.value}` : '';
  });
  check(`${variant}: einvoice AI result is applied and labelled`, aiRow === '✨ AI|餐飲', aiRow);

  await page.click('#einvoiceCommitBtn');
  await page.locator('#einvoiceDoneBanner').waitFor({ state: 'visible' });
  const doneTxt = await page.textContent('#einvoiceDoneBanner');
  check(`${variant}: einvoice import writes 2 records`, (doneTxt || '').includes('已加入 2 筆'), doneTxt || '');
  await closeOverlays(page);
}

// v2.70.0 (Pkg AC1): 規則沒命中時 AI 補分類 —— 有把握時預選並可復原、會問要不要存成規則；不確定時只列候選
async function checkAiCategorySuggest(page, variant) {
  const classic = variant === 'classic';
  if (classic) {
    await page.click('#bottomNav .nav-btn[data-tab="log"]');
    await page.click('#logSubtabBar [data-log-sub="entry"]');
  } else {
    await page.click('#simpleAddBtn');
    await page.waitForFunction(() => document.getElementById('quickAddBackdrop')?.classList.contains('open') === true);
  }
  await page.click(classic ? '#logTypeChips [data-type="日常花費"]' : '#qaTypeSeg [data-qa-type="日常花費"]');
  const activeCategory = () => page.evaluate(() => document.querySelector('#categoryChips .chip-btn.active')?.textContent || '');
  const barText = () => page.evaluate(() => {
    const bar = document.getElementById('logRuleAppliedBar');
    return bar && !bar.hidden ? bar.textContent || '' : '';
  });
  const before = aiCategorizeRequests.length;

  // 有把握：直接選好「交通」
  const initial = await activeCategory();
  await page.fill('#itemNameInput', '捷運AI測試');
  await page.locator('#itemNameInput').blur();
  await page.waitForFunction(() => (document.getElementById('logRuleAppliedBar')?.textContent || '').includes('✨ AI：交通'), null, { timeout: 3000 }).catch(() => undefined);
  check(`${variant}: AI 補分類 preselects a sure category`, (await barText()).includes('✨ AI：交通（93%）') && (await activeCategory()) === '交通', `${await barText()} / ${await activeCategory()}`);
  const sent = aiCategorizeRequests.at(-1) || {};
  check(`${variant}: AI 補分類 sends only the item name and this type's categories`,
    JSON.stringify(sent.items) === JSON.stringify([{ key: 'form', itemName: '捷運AI測試' }]) && JSON.stringify(sent.types) === JSON.stringify(['日常花費']),
    JSON.stringify(sent));
  const savePrompt = await page.evaluate(() => {
    const el = document.getElementById('logRuleSavePrompt');
    return el && !el.hidden ? el.textContent || '' : '';
  });
  check(`${variant}: AI 補分類 offers to save a rule`, savePrompt.includes('捷運AI測試 → 交通'), savePrompt);
  await page.click('#logRuleAppliedBar .rule-applied-link:text("復原")');
  check(`${variant}: AI 補分類 undo restores the category`, (await activeCategory()) === initial && (await barText()) === '', `${await activeCategory()} vs ${initial}`);

  // 同一個品名再 blur：使用者已經自己決定過（復原），不再問 AI
  const afterUndo = aiCategorizeRequests.length;
  await page.locator('#itemNameInput').focus();
  await page.locator('#itemNameInput').blur();
  await page.waitForTimeout(700);
  check(`${variant}: AI 補分類 does not ask again after undo`, aiCategorizeRequests.length === afterUndo, String(aiCategorizeRequests.length - afterUndo));

  // 不確定：分類不變，只列候選；點候選就選好
  await page.click(classic ? '#logTypeChips [data-type="日常花費"]' : '#qaTypeSeg [data-qa-type="日常花費"]');
  await page.fill('#itemNameInput', '');
  await page.locator('#itemNameInput').blur();
  await page.fill('#itemNameInput', '模糊AI測試');
  await page.locator('#itemNameInput').blur();
  await page.waitForTimeout(800);
  const unsureBar = await barText();
  const candidates = await page.$$eval('#logRuleAppliedBar .ai-cat-candidate', (bs) => bs.map((b) => b.textContent));
  check(`${variant}: AI 補分類 lists candidates when unsure`, unsureBar.includes('是不是') && candidates.join(',') === '餐飲 50%,日用品 30%', `${unsureBar} [${candidates.join(',')}]`);
  if (candidates.length) {
    await page.click('#logRuleAppliedBar .ai-cat-candidate >> nth=1');
    check(`${variant}: AI 補分類 candidate tap selects it`, (await activeCategory()) === '日用品' && (await barText()) === '', await activeCategory());
  }
  check(`${variant}: AI 補分類 made at most one request per item`, aiCategorizeRequests.length - before <= 2, String(aiCategorizeRequests.length - before));

  await page.fill('#itemNameInput', '');
  await closeOverlays(page);
}

// v2.71.0 (Pkg R1): 找功能 —— 兩個版本的入口、分類篩選、搜尋，並從找功能逐一打開目錄裡的每個功能
// v2.73.0（Pkg V1）：錄音記帳 —— 按 🎤 錄音、完成後送出 WAV，顯示 AI 聽到的內容與草稿；取消不送出
async function checkVoiceEntry(page, variant) {
  const classic = variant === 'classic';
  await closeOverlays(page);
  if (classic) {
    await page.click('#bottomNav .nav-btn[data-tab="log"]');
    await page.click('#logSubtabBar [data-log-sub="entry"]');
  } else {
    await page.click('#simpleAddBtn');
    await page.waitForFunction(() => document.getElementById('quickAddBackdrop')?.classList.contains('open') === true);
  }
  await page.locator('#aiQuickEntryVoice').waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
  check(`${variant}: 錄音記帳 🎤 is shown next to 📷`, await isVisible(page, 'aiQuickEntryVoice'));

  // 取消：不送出，麥克風列收起來
  const before = voiceRequests.length;
  await page.click('#aiQuickEntryVoice');
  await page.locator('#aiQuickEntryRecBar').waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
  check(`${variant}: 錄音記帳 shows the recording bar`, await isVisible(page, 'aiQuickEntryRecBar'));
  await page.waitForTimeout(700);
  await page.click('#aiQuickEntryRecCancel');
  await page.waitForTimeout(400);
  check(`${variant}: 錄音記帳 cancel sends nothing`, voiceRequests.length === before && !(await isVisible(page, 'aiQuickEntryRecBar')) && (await isVisible(page, 'aiQuickEntryInput')));

  // 錄一段（假麥克風會發出嗶聲）再按完成
  await page.click('#aiQuickEntryVoice');
  await page.locator('#aiQuickEntryRecBar').waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(2200);
  await page.click('#aiQuickEntryRecDone');
  await page.locator('#aiQuickEntryHeard').waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  const sent = voiceRequests.slice(before);
  check(`${variant}: 錄音記帳 sends one 16 kHz mono WAV`, sent.length === 1 && sent[0].wavOk && !sent[0].hasImage, JSON.stringify(sent));
  const heardText = await page.textContent('#aiQuickEntryHeard').catch(() => '');
  check(`${variant}: 錄音記帳 shows what the AI heard`, (heardText || '').includes('紅茶總共30元'), heardText || '(none)');
  const listText = await page.textContent('#aiQuickEntryList').catch(() => '');
  check(`${variant}: 錄音記帳 shows the draft`, (listText || '').includes('錄音測試紅茶'), listText || '');

  // 改這句：帶進輸入框
  await page.click('#aiQuickEntryHeardEdit').catch(() => {});
  const inputVal = await page.inputValue('#aiQuickEntryInput').catch(() => '');
  check(`${variant}: 錄音記帳「改這句」 fills the input`, inputVal === '今天吃了早餐，紅茶總共30元', inputVal);
  await page.fill('#aiQuickEntryInput', '');
  await page.locator('#aiQuickEntryList button', { hasText: '清除' }).click().catch(() => {});
  await closeOverlays(page);
}

// v2.74.0（Pkg W1/W2）：主畫面桌布上的文字看得清楚；鎖屏與主畫面的遮罩、模糊分開調
// 放一張純灰（最難讀）的主畫面桌布，掃過每個分頁，找出沒有卡片墊底、直接壓在桌布上的字，檢查對比與光暈
async function installGrayWallpaper(page, cfg) {
  await page.evaluate(async (config) => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, 64, 64);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('finance-appearance', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('media');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('media', 'readwrite');
        tx.objectStore('media').put(blob, 'theme_wallpaper_app');
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    });
    localStorage.setItem('finance_wallpaper_cfg', JSON.stringify(config));
    localStorage.setItem('finance_theme_media_revision', String(Date.now()));
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
  }, cfg);
}

async function scanExposedText(page) {
  return page.evaluate(() => {
    const lin = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    const parse = (str) => {
      const m = str.match(/rgba?\(([^)]+)\)/);
      if (m) {
        const parts = m[1].split(/[\s,\/]+/).filter(Boolean).map(Number);
        return { rgb: parts.slice(0, 3), a: parts.length > 3 ? parts[3] : 1 };
      }
      const c = str.match(/color\(srgb ([^)]+)\)/); // color-mix() 算出來的顏色
      if (!c) return null;
      const parts = c[1].split(/[\s\/]+/).filter(Boolean).map(Number);
      return { rgb: parts.slice(0, 3).map((v) => v * 255), a: parts.length > 3 ? parts[3] : 1 };
    };
    // 灰色桌布再蓋上黑色遮罩後的實際底色
    const dim = Number(getComputedStyle(document.documentElement).getPropertyValue('--app-wallpaper-dim')) || 0;
    const gray = [128, 128, 128].map((c) => c * (1 - dim));
    // 回傳墊在字底下的不透明底色（沒有就是直接壓在桌布上）
    const cover = (el) => {
      for (let n = el; n && n !== document.body; n = n.parentElement) {
        const cs = getComputedStyle(n);
        const bg = parse(cs.backgroundColor);
        if (bg && bg.a >= 0.5) return bg.rgb;
        if (cs.backgroundImage !== 'none') return [255, 255, 255];
        const bf = cs.backdropFilter || cs.webkitBackdropFilter;
        if (bf && bf !== 'none') return [255, 255, 255];
      }
      return null;
    };
    const out = [];
    const roots = [...document.querySelectorAll('.tab-view.active, .modal-backdrop.open .modal')];
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const seen = new Set();
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        if (!t.textContent.trim()) continue;
        const el = t.parentElement;
        if (!el || seen.has(el)) continue;
        seen.add(el);
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
        if (el.closest('[hidden], details:not([open]) > :not(summary)')) continue;
        const fg = parse(cs.color);
        if (!fg) continue;
        const under = cover(el);
        const cls0 = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).join('.') : '';
        if (under) {
          // 卡片或對話框裡的字被誤改成白字（淺色字只該用在桌布上）
          if (fg.rgb.every((c) => c > 235) && lum(under) > 0.5) out.push({ sel: `${el.tagName.toLowerCase()}${cls0 ? '.' + cls0 : ''}`, text: t.textContent.trim().slice(0, 24), contrast: 1, halo: true, misapplied: true });
          continue;
        }
        const mixed = fg.rgb.map((c, i) => c * fg.a + gray[i] * (1 - fg.a));
        const lf = lum(mixed);
        const lb = lum(gray);
        const contrast = (Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05);
        const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).join('.') : '';
        out.push({ sel: `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls ? '.' + cls : ''}`, text: t.textContent.trim().slice(0, 24), contrast: Math.round(contrast * 100) / 100, halo: cs.textShadow !== 'none' });
      }
    }
    return out;
  });
}

async function checkWallpaperReadability(page, variant) {
  const classic = variant === 'classic';
  await closeOverlays(page);
  const base = { lockEnabled: false, appEnabled: true, sameAsLock: false, dimPct: 35, blurPx: 2, lockPanelTransparency: 75, lockDimPct: 35, lockBlurPx: 2, appDimPct: 0, appBlurPx: 4, appInk: 'auto' };
  await installGrayWallpaper(page, base);
  await page.waitForFunction(() => document.documentElement.dataset.hasAppWallpaper === 'true' && Boolean(document.documentElement.dataset.wallpaperInk), null, { timeout: 5000 }).catch(() => {});
  const state = await page.evaluate(() => {
    const st = getComputedStyle(document.documentElement);
    return { ink: document.documentElement.dataset.wallpaperInk, appBlur: st.getPropertyValue('--app-wallpaper-blur').trim(), lockBlur: st.getPropertyValue('--lock-wallpaper-blur').trim(), appDim: st.getPropertyValue('--app-wallpaper-dim').trim() };
  });
  check(`${variant}: wallpaper — 主畫面與鎖屏的模糊、遮罩分開`, state.appBlur === '4px' && state.lockBlur === '2px' && state.appDim === '0', JSON.stringify(state));
  check(`${variant}: wallpaper — 中灰桌布自動選深色字`, state.ink === 'dark', JSON.stringify(state));

  const views = classic
    ? [
        async () => { await page.click('#bottomNav [data-tab="log"]'); await page.click('#logSubtabBar [data-log-sub="entry"]'); },
        async () => { await page.click('#logSubtabBar [data-log-sub="ledger"]'); },
        async () => { await page.click('#bottomNav [data-tab="overview"]'); },
        async () => { await page.click('#bottomNav [data-tab="assets"]'); },
        async () => { await page.click('#bottomNav [data-tab="stocks"]'); },
        async () => { await page.click('#bottomNav [data-tab="tools"]'); },
      ]
    : [
        async () => { await page.click('#simpleNav [data-simple-tab="home"]'); },
        async () => { await page.click('#simpleNav [data-simple-tab="log"]'); },
        async () => { await page.click('#simpleNav [data-simple-tab="stocks"]'); },
        async () => { await page.click('#simpleNav [data-simple-tab="assets"]'); },
        async () => { await page.click('#simpleMoreBtn'); if (await page.locator('#moreLowFreqFold:not([open]) > summary').count()) await page.click('#moreLowFreqFold > summary'); },
      ];
  const scanAll = async (label) => {
    const bad = new Map();
    for (const go of views) {
      await go();
      await page.waitForTimeout(250);
      for (const item of await scanExposedText(page)) {
        if (!item.misapplied && item.contrast >= 4 && item.halo) continue;
        if (!bad.has(item.sel)) bad.set(item.sel, item);
      }
    }
    check(`${variant}: wallpaper（${label}）— 壓在桌布上的字對比 ≥ 4 且有光暈，卡片裡的字不受影響`, bad.size === 0,
      [...bad.values()].map((b) => `${b.sel}「${b.text}」${b.misapplied ? ' 卡片裡被改成白字' : `${b.contrast}${b.halo ? '' : ' 無光暈'}`}`).join('；'));
  };
  await scanAll('自動');

  // 手動指定淺色字；調濃遮罩時「自動」會改選淺色字
  await installGrayWallpaper(page, { ...base, appInk: 'light', appDimPct: 60 });
  await page.waitForFunction(() => document.documentElement.dataset.wallpaperInk === 'light', null, { timeout: 5000 }).catch(() => {});
  check(`${variant}: wallpaper — 選「淺色」就用淺色字`, (await page.evaluate(() => document.documentElement.dataset.wallpaperInk)) === 'light');
  await scanAll('淺色');
  await installGrayWallpaper(page, { ...base, appDimPct: 50 });
  await page.waitForFunction(() => document.documentElement.dataset.wallpaperInk === 'light', null, { timeout: 5000 }).catch(() => {});
  check(`${variant}: wallpaper — 遮罩調濃後自動改用淺色字`, (await page.evaluate(() => document.documentElement.dataset.wallpaperInk)) === 'light');

  // 清掉桌布：字色恢復主題原色
  await page.evaluate(() => {
    localStorage.setItem('finance_wallpaper_cfg', JSON.stringify({ lockEnabled: false, appEnabled: false, sameAsLock: true }));
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
  });
  await page.waitForFunction(() => document.documentElement.dataset.hasAppWallpaper !== 'true', null, { timeout: 5000 }).catch(() => {});
  check(`${variant}: wallpaper — 清除後不留字色設定`, await page.evaluate(() => !document.documentElement.dataset.hasAppWallpaper && !document.documentElement.dataset.wallpaperInk));
  await closeOverlays(page);
}

// v2.72.0：鎖定畫面的數字鍵比例照 iOS（整塊接近方形，不再細長）；只量版面，不真的上鎖
async function checkPinPadShape(page) {
  const shape = await page.evaluate(() => {
    const ls = document.getElementById('lockScreen');
    ls.style.setProperty('display', 'flex', 'important'); // 測試頁用 !important 把鎖定畫面藏起來
    const r = document.getElementById('pinPad').getBoundingClientRect();
    const key = document.querySelector('#pinPad .pin-key').getBoundingClientRect();
    ls.style.removeProperty('display');
    return { w: Math.round(r.width), h: Math.round(r.height), key: Math.round(key.width) };
  });
  check('pin pad keeps the iOS proportions on a 390 × 844 screen',
    shape.key >= 74 && shape.key <= 80 && shape.w / shape.h >= 0.76 && shape.w / shape.h <= 0.85, JSON.stringify(shape));
}

async function checkFeatureFinder(page, variant) {
  const classic = variant === 'classic';
  const openFinder = async () => {
    await closeOverlays(page);
    if (classic) await page.click('#featureFinderBtn');
    else {
      await page.click('#simpleMoreBtn');
      await page.click('#moreFeatureSearch');
    }
    await page.locator('#featureFinderInput').waitFor({ state: 'visible' });
  };

  await openFinder();
  check(`${variant}: 找功能 opens from its entry`, await isOpen(page, 'modalBackdrop'));
  check(`${variant}: 找功能 entry button visible only in its own variant`,
    (await isVisible(page, 'featureFinderBtn')) === classic && (classic || (await isVisible(page, 'moreFeatureSearch'))));
  const areas = await page.$$eval('#featureFinderAreas [data-ff-area]', (bs) => bs.map((b) => b.dataset.ffArea));
  check(`${variant}: 找功能 has 全部 + 7 areas`, areas.join(',') === 'all,record,review,assets,invest,plan,tools,system', areas.join(','));
  for (const area of areas.slice(1)) {
    await page.click(`#featureFinderAreas [data-ff-area="${area}"]`);
    const n = await page.locator('#featureFinderList [data-feature-id]').count();
    check(`${variant}: 找功能 area ${area} lists features`, n >= 2, String(n));
  }
  await page.click('#featureFinderAreas [data-ff-area="all"]');
  const allIds = await page.$$eval('#featureFinderList [data-feature-id]', (bs) => bs.map((b) => b.dataset.featureId));
  check(`${variant}: 找功能 lists the whole catalog`, allIds.length >= 40 && !allIds.includes('feature_finder'), String(allIds.length));

  await page.fill('#featureFinderInput', 'AA');
  await page.waitForTimeout(300);
  const first = await page.$eval('#featureFinderList [data-feature-id]', (b) => b.dataset.featureId).catch(() => '');
  check(`${variant}: 找功能 search AA finds 代墊與拆帳 first`, first === 'splits', first);
  const tallH = await page.$eval('#modalSheet', (n) => n.getBoundingClientRect().height);
  await page.fill('#featureFinderInput', '完全不相關xyz');
  await page.waitForTimeout(300);
  check(`${variant}: 找功能 shows an empty state`, await isVisible(page, 'featureFinderEmpty'));
  // 結果變少時面板不縮（iPhone 回報：看起來像視窗消失）
  const emptyH = await page.$eval('#modalSheet', (n) => n.getBoundingClientRect().height);
  check(`${variant}: 找功能 sheet keeps its height while searching`, emptyH >= tallH - 2, `${tallH} → ${emptyH}`);

  // iPhone 回報：「aa」被自動校正成「as」
  const attrs = await page.$eval('#featureFinderInput', (i) => [i.getAttribute('autocorrect'), i.getAttribute('autocapitalize'), String(i.spellcheck)].join(','));
  check(`${variant}: 找功能 search box has no autocorrect`, attrs === 'off,off,false', attrs);

  // 鍵盤彈出（可見區域變矮）時面板停在鍵盤上方；鍵盤收起就還原
  const fitted = await page.evaluate(async () => {
    const vv = window.visualViewport;
    const real = Object.getOwnPropertyDescriptor(VisualViewport.prototype, 'height');
    const full = vv.height;
    Object.defineProperty(vv, 'height', { configurable: true, get: () => Math.round(full / 2) });
    vv.dispatchEvent(new Event('resize'));
    const up = document.getElementById('modalBackdrop').style.height;
    delete vv.height;
    Object.defineProperty(VisualViewport.prototype, 'height', real);
    vv.dispatchEvent(new Event('resize'));
    const down = document.getElementById('modalBackdrop').style.height;
    return `${up}|${down}`;
  });
  check(`${variant}: 找功能 sheet stays above the keyboard`, /^\d+px\|$/.test(fitted), fitted);

  // 搜尋後點第一筆：和從原本的入口進去同一個地方
  await page.fill('#featureFinderInput', 'AA');
  await page.waitForTimeout(300);
  await page.click('#featureFinderList [data-feature-id="splits"]');
  await page.waitForTimeout(600);
  check(`${variant}: 找功能 opens 代墊與拆帳 where its entry goes`,
    (await activeTab(page)) === 'tab-assets' && (await isVisible(page, 'assetsSplitsCard')), await activeTab(page));
  // 共用的彈窗不留下找功能的樣式（之前 ff-wrap 與按鍵事件掛在 #modalBody 上）
  const leftover = await page.evaluate(() => [document.getElementById('modalBody').className, document.getElementById('modalBackdrop').style.cssText, document.getElementById('modalSheet').style.cssText].join('|'));
  check(`${variant}: 找功能 leaves nothing on the shared modal`, !leftover.includes('ff-wrap') && !leftover.includes('height'), leftover);

  // 逐一打開目錄裡的每個功能：沒有頁面錯誤，也沒有落到「不在畫面上」
  const errors = [];
  const onError = (e) => errors.push(e.message);
  page.on('pageerror', onError);
  const missed = [];
  for (const id of allIds) {
    await openFinder();
    await page.evaluate(() => {
      const t = document.getElementById('toast');
      if (t) t.textContent = '';
    });
    await page.click('#featureFinderAreas [data-ff-area="all"]');
    await page.click(`#featureFinderList [data-feature-id="${id}"]`);
    await page.waitForTimeout(450);
    const toast = await page.evaluate(() => document.getElementById('toast')?.textContent || '');
    if (toast.includes('不在畫面上')) missed.push(id);
    // 拍收據會打開檔案選擇；計算機、記一筆面板等由 closeOverlays 關掉
    await closeOverlays(page);
    await page.keyboard.press('Escape');
  }
  page.off('pageerror', onError);
  check(`${variant}: 找功能 opens every feature without page errors`, errors.length === 0, errors.join(' | '));
  check(`${variant}: 找功能 every feature is reachable`, missed.length === 0, missed.join(','));
  await closeOverlays(page);
}

// v2.52.0 (Pkg D): 異常與漲價留意卡片（雙介面顯示、紅點、隱私遮罩、點擊跳轉明細、忽略與設定開關）
async function checkInsightsCard(page, variant) {
  const classic = variant === 'classic';
  const cardId = classic ? 'overviewInsightsCard' : 'homeInsightsCard';

  // 建立 2 筆同日同金額同品名紀錄觸發 D1
  const addDup = async () => {
    if (classic) {
      await page.click('#bottomNav .nav-btn[data-tab="log"]');
      await page.click('#logSubtabBar [data-log-sub="entry"]');
    } else {
      await page.click('#simpleAddBtn');
      await page.waitForFunction(() => document.getElementById('quickAddBackdrop')?.classList.contains('open') === true);
    }
    await page.click(classic ? '#logTypeChips [data-type="日常花費"]' : '#qaTypeSeg [data-qa-type="日常花費"]');
    await page.fill('#itemNameInput', '重複測試咖啡');
    await page.fill('#amountInput', '188');
    await page.click('#submitBtn');
    // 提交成功後 itemNameInput 會清空，簡潔版會透過 finance:entry-saved 自動關閉記一筆面板
    await page.waitForFunction(() => document.getElementById('itemNameInput')?.value === '');
    if (!classic) {
      await page.waitForFunction(() => document.getElementById('quickAddBackdrop')?.classList.contains('open') !== true);
    }
  };
  await addDup();
  await addDup();

  // 切換到總覽（經典版）或首頁（簡潔版），等待 requestIdleCallback 渲染卡片
  const gotoCardTab = async () => {
    if (classic) await page.click('#bottomNav .nav-btn[data-tab="overview"]');
    else {
      await page.click('#simpleNav [data-simple-tab="home"]');
      // v2.63.0（Pkg M2）: 有更高優先的警示（例如活存不足）時，異常留意收成晶片，點晶片展開
      await page.waitForFunction(() => {
        const card = document.getElementById('homeInsightsCard');
        return document.querySelector('#homeRemindersBar [data-alert-chip="insights"]') || (card && card.getBoundingClientRect().height > 0);
      }, null, { timeout: 5000 });
      await page.evaluate(() => document.querySelector('#homeRemindersBar [data-alert-chip="insights"]')?.click());
    }
  };
  await gotoCardTab();
  const card = page.locator(`#${cardId}`);
  await card.waitFor({ state: 'visible', timeout: 5000 });
  const dupItem = card.locator('.insights-item[data-insight-kind="duplicate"]').filter({ hasText: '重複測試咖啡' }).first();
  await dupItem.waitFor({ state: 'visible', timeout: 5000 });

  const hasRedDot = (await card.locator('.insights-red-dot').count()) > 0;
  const titleTxt = (await dupItem.locator('.insights-item-title').textContent()) || '';
  check(`${variant}: insights card shows D1 red dot and amount-free title`, hasRedDot && !titleTxt.includes('188'), titleTxt);

  // 隱私遮罩下不顯示任何金額
  await page.click('#maskBtn');
  await page.waitForTimeout(150);
  const maskedTxt = (await dupItem.textContent()) || '';
  check(`${variant}: insights card hides amounts when masked`, !maskedTxt.includes('NT$') && !maskedTxt.includes('188'), maskedTxt);
  await page.click('#maskBtn');
  await page.waitForTimeout(150);

  // 點擊卡片跳轉到流水帳，只顯示該異常對應的 2 筆紀錄
  await dupItem.locator('.insights-item-main').click();
  await page.waitForTimeout(250);
  const tabAfterClick = await activeTab(page);
  const summaryTitle = (await page.textContent('#ledgerSummaryTitle')) || '';
  const filteredRows = await page.locator('#recentList .list-row').count();
  check(
    `${variant}: clicking insight jumps to filtered ledger`,
    tabAfterClick === 'tab-log' && summaryTitle.includes('留意明細') && filteredRows === 2,
    `${tabAfterClick} | ${summaryTitle} | rows=${filteredRows}`
  );
  // 清除篩選還原狀態
  await page.click('#ledgerClearAllBtn');
  await page.waitForTimeout(150);

  // 回到卡片點「忽略」後該項目消失
  await gotoCardTab();
  await dupItem.locator('.insights-dismiss-btn').click();
  await page.waitForTimeout(250);
  check(`${variant}: dismissing insight removes it from card`, (await dupItem.count()) === 0);

  // 設定頁內可切換 4 條規則開關
  if (classic) {
    await page.click('#securityBtn');
  } else {
    await page.click('#simpleMoreBtn');
    await clickMoreRow(page, 'settings');
  }
  await page.locator('#insightRulesSettingsCard').waitFor({ state: 'visible' });
  const ruleSegCount = await page.locator('#insightRulesSettingsCard [role="radiogroup"]').count();
  check(`${variant}: settings shows 4 insight rule toggles`, ruleSegCount === 4, String(ruleSegCount));
  await closeOverlays(page);
}

// v2.73.0：假的麥克風（會發出嗶聲）並自動允許權限，錄音記帳才測得到
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
try {
  await checkQuickActionDeepLink(browser, 'classic');
  await checkQuickActionDeepLink(browser, 'simple');
  await checkMobileFilterReset(browser, 'classic');
  await checkMobileFilterReset(browser, 'simple');
  await checkTouchFieldSizes(browser, 'classic');
  await checkTouchFieldSizes(browser, 'simple');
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
    // v2.62.0: the simple sheet moves 連動活存 before the date; the classic form keeps the original order
    check('classic: 連動活存 keeps its place', await page.evaluate(() => document.getElementById('logSavingsField')?.nextElementSibling?.id === 'recurringToggleBox'));
    check('classic: 買前問問 and 自動規則 stay in the form', await isVisible(page, 'entryAffordabilityBtn') && await isVisible(page, 'openCategoryRulesBtn'));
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
    await checkWarrantyMemo(page, 'classic');
    await checkPetTalk(page, 'classic');
    await checkLedgerViews(page, 'classic');
    await checkCashflowForecast(context, page, 'classic');
    await checkDividendForecast(page, 'classic');
    await checkStocksTab(page, 'classic');
    await checkCashAccounts(page, 'classic');
    await checkFxConvert(page, 'classic');
    await checkAiAccountChoice(page, 'classic');
    await checkBillAlertSetting(page, 'classic');
    await checkAffordability(context, page, 'classic');
    await checkStockScreenshot(page, 'classic');
    await checkMonthlyWrapped(page, 'classic');
    await checkCategoryRulesAndEinvoice(page, 'classic');
    await checkAiCategorySuggest(page, 'classic');
    await checkFeatureFinder(page, 'classic');
    await checkPinPadShape(page);
    await checkVoiceEntry(page, 'classic');
    await checkWallpaperReadability(page, 'classic');
    await checkInsightsCard(page, 'classic');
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
    // v2.62.0（Pkg M1）: 更多選項 starts collapsed; 連動活存 is on the first layer, before the date
    check('simple: 更多選項 starts collapsed', !(await isVisible(page, 'noteInput')));
    check('simple: 幣別／匯率 is under 更多選項', !(await isVisible(page, 'qaFxBtn')));
    check('simple: 買前問問 and 自動規則 are not in the sheet', !(await isVisible(page, 'entryAffordabilityBtn')) && !(await isVisible(page, 'openCategoryRulesBtn')));
    check('simple: 連動活存 sits before the date', await page.evaluate(() => document.getElementById('logSavingsField')?.nextElementSibling?.id === 'logDateItemRow'));
    const noLinkable = await page.evaluate(() => document.getElementById('logSavingsField').hasAttribute('data-empty'));
    check('simple: 連動活存 is on the first layer when there is something to link', (await isVisible(page, 'logSavingsField')) === !noLinkable, String(noLinkable));
    await page.click('#qaMoreToggle');
    check('simple: 更多選項 expands', await isVisible(page, 'noteInput') && await isVisible(page, 'qaFxBtn'));
    await page.click('#qaMoreToggle');
    check('simple: 更多選項 collapses again', !(await isVisible(page, 'noteInput')));
    await page.click('#qaMoreToggle');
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

    // v2.62.0（Pkg M1 §3.1 B）: 更多選項 opens by itself when the form already holds advanced values
    await page.click('#logTypeChips [data-type="稅金與大額"]');
    await page.fill('#itemNameInput', '範本測試稅金');
    await page.fill('#noteInput', '範本備註');
    await page.click('#saveAsTemplateBtn');
    await page.locator('#modalBody button[type="submit"]').waitFor({ state: 'visible' });
    await page.click('#modalBody button[type="submit"]');
    await page.waitForTimeout(300);
    await closeOverlays(page);
    await page.click('#simpleAddBtn');
    await page.waitForTimeout(200);
    check('simple: an unsent note reopens 更多選項 by itself', await isVisible(page, 'noteInput') && (await page.inputValue('#noteInput')) === '範本備註');
    await page.fill('#noteInput', '');
    await page.click('#qaTypeSeg [data-qa-type="日常花費"]');
    await page.fill('#itemNameInput', '');
    await page.click('#qaMoreToggle');
    check('simple: 更多選項 collapsed before applying the template', !(await isVisible(page, 'noteInput')));
    await page.locator('#quickTemplatesBar .tpl-pill', { hasText: '範本測試稅金' }).click();
    await page.waitForTimeout(200);
    check('simple: applying a template with a note and 稅金與大額 opens 更多選項',
      await isVisible(page, 'noteInput') && (await page.inputValue('#noteInput')) === '範本備註'
      && (await page.getAttribute('#logTypeChips .chip-btn.active', 'data-type')) === '稅金與大額');
    await page.click('#qaMoreToggle');
    check('simple: the collapsed summary lists filled items',
      ((await page.textContent('#qaMoreSummary')) || '').includes('已填備註')
      && await page.evaluate(() => document.getElementById('qaMoreSummary').classList.contains('qa-more-summary-filled')));
    // copy a 稅金與大額 entry from the ledger: the note is cleared, but the advanced type still opens 更多選項
    await page.fill('#amountInput', '321');
    await page.fill('#itemNameInput', '複製測試稅金');
    await page.click('#submitBtn');
    await page.waitForFunction(() => document.querySelector('#toast')?.textContent?.includes('複製測試稅金'));
    await closeOverlays(page);
    await page.click('#simpleNav [data-simple-tab="log"]');
    const taxRow = page.locator('#recentList .ledger-swipe').filter({ hasText: '複製測試稅金' });
    await taxRow.waitFor({ state: 'visible' });
    {
      const init = { pointerId: 1, pointerType: 'touch', isPrimary: true, bubbles: true, clientY: 80 };
      await taxRow.dispatchEvent('pointerdown', { ...init, clientX: 180 });
      await taxRow.dispatchEvent('pointerup', { ...init, clientX: 80 });
      await taxRow.locator('.ledger-swipe-actions').waitFor({ state: 'visible' });
    }
    await taxRow.getByRole('button', { name: '複製', exact: true }).click();
    await page.waitForTimeout(200);
    check('simple: copying a 稅金與大額 entry opens 更多選項 (note cleared)',
      (await isOpen(page, 'quickAddBackdrop')) && await isVisible(page, 'noteInput') && (await page.inputValue('#noteInput')) === ''
      && (await page.getAttribute('#logTypeChips .chip-btn.active', 'data-type')) === '稅金與大額');
    await page.click('#qaTypeSeg [data-qa-type="日常花費"]');
    await closeOverlays(page);
    await page.click('#simpleAddBtn');
    await page.waitForTimeout(200);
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
    // v2.62.0: 4 組依頻率排列，「年度與進階工具」預設收合，展開後記在這台裝置
    check('simple: 更多 groups by frequency', (await page.$$eval('#moreEntries .more-group-title', (ts) => ts.map((t) => t.textContent.trim())))
      .map((t) => t.split('回顧')[0]).join('|') === '常用工具|每月帳務與預算|帳本與系統設定|年度與進階工具',
      JSON.stringify(await page.$$eval('#moreEntries .more-group-title', (ts) => ts.map((t) => t.textContent))));
    check('simple: 年度與進階工具 starts folded', await page.evaluate(() => document.getElementById('moreLowFreqFold')?.open === false));
    check('simple: 訂閱雷達 no longer takes its own row', (await page.locator('#moreEntries [data-more-action="subscription_radar"]').count()) === 0);
    await page.click('#moreLowFreqFold > summary');
    // the details `toggle` event fires asynchronously
    check('simple: opening 年度與進階工具 is remembered', await page.waitForFunction(() => localStorage.getItem('finance_more_low_freq_open_v1') === '1', null, { timeout: 2000 }).then(() => true, () => false));
    await page.click('#moreLowFreqFold > summary');
    for (const row of rows) {
      await page.click('#simpleMoreBtn');
      await page.waitForTimeout(100);
      await clickMoreRow(page, row.id);
      await page.waitForTimeout(250);
      const exp = row.expect;
      if (exp.kind === 'tab') {
        check(`simple: 更多/${row.id} → ${exp.tab}`, (await activeTab(page)) === `tab-${exp.tab}`, await activeTab(page));
        if (exp.elementId) check(`simple: 更多/${row.id} shows #${exp.elementId}`, await isVisible(page, exp.elementId));
        if (exp.tab === 'tools') {
          // v2.62.0: 工具頁在簡潔版是單一功能頁，不顯示 5 格切換列，標題是工具名稱
          check(`simple: 更多/${row.id} hides the tools switcher`, !(await isVisible(page, 'toolsSubtabBar')));
          check(`simple: 更多/${row.id} titles the page`, (await page.textContent('#toolsSubheadTitle')) !== '工具', await page.textContent('#toolsSubheadTitle'));
        }
      } else if (exp.kind === 'modal') {
        await page.locator('#modalBackdrop').waitFor({ state: 'visible' });
        check(`simple: 更多/${row.id} opens a dialog`, await isOpen(page, 'modalBackdrop'));
      } else if (exp.kind === 'calculator') {
        check(`simple: 更多/${row.id} opens the calculator`, await isOpen(page, 'calcBackdrop'));
      } else {
        check(`simple: 更多/${row.id} has a known outcome`, false, JSON.stringify(exp));
      }
      await closeOverlays(page);
    }

    // v2.8.0 Memo: 更多 → Memo →「＋ 新增」→ 編輯 → 清單自動延續 → 置頂 → 首頁卡片 → 勾選待辦
    // v2.63.0（Pkg M2 §4.4）: 沒有置頂 Memo 時首頁不佔位
    await page.click('#simpleNav [data-simple-tab="home"]');
    await page.waitForTimeout(150);
    check('simple: no pinned memo takes no space on 首頁',
      !(await isVisible(page, 'homeMemoAddBtn')) && await page.evaluate(() => document.getElementById('homeMemoBlock')?.hidden === true));
    await page.click('#simpleMoreBtn');
    await clickMoreRow(page, 'memo');
    await page.click('#memoAddBtn');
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
    await page.click('#simpleNav [data-simple-tab="home"]');
    await page.waitForTimeout(200);
    check('memo: pinned card on home', (await page.$$eval('#homeMemoBlock .memo-card', (n) => n.length)) === 1);
    check('memo: pinned heading offers ＋ 新增', await isVisible(page, 'homeMemoAddBtn'));
    await page.click('#homeMemoBlock .memo-line-check');
    await page.waitForTimeout(400);
    check('memo: task ticked from the home card', (await page.$eval('#homeMemoBlock .memo-line-check', (n) => n.checked)) === true);
    // v2.61.0: 📋 一鍵複製（首頁卡片不會開啟 Memo；Memo 頁頂端複製目前草稿）
    await page.evaluate(() => {
      window.__copied = [];
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied.push(t); } } });
    });
    await page.click('#homeMemoBlock [data-memo-copy]');
    await page.waitForTimeout(200);
    const copiedFromCard = await page.evaluate(() => window.__copied.at(-1) || '');
    check('memo: 📋 on the home card copies the memo', copiedFromCard.startsWith('# 採買\n\n') && copiedFromCard.includes('牛奶') && copiedFromCard.includes('雞蛋'), copiedFromCard);
    check('memo: 📋 on the home card does not open the sheet', !(await page.evaluate(() => document.getElementById('memoBackdrop')?.classList.contains('open'))));
    await page.click('#homeMemoBlock .memo-card .memo-title');
    await page.waitForTimeout(300);
    await page.click('#memoQuickCopyBtn');
    await page.waitForTimeout(200);
    check('memo: 📋 in the sheet header copies the memo', (await page.evaluate(() => window.__copied.length)) === 2
      && (await page.evaluate(() => window.__copied.at(-1))) === copiedFromCard);
    // v2.66.0: Alt+↑ 互換項目、快捷列插入表格與分隔線、預覽中表格右側／下方「+」、點儲存格進入編輯
    await page.click('#memoEditBtn');
    await page.waitForTimeout(200);
    await page.focus('#memoBodyInput');
    await page.evaluate(() => { const ta = document.getElementById('memoBodyInput'); ta.setSelectionRange(ta.value.length, ta.value.length); });
    await page.keyboard.press('Alt+ArrowUp');
    check('memo: Alt+↑ swaps the item with the one above', (await page.inputValue('#memoBodyInput')) === '- [ ] 雞蛋\n- [x] 牛奶');
    await page.click('#memoToolbar [data-md="down"]');
    check('memo: ↓ swaps it back', (await page.inputValue('#memoBodyInput')) === '- [x] 牛奶\n- [ ] 雞蛋');
    await page.click('#memoToolbar [data-md="table"]');
    await page.keyboard.type('品項');
    await page.evaluate(() => { const ta = document.getElementById('memoBodyInput'); ta.setSelectionRange(ta.value.length, ta.value.length); });
    await page.click('#memoToolbar [data-md="hr"]');
    check('memo: toolbar inserts a table and a divider', (await page.inputValue('#memoBodyInput'))
      === '- [x] 牛奶\n- [ ] 雞蛋\n| 品項 | 內容 |\n| --- | --- |\n|  |  |\n---\n');
    // v2.69.0: 選取文字後貼上網址自動變成連結；🔗 把選取文字包起來、選取網址位置；復原回到原狀
    await page.evaluate(() => { const ta = document.getElementById('memoBodyInput'); ta.setSelectionRange(2, 2); });
    const bodyBeforeLink = await page.inputValue('#memoBodyInput');
    await page.evaluate(() => {
      const ta = document.getElementById('memoBodyInput');
      ta.setSelectionRange(6, 8); // 牛奶
      const data = new DataTransfer();
      data.setData('text/plain', 'https://example.com/milk');
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    check('memo: pasting a URL over selected text makes a link', (await page.inputValue('#memoBodyInput')).startsWith('- [x] [牛奶](https://example.com/milk)\n'));
    await page.click('#memoUndoTool');
    await page.evaluate(() => { const ta = document.getElementById('memoBodyInput'); ta.setSelectionRange(15, 17); }); // 雞蛋
    await page.click('#memoToolbar [data-md="link"]');
    const linkSel = await page.evaluate(() => { const ta = document.getElementById('memoBodyInput'); return ta.value.slice(ta.selectionStart, ta.selectionEnd); });
    check('memo: 🔗 wraps the selection and selects the URL', (await page.inputValue('#memoBodyInput')).includes('- [ ] [雞蛋](https://)\n') && linkSel === 'https://');
    await page.click('#memoUndoTool');
    check('memo: link edits can be undone', (await page.inputValue('#memoBodyInput')) === bodyBeforeLink);
    await page.evaluate(() => { const ta = document.getElementById('memoBodyInput'); ta.setSelectionRange(ta.value.length, ta.value.length); });
    await page.click('#memoEditBtn');
    await page.waitForTimeout(200);
    check('memo: view renders the table and divider', (await page.$$eval('#memoView .md-table th', (n) => n.length)) === 2
      && (await page.$$eval('#memoView hr', (n) => n.length)) === 1);
    await page.click('#memoView [data-table-add="col"]');
    await page.click('#memoView [data-table-add="row"]');
    check('memo: ＋ adds a column and a row', (await page.$$eval('#memoView .md-table th', (n) => n.length)) === 3
      && (await page.$$eval('#memoView .md-table tbody tr', (n) => n.length)) === 2);
    // v2.68.0: 檢視畫面直接編輯：點儲存格就地輸入（Tab 下一格、Enter 結束），點清單項目就地改、Enter 新增下一項、空白項目 Enter 結束
    await page.click('#memoView .md-table tbody tr:last-child td:first-child');
    await page.waitForTimeout(100);
    check('memo: tapping a cell opens an inline input', await page.$eval('#memoView .md-table .md-inline-input', (n) => document.activeElement === n));
    await page.keyboard.type('牙膏');
    await page.keyboard.press('Tab');
    await page.keyboard.type('2');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    check('memo: inline cell edits are saved', JSON.stringify(await page.$$eval('#memoView .md-table tbody tr:last-child td', (ns) => ns.map((n) => n.textContent)))
      === JSON.stringify(['牙膏', '2', '']));
    await page.click('#memoView li[data-line="1"] .md-li-text');
    await page.waitForTimeout(100);
    await page.keyboard.press('End');
    await page.keyboard.type('×2');
    await page.keyboard.press('Enter');
    await page.keyboard.type('吐司');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    check('memo: inline list edit, Enter adds the next item, empty Enter ends', JSON.stringify(await page.$$eval('#memoView li .md-li-text', (ns) => ns.map((n) => n.textContent)))
      === JSON.stringify(['牛奶', '雞蛋×2', '吐司']) && (await page.$$eval('#memoView .md-inline-input', (n) => n.length)) === 0);
    await page.click('#memoEditBtn');
    await page.waitForTimeout(200);
    const inlineBody = await page.inputValue('#memoBodyInput');
    check('memo: inline edits are written to the Markdown', inlineBody.startsWith('- [x] 牛奶\n- [ ] 雞蛋×2\n- [ ] 吐司\n| 品項') && inlineBody.includes('| 牙膏 | 2 |  |'), inlineBody);
    // v2.67.0: 復原／重做（Ctrl+Z、快捷列 ↷）、🧮 計算機帶入游標位置、檢視模式「+」後標題列的 ↶
    await page.focus('#memoBodyInput');
    await page.evaluate(() => { const ta = document.getElementById('memoBodyInput'); ta.setSelectionRange(ta.value.length, ta.value.length); });
    await page.keyboard.type('備註');
    await page.keyboard.press('Control+z');
    check('memo: Ctrl+Z undoes the typing', !(await page.inputValue('#memoBodyInput')).includes('備註'));
    await page.click('#memoRedoTool');
    check('memo: ↷ redoes it', (await page.inputValue('#memoBodyInput')).endsWith('---\n備註'));
    await page.keyboard.press('Control+z');
    await page.evaluate(() => { const ta = document.getElementById('memoBodyInput'); ta.setSelectionRange(ta.value.length, ta.value.length); });
    await page.click('#memoToolbar [data-md="calc"]');
    await page.waitForTimeout(200);
    check('memo: 🧮 opens the calculator targeting the memo', (await page.evaluate(() => document.getElementById('calcBackdrop')?.classList.contains('open')))
      && (await page.textContent('#calcApplyBtn')) === '帶入「Memo」');
    await page.keyboard.type('1200*2');
    await page.click('#calcApplyBtn');
    await page.waitForTimeout(200);
    check('memo: calculator result is inserted at the caret', (await page.inputValue('#memoBodyInput')).endsWith('---\n2,400'));
    await page.keyboard.press('Control+z');
    check('memo: inserting the result can be undone', (await page.inputValue('#memoBodyInput')).endsWith('---\n'));
    await page.click('#memoEditBtn');
    await page.waitForTimeout(200);
    const rowsBefore = await page.$$eval('#memoView .md-table tbody tr', (n) => n.length);
    check('memo: ↶ shows in the header in view mode when there is something to undo', await isVisible(page, 'memoUndoBtn'));
    await page.click('#memoView [data-table-add="row"]');
    await page.click('#memoUndoBtn');
    check('memo: ↶ in the header undoes ＋ in the view', (await page.$$eval('#memoView .md-table tbody tr', (n) => n.length)) === rowsBefore);
    await page.click('#memoBackBtn');
    await page.waitForTimeout(400);

    // v2.75.0（Pkg MM1）: 首頁置頂 Memo 左右滑動輪播
    const addPinnedMemoFromHome = async (title, body = '') => {
      await page.click('#homeMemoAddBtn');
      await page.waitForTimeout(120);
      await page.fill('#memoTitleInput', title);
      if (body) await page.fill('#memoBodyInput', body);
      await page.click('#memoPinBtn');
      await page.click('#memoBackBtn');
      await page.waitForTimeout(160);
    };
    const scrollHomeMemoToPage = async (pageIndex) => {
      await page.evaluate((idx) => {
        const s = document.getElementById('homeMemoScroller');
        if (s) s.scrollTo({ left: idx * s.clientWidth, behavior: 'instant' });
      }, pageIndex);
      await page.waitForTimeout(250);
    };
    const unpinFirstHomeMemo = async () => {
      await page.click('#homeMemoBlock .memo-card[data-memo-open] .memo-title');
      await page.waitForTimeout(200);
      await page.click('#memoPinBtn');
      await page.click('#memoBackBtn');
      await page.waitForTimeout(200);
    };
    const unpinMemoByTitle = async (title) => {
      await page.locator('#homeMemoBlock .memo-card[data-memo-open]').filter({ hasText: title }).first().locator('.memo-title').click();
      await page.waitForTimeout(200);
      await page.click('#memoPinBtn');
      await page.click('#memoBackBtn');
      await page.waitForTimeout(200);
    };

    await addPinnedMemoFromHome('輪播1');
    await addPinnedMemoFromHome('輪播2', '- [ ] 買水');
    await addPinnedMemoFromHome('輪播3');
    await addPinnedMemoFromHome('輪播4');
    // 切到其他分頁再回首頁，確認以最新 updatedAt 排序
    await page.click('#simpleNav [data-simple-tab="log"]');
    await page.waitForTimeout(150);
    await page.click('#simpleNav [data-simple-tab="home"]');
    await page.waitForTimeout(200);
    check('memo carousel: 5 pinned memos show 5 cards, 3 dots, and count heading',
      (await page.$$eval('#homeMemoBlock .memo-card[data-memo-open]', (n) => n.length)) === 5
      && (await page.$$eval('#homeMemoDots .dot', (n) => n.length)) === 3
      && (await page.$eval('#homeMemoDots .dot:nth-child(1)', (n) => n.classList.contains('active'))) === true
      && ((await page.textContent('#homeMemoBlock .section-heading')) || '').includes('· 5'));

    // 捲到第 2 頁，勾選待辦後停在原頁且順序不變
    await scrollHomeMemoToPage(1);
    check('memo carousel: scrolling to page 2 activates dot 2',
      (await page.$eval('#homeMemoDots .dot:nth-child(2)', (n) => n.classList.contains('active'))) === true);
    const page2IdsBefore = await page.$$eval('#homeMemoScroller .memo-carousel-page[data-page="1"] .memo-card[data-memo-open]', (ns) => ns.map((n) => n.dataset.memoOpen));
    await page.click('#homeMemoScroller .memo-carousel-page[data-page="1"] .memo-line-check');
    await page.waitForTimeout(350);
    const page2After = await page.evaluate(() => {
      const s = document.getElementById('homeMemoScroller');
      const ids = Array.from(document.querySelectorAll('#homeMemoScroller .memo-carousel-page[data-page="1"] .memo-card[data-memo-open]')).map((n) => n.dataset.memoOpen);
      const checked = document.querySelector('#homeMemoScroller .memo-carousel-page[data-page="1"] .memo-line-check')?.checked === true;
      return { scrollLeft: s.scrollLeft, clientWidth: s.clientWidth, ids, checked };
    });
    check('memo carousel: ticking task on page 2 stays on page 2 and preserves order',
      page2After.checked
      && Math.abs(page2After.scrollLeft - page2After.clientWidth) <= 2
      && JSON.stringify(page2After.ids) === JSON.stringify(page2IdsBefore),
      JSON.stringify(page2After));

    // 切到其他分頁再回首頁：回到第 1 頁，剛勾選的「輪播2」排第 1 張
    await page.click('#simpleNav [data-simple-tab="log"]');
    await page.waitForTimeout(150);
    await page.click('#simpleNav [data-simple-tab="home"]');
    await page.waitForTimeout(200);
    const afterReenter = await page.evaluate(() => ({
      scrollLeft: document.getElementById('homeMemoScroller')?.scrollLeft ?? -1,
      firstTitle: document.querySelector('#homeMemoBlock .memo-card[data-memo-open] .memo-title')?.textContent || '',
    }));
    check('memo carousel: re-entering home resets to page 1 and sorts by updatedAt',
      afterReenter.scrollLeft === 0 && afterReenter.firstTitle === '輪播2',
      JSON.stringify(afterReenter));

    // 末頁定位（5 則 → 第 3 頁單張靠左）
    await scrollHomeMemoToPage(2);
    const lastPage5 = await page.evaluate(() => {
      const s = document.getElementById('homeMemoScroller');
      const card = s.querySelector('.memo-carousel-page[data-page="2"] .memo-card');
      const dot3 = document.querySelector('#homeMemoDots .dot:nth-child(3)')?.classList.contains('active') === true;
      return {
        scrollLeft: s.scrollLeft,
        expected: 2 * s.clientWidth,
        cardLeft: card?.getBoundingClientRect().left ?? -1,
        wrapLeft: s.parentElement?.getBoundingClientRect().left ?? s.getBoundingClientRect().left,
        dot3,
      };
    });
    check('memo carousel: 5 memos last page aligns single card left',
      Math.abs(lastPage5.scrollLeft - lastPage5.expected) <= 2
      && Math.abs(lastPage5.cardLeft - lastPage5.wrapLeft) <= 2
      && lastPage5.dot3,
      JSON.stringify(lastPage5));

    // 取消置頂到剩 3 則，檢查末頁位置與旋轉螢幕 ResizeObserver
    await unpinMemoByTitle('輪播4');
    await unpinMemoByTitle('輪播3');
    await scrollHomeMemoToPage(1);
    const lastPage3 = await page.evaluate(() => {
      const s = document.getElementById('homeMemoScroller');
      const card = s.querySelector('.memo-carousel-page[data-page="1"] .memo-card');
      return {
        cards: document.querySelectorAll('#homeMemoBlock .memo-card[data-memo-open]').length,
        scrollLeft: s.scrollLeft,
        expected: s.clientWidth,
        cardLeft: card?.getBoundingClientRect().left ?? -1,
        wrapLeft: s.parentElement?.getBoundingClientRect().left ?? s.getBoundingClientRect().left,
      };
    });
    check('memo carousel: 3 memos last page aligns single card left',
      lastPage3.cards === 3
      && Math.abs(lastPage3.scrollLeft - lastPage3.expected) <= 2
      && Math.abs(lastPage3.cardLeft - lastPage3.wrapLeft) <= 2,
      JSON.stringify(lastPage3));

    const prevViewport = page.viewportSize();
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(300);
    const landscapeCheck = await page.evaluate(() => {
      const s = document.getElementById('homeMemoScroller');
      return {
        scrollLeft: s.scrollLeft,
        clientWidth: s.clientWidth,
        dot2: document.querySelector('#homeMemoDots .dot:nth-child(2)')?.classList.contains('active') === true,
      };
    });
    check('memo carousel: resizing to landscape stays on page 2',
      Math.abs(landscapeCheck.scrollLeft - landscapeCheck.clientWidth) <= 2 && landscapeCheck.dot2,
      JSON.stringify(landscapeCheck));
    if (prevViewport) await page.setViewportSize(prevViewport);
    await page.waitForTimeout(300);
    const portraitCheck = await page.evaluate(() => {
      const s = document.getElementById('homeMemoScroller');
      return {
        scrollLeft: s.scrollLeft,
        clientWidth: s.clientWidth,
        dot2: document.querySelector('#homeMemoDots .dot:nth-child(2)')?.classList.contains('active') === true,
      };
    });
    check('memo carousel: resizing back to portrait stays on page 2',
      Math.abs(portraitCheck.scrollLeft - portraitCheck.clientWidth) <= 2 && portraitCheck.dot2,
      JSON.stringify(portraitCheck));

    // 超過 20 則（目前 3 則，補 18 則到 21 則）
    for (let i = 1; i <= 18; i++) {
      await addPinnedMemoFromHome(`滿額${i}`);
    }
    check('memo carousel: 21 memos show 20 cards, 1 more card, 11 dots, and · 21',
      (await page.$$eval('#homeMemoBlock .memo-card[data-memo-open]', (n) => n.length)) === 20
      && (await page.$$eval('#homeMemoBlock [data-home-more]', (n) => n.length)) === 1
      && (await page.$$eval('#homeMemoDots .dot', (n) => n.length)) === 11
      && ((await page.textContent('#homeMemoBlock .section-heading')) || '').includes('· 21'));

    // 捲到第 11 頁，點擊「更多」卡片切到 Memo 列表
    await scrollHomeMemoToPage(10);
    await page.click('#homeMemoBlock [data-home-more]');
    await page.waitForTimeout(200);
    check('memo carousel: tapping more card navigates to Memo list', await isVisible(page, 'memoAddBtn'));

    // 回首頁捲到第 11 頁，取消置頂一則剩 20 則：更多卡片消失、圓點 10 個、停在第 10 頁
    await page.click('#simpleNav [data-simple-tab="home"]');
    await page.waitForTimeout(200);
    await scrollHomeMemoToPage(10);
    await unpinMemoByTitle('滿額18');
    // 重新確認：先回到第 11 頁再觸發一次取消置頂流程（上面 unpinMemoByTitle 透過點卡片）
    // 此時已剩 20 則
    const afterDropTo20 = await page.evaluate(() => {
      const s = document.getElementById('homeMemoScroller');
      return {
        more: document.querySelectorAll('#homeMemoBlock [data-home-more]').length,
        dots: document.querySelectorAll('#homeMemoDots .dot').length,
        cards: document.querySelectorAll('#homeMemoBlock .memo-card[data-memo-open]').length,
        scrollLeft: s?.scrollLeft ?? -1,
        clientWidth: s?.clientWidth ?? 0,
      };
    });
    check('memo carousel: dropping from 21 to 20 removes more card and shows 10 dots',
      afterDropTo20.more === 0 && afterDropTo20.dots === 10 && afterDropTo20.cards === 20,
      JSON.stringify(afterDropTo20));

    // 取消置頂回 2 則，確認沒有圓點
    for (let i = 1; i <= 18; i++) {
      await unpinFirstHomeMemo();
    }
    check('memo carousel: 2 memos hide dots and revert to grid',
      (await page.$$eval('#homeMemoDots', (n) => n.length)) === 0
      && (await page.$$eval('#homeMemoBlock .memo-card[data-memo-open]', (n) => n.length)) === 2);

    await checkPetMenu(page, 'simple');
    await checkAiQuickEntry(page, 'simple');
    await checkWarrantyMemo(page, 'simple');
    await checkPetTalk(page, 'simple');

    await checkAssetSections(page);
    await page.click('#simpleNav [data-simple-tab="home"]');
    const currentTitle = await page.textContent('#homeHeroTitle');
    await page.click('#homePrevMonthBtn');
    check('simple: home previous month', await isVisible(page, 'homeCurrentMonthBtn') && await page.textContent('#homeHeroTitle') !== currentTitle);
    await page.click('#homeCurrentMonthBtn');
    check('simple: home back to current month', !(await isVisible(page, 'homeCurrentMonthBtn')) && await page.textContent('#homeHeroTitle') === currentTitle);
    await checkLedgerViews(page, 'simple');
    await checkCashflowForecast(context, page, 'simple');
    await checkDividendForecast(page, 'simple');
    await checkStocksTab(page, 'simple');
    await checkCashAccounts(page, 'simple');
    await checkFxConvert(page, 'simple');
    await checkAiAccountChoice(page, 'simple');
    await checkBillAlertSetting(page, 'simple');
    await checkAffordability(context, page, 'simple');
    await checkStockScreenshot(page, 'simple');
    await checkMonthlyWrapped(page, 'simple');
    await checkCategoryRulesAndEinvoice(page, 'simple');
    await checkAiCategorySuggest(page, 'simple');
    await checkFeatureFinder(page, 'simple');
    await checkVoiceEntry(page, 'simple');
    await checkWallpaperReadability(page, 'simple');
    await checkInsightsCard(page, 'simple');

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

  // v2.53.0 (Pkg H1 §5.3): per-device PIN auto-unlock + offline PIN toggle in both UI variants
  async function checkPinLockAndOfflineToggle(variant) {
    const saltHex = '0123456789abcdef0123456789abcdef';
    const pinId = 'e2e0pin0id000001';
    const iterations = 1000;
    const hashHex = pbkdf2Sync('2580', Buffer.from(saltHex, 'hex'), iterations, 32, 'sha256').toString('hex');
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await context.addInitScript((v) => localStorage.setItem('finance_ui_variant', v), variant);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(base + '/', { waitUntil: 'networkidle' });
    // Seed IndexedDB meta with pinLocal (low iterations) and pinId, then reload offline so lock screen opens
    await page.evaluate(
      async ({ saltHex, pinId, iterations, hashHex }) => {
        await new Promise((resolve, reject) => {
          const req = indexedDB.open('personal-finance-pwa-db', 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
            if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'mutationId' });
          };
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('kv', 'readwrite');
            tx.objectStore('kv').put(
              {
                lastSyncedAt: new Date().toISOString(),
                pinEnabled: true,
                pinId,
                pinRev: 1,
                pinCheckedAt: Date.now(),
                offlinePinEnabled: true,
                pinLocal: {
                  v: 1,
                  pinId,
                  salt: saltHex,
                  iterations,
                  hash: hashHex,
                  length: 4,
                  failCount: 0,
                },
              },
              'meta'
            );
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
          req.onerror = () => reject(req.error);
        });
      },
      { saltHex, pinId, iterations, hashHex }
    );

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    check(`${variant}: Pkg H1 lock screen opens on startup`, await isOpen(page, 'lockScreen'));

    // Auto-unlock on 4th digit without pressing OK
    for (const d of ['2', '5', '8', '0']) {
      await page.click(`#pinPad [data-k="${d}"]`);
    }
    await page.waitForFunction(() => !document.getElementById('lockScreen')?.classList.contains('open'), null, { timeout: 5000 });
    check(`${variant}: Pkg H1 correct PIN auto-unlocks`, !(await isOpen(page, 'lockScreen')));

    // Open security modal via variant entry
    if (variant === 'simple') {
      await page.click('#simpleMoreBtn');
      await page.waitForTimeout(150);
      await clickMoreRow(page, 'settings');
    } else {
      await page.click('#securityBtn');
    }
    await page.locator('#secOfflinePinRow').waitFor({ state: 'visible', timeout: 5000 });
    const noteText = (await page.textContent('#secPinNote')) || '';
    check(`${variant}: Pkg H1 security note explains local storage`, noteText.includes('開發者工具') && noteText.includes('離線'));
    check(`${variant}: Pkg H1 offline PIN toggle visible & checked`, await page.isChecked('#secOfflinePinToggle'));

    // Turn off offline PIN unlock, close modal, go offline, and lock again
    await page.click('#secOfflinePinRow .switch');
    await page.waitForTimeout(200);
    check(`${variant}: Pkg H1 offline PIN toggle unchecked`, !(await page.isChecked('#secOfflinePinToggle')));
    await page.click('#closeModalBtn');
    await page.waitForTimeout(150);

    await context.setOffline(true);
    await page.click('#lockNowBtn');
    await page.waitForTimeout(250);
    const lockSub = (await page.textContent('#lockSub')) || '';
    check(`${variant}: Pkg H1 offline lock after disabling shows online-required hint`, (await isOpen(page, 'lockScreen')) && lockSub.includes('需要連線'), lockSub);
    check(`${variant}: Pkg H1 offline lock hides pin pad & shows master password btn`, !(await isVisible(page, 'pinPad')) && (await isVisible(page, 'lockUsePasswordBtn')));
    check(`${variant}: Pkg H1 no page errors`, errors.length === 0, errors.join(' | '));
    await context.close();
  }

  await checkPinLockAndOfflineToggle('classic');
  await checkPinLockAndOfflineToggle('simple');

  // v2.56.0 (Pkg E): 股利稅務試算在雙介面皆可開啟、顯示免責標示並可試算與儲存設定
  async function checkDividendTaxModal(variant) {
    const { context, page, errors } = await openApp(browser, variant);
    try {
      if (variant === 'classic') {
        await page.click('#bottomNav .nav-btn[data-tab="stocks"]');
        await page.waitForTimeout(200);
        await page.click('#openDividendTaxBtn');
      } else {
        await page.click('#simpleMoreBtn');
        await page.waitForTimeout(150);
        await clickMoreRow(page, 'dividend_tax');
      }
      await page.locator('#dividendTaxModalContent').waitFor({ state: 'visible', timeout: 5000 });
      const text = (await page.textContent('#dividendTaxModalContent')) || '';
      check(`${variant}: Pkg E dividend tax shows disclaimer`, text.includes('試算僅供參考'), text.slice(0, 120));
      await page.fill('#dtaxNetIncomeInput', '800000');
      await page.click('#dtaxSaveProfileBtn');
      await page.waitForTimeout(250);
      const afterText = (await page.textContent('#dividendTaxModalContent')) || '';
      check(`${variant}: Pkg E dividend tax shows combined vs separate comparison`, afterText.includes('合併計稅') && afterText.includes('分開計稅'));
      await closeOverlays(page);
      check(`${variant}: Pkg E dividend tax no page errors`, errors.length === 0, errors.join(' | '));
    } finally {
      await context.close();
    }
  }
  await checkDividendTaxModal('classic');
  await checkDividendTaxModal('simple');

  // v2.59.0 (Pkg F): 保單總覽在雙介面皆可開啟、新增一張保單並記錄一期保費
  async function checkInsuranceModal(variant) {
    const { context, page, errors } = await openApp(browser, variant);
    try {
      if (variant === 'classic') {
        await page.click('#bottomNav .nav-btn[data-tab="assets"]');
        await page.waitForTimeout(200);
        await page.evaluate(() => { document.getElementById('assetManualSection').open = true; });
        await page.click('#openInsuranceBtn');
      } else {
        await page.click('#simpleMoreBtn');
        await page.waitForTimeout(150);
        await clickMoreRow(page, 'insurance');
      }
      await page.locator('#insuranceModalContent').waitFor({ state: 'visible', timeout: 5000 });
      check(`${variant}: Pkg F insurance overview shows calendar`, await isVisible(page, 'insuranceCalendar'));
      await page.click('#insuranceAddBtn');
      await page.locator('#insurancePolicyForm').waitFor({ state: 'visible', timeout: 3000 });
      await page.fill('#insName', '測試終身醫療');
      await page.fill('#insInsurer', '測試人壽');
      await page.fill('#insPremium', '12000');
      await page.click('#insuranceSaveBtn');
      const card = page.locator('#insuranceModalContent .ins-card', { hasText: '測試終身醫療' });
      await card.waitFor({ state: 'visible', timeout: 3000 });
      check(`${variant}: Pkg F insurance policy added`, (await card.count()) === 1);
      await card.locator('[data-action="record"]').click();
      await page.locator('#insuranceRecordForm').waitFor({ state: 'visible', timeout: 3000 });
      const recordText = (await page.textContent('#insuranceRecordForm')) || '';
      check(`${variant}: Pkg F record form prefilled with 稅金與大額／保費`, recordText.includes('稅金與大額') && recordText.includes('保費'), recordText.slice(0, 120));
      await page.click('#insuranceRecordSaveBtn');
      await card.waitFor({ state: 'visible', timeout: 3000 });
      const cardText = (await card.textContent()) || '';
      check(`${variant}: Pkg F premium recorded for this period`, cardText.includes('已記錄'), cardText.slice(0, 200));
      // 同一期再記一次：表單顯示既有紀錄並停用送出
      await card.locator('[data-action="record"]').click();
      await page.locator('#insuranceRecordForm').waitFor({ state: 'visible', timeout: 3000 });
      check(`${variant}: Pkg F same period cannot be recorded twice`, await page.isDisabled('#insuranceRecordSaveBtn'));
      await closeOverlays(page);
      check(`${variant}: Pkg F insurance no page errors`, errors.length === 0, errors.join(' | '));
    } finally {
      await context.close();
    }
  }
  await checkInsuranceModal('classic');
  await checkInsuranceModal('simple');

  // v2.60.0 (Pkg G): 月結對帳精靈——兩個版本走完 6 步；離線時不呼叫快照；明確略過快照後可完成並標記；
  // 中途關閉可保留進度；隱私遮罩開啟時金額遮蔽
  async function checkMonthClose(variant) {
    const { context, page, errors } = await openApp(browser, variant);
    let snapshotCalls = 0;
    await page.route('**/api/automation/snapshot', (route) => {
      snapshotCalls++;
      return route.fulfill({ status: 500, json: { error: 'should not be called' } });
    });
    const masked = variant === 'simple';
    try {
      // 台灣時間 2026-12-27 10:00（月結時間窗內，目標月份 = 本月）
      await page.clock.setFixedTime(new Date('2026-12-27T02:00:00.000Z'));
      await page.evaluate(async (maskOn) => {
        const stamp = new Date().toISOString();
        const request = indexedDB.open('personal-finance-pwa-db');
        await new Promise((resolve, reject) => {
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction('kv', 'readwrite');
            const store = tx.objectStore('kv');
            const snapshot = store.get('snapshot');
            snapshot.onsuccess = () => {
              const base = { ledgerId: 'default', ticker: '', note: '', unitPrice: 1, createdAt: '2026-01-01T00:00:00.000Z' };
              store.put({
                ...snapshot.result,
                assetItems: [
                  { ...base, id: 'mc-bank', itemName: '月結測試活存', majorType: '資產', subCategory: '活存', liquidity: '高流動',
                    isLinkedSavings: true, isDefaultSavings: true, currency: 'TWD', quantityOrAmount: 10000, updateMode: '手動快照',
                    balanceAnchorDate: '2026-12-01', balanceAnchorAt: '2026-12-01T00:00:00.000Z', updatedAt: stamp },
                  { ...base, id: 'mc-card', itemName: '月結測試信用卡', majorType: '負債', subCategory: '信用卡', liquidity: '負債',
                    isCreditCard: true, creditBillingDay: 15, creditDueDay: 1, currency: 'TWD', quantityOrAmount: 0, updateMode: '手動快照',
                    balanceAnchorDate: '2026-12-01', balanceAnchorAt: '2026-12-01T00:00:00.000Z', updatedAt: stamp },
                  { ...base, id: 'mc-fund', itemName: '月結測試基金', majorType: '資產', subCategory: '中信基金', liquidity: '中流動',
                    currency: 'TWD', quantityOrAmount: 1000, updateMode: '手動快照', updatedAt: '2026-10-01T00:00:00.000Z' },
                ],
                cashflowLogs: [{
                  id: 'mc-other', date: '2026-12-10', yearMonth: '2026-12', type: '日常花費', category: '其他', itemName: '雜支',
                  amount: 500, currency: 'TWD', fxRate: 1, twdAmount: 500, source: '手動輸入', note: '', linkedAccountId: 'mc-bank',
                  ledgerId: 'default', createdAt: stamp, updatedAt: stamp,
                }],
                savingsAdjustments: [], installmentPlans: [], sinkingItems: [], recurringItems: [],
              }, 'snapshot');
            };
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onabort = () => { db.close(); reject(tx.error); };
          };
        });
        localStorage.setItem('finance_masked', maskOn ? '1' : '0');
      }, masked);
      await page.reload({ waitUntil: 'networkidle' });
      await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
      await page.waitForTimeout(300);

      const entryId = variant === 'classic' ? 'openMonthCloseBtn' : 'homeMonthCloseBtn';
      const openEntry = async () => {
        if (variant === 'classic') await page.click('#bottomNav .nav-btn[data-tab="assets"]');
        else await page.click('#simpleNav [data-simple-tab="home"]');
        await page.waitForTimeout(150);
        await page.click(`#${entryId}`);
        await page.locator('#monthCloseModalContent').waitFor({ state: 'visible', timeout: 5000 });
      };
      if (variant === 'simple') await page.click('#simpleNav [data-simple-tab="home"]');
      else await page.click('#bottomNav .nav-btn[data-tab="assets"]');
      await page.waitForTimeout(150);
      check(`${variant}: Pkg G entry shows 12 月月結`, (await isVisible(page, entryId)) && ((await page.textContent(`#${entryId}`)) || '').includes('12 月月結'));
      await openEntry();

      // 步驟 1：分類「其他」1 筆
      check(`${variant}: Pkg G step 1 counts 其他`, ((await page.textContent('#monthCloseStep1')) || '').includes('1 筆'));
      await page.click('#monthCloseNextBtn');

      // 中途關閉 → 保留進度 → 再打開從第 2 步接續（只在經典版測一次）
      if (variant === 'classic') {
        page.once('dialog', (d) => d.accept());
        await page.click('#closeModalBtn');
        await page.waitForTimeout(300);
        await openEntry();
        check('classic: Pkg G resumes saved progress at step 2', (await isVisible(page, 'monthCloseStep2')) && ((await page.textContent('#monthCloseModalContent')) || '').includes('接續'));
      }

      // 步驟 2：活存推算 9,500，實際 9,200 → 補記差額
      const bank = page.locator('#monthCloseStep2 [data-account-id="mc-bank"]');
      const bankText = (await bank.textContent()) || '';
      check(`${variant}: Pkg G savings amount ${masked ? 'masked' : 'shown'}`, masked ? bankText.includes('•••') && !bankText.includes('9,500') : bankText.includes('9,500'), bankText);
      await bank.locator('input[data-role="actual"]').fill('9200');
      await bank.locator('[data-action="compare"]').click();
      await bank.locator('[data-action="record-diff"]').click();
      await page.locator('#monthCloseStep2 [data-account-id="mc-bank"] .mc-done').waitFor({ state: 'visible', timeout: 3000 });
      check(`${variant}: Pkg G diff recorded`, ((await bank.textContent()) || '').includes('已補記差額'));
      await page.click('#monthCloseNextBtn');

      // 步驟 3：信用卡未繳 0 → 一致
      const card = page.locator('#monthCloseStep3 [data-account-id="mc-card"]');
      await card.locator('input[data-role="actual"]').fill('0');
      await card.locator('[data-action="compare"]').click();
      check(`${variant}: Pkg G card matches`, ((await page.textContent('#monthCloseStep3')) || '').includes('與實際一致'));
      await page.click('#monthCloseNextBtn');

      // 步驟 4：超過 25 天的手動資產
      const fund = page.locator('#monthCloseStep4 [data-asset-id="mc-fund"]');
      check(`${variant}: Pkg G stale asset listed`, (await fund.count()) === 1);
      await fund.locator('input[data-role="value"]').fill('1200');
      await fund.locator('[data-action="update-asset"]').click();
      await page.locator('#monthCloseStep4 [data-asset-id="mc-fund"] .mc-done').waitFor({ state: 'visible', timeout: 3000 });
      await page.click('#monthCloseNextBtn');

      // 步驟 5：本月回顧
      check(`${variant}: Pkg G review stats`, await isVisible(page, 'monthCloseReviewStats'));
      const reviewText = (await page.textContent('#monthCloseReviewStats')) || '';
      if (masked) check('simple: Pkg G review masks amounts', reviewText.includes('•••'), reviewText);
      await page.click('#monthCloseNextBtn');

      // 步驟 6：離線 → 變更尚未確認，不呼叫快照；完成按鈕停用直到明確略過
      check(`${variant}: Pkg G finish disabled before snapshot`, await page.isDisabled('#monthCloseFinishBtn'));
      await page.click('#monthCloseSnapshotBtn');
      await page.locator('#monthCloseSnapshotStatus').waitFor({ state: 'visible', timeout: 5000 });
      await page.waitForFunction(() => !document.getElementById('monthCloseSnapshotBtn')?.hasAttribute('disabled'), null, { timeout: 8000 });
      const status = (await page.textContent('#monthCloseSnapshotStatus')) || '';
      check(`${variant}: Pkg G snapshot blocked with a reason`, /同步|尚未|離線/.test(status) && status.includes('保留'), status);
      check(`${variant}: Pkg G snapshot API not called while unsynced`, snapshotCalls === 0, String(snapshotCalls));
      await page.click('#monthCloseSkipSnapshotBtn');
      await page.click('#monthCloseFinishBtn');
      await page.locator('#monthCloseSummary').waitFor({ state: 'visible', timeout: 3000 });
      const summary = (await page.textContent('#monthCloseSummary')) || '';
      check(`${variant}: Pkg G summary`, summary.includes('校準帳戶：2 個') && summary.includes('更新資產：1 項') && summary.includes('更新快照'), summary);
      check(`${variant}: Pkg G summary diff ${masked ? 'masked' : 'shown'}`, masked ? summary.includes('•••') : summary.includes('300'), summary);
      await page.click('#monthCloseDoneBtn');
      await page.waitForTimeout(200);
      check(`${variant}: Pkg G entry marked closed`, ((await page.textContent(`#${entryId}`)) || '').includes('已月結'));
      check(`${variant}: Pkg G no page errors`, errors.length === 0, errors.join(' | '));
    } finally {
      await context.close();
    }
  }
  await checkMonthClose('classic');
  await checkMonthClose('simple');

  // v2.63.0（Pkg M2 §4.3、§4.3a）: 月底、報稅季、兩個活存帳戶不足與異常留意同時出現時，首頁只展開一張警示，
  // 其餘收成晶片，最近交易的第一筆仍在固定底部導覽上方
  async function checkHomeAlerts() {
    const { context, page, errors } = await openApp(browser, 'simple');
    try {
      // 台灣時間 2027-05-29 10:00：月結時間窗、月底最後 3 天、報稅季
      await page.clock.setFixedTime(new Date('2027-05-29T02:00:00.000Z'));
      await page.evaluate(async () => {
        const stamp = new Date().toISOString();
        const request = indexedDB.open('personal-finance-pwa-db');
        await new Promise((resolve, reject) => {
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction('kv', 'readwrite');
            const store = tx.objectStore('kv');
            const snapshot = store.get('snapshot');
            snapshot.onsuccess = () => {
              const bank = {
                itemName: '提醒測試活存A', id: 'ha-bank-a', ledgerId: 'default', majorType: '資產', subCategory: '活存', liquidity: '高',
                isLinkedSavings: true, isDefaultSavings: true, currency: 'TWD', quantityOrAmount: 100, unitPrice: 1, ticker: '',
                updateMode: '手動快照', note: '', createdAt: stamp, updatedAt: stamp,
              };
              const bill = (id, accountId, name) => ({
                id, ledgerId: 'default', linkedAccountId: accountId, itemName: name, amount: 800, type: '固定支出', currency: 'TWD',
                category: '房租', cycle: '一次性', billingSpec: '2027-05', postDay: 30, status: '啟用', note: '', createdAt: stamp, updatedAt: stamp,
              });
              const log = (id, date, itemName, amount) => ({
                id, date, yearMonth: date.slice(0, 7), type: '日常花費', category: '餐飲', itemName, amount, currency: 'TWD', fxRate: 1,
                twdAmount: amount, source: '手動輸入', note: '', linkedAccountId: null, ledgerId: 'default', createdAt: stamp, updatedAt: stamp,
              });
              store.put({
                ...snapshot.result,
                assetItems: [bank, { ...bank, id: 'ha-bank-b', itemName: '提醒測試活存B', isDefaultSavings: false }],
                recurringItems: [bill('ha-bill-a', 'ha-bank-a', '提醒測試房租A'), bill('ha-bill-b', 'ha-bank-b', '提醒測試房租B')],
                cashflowLogs: [
                  log('ha-dup-1', '2027-05-28', '提醒測試咖啡', 188),
                  log('ha-dup-2', '2027-05-28', '提醒測試咖啡', 188),
                  log('ha-latest', '2027-05-29', '提醒測試最新午餐', 120),
                ],
                savingsAdjustments: [], installmentPlans: [], sinkingItems: [],
              }, 'snapshot');
            };
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onabort = () => { db.close(); reject(tx.error); };
          };
        });
        localStorage.setItem('finance_masked', '0');
        localStorage.removeItem('finance_tax_season_banner_dismissed_year');
      });
      await page.reload({ waitUntil: 'networkidle' });
      await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
      await page.click('#simpleNav [data-simple-tab="home"]');
      // AI 狀態與異常留意卡都在首頁渲染之後才到；等兩者都到齊再檢查（§4.3a-5）
      await page.locator('#homeAiHealthBtn').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('#homeInsightsCard .insights-item').first().waitFor({ state: 'attached', timeout: 5000 });
      await page.waitForTimeout(150);

      const fullCards = () => page.evaluate(() => ['homeForecastWarnings', 'homeInsightsCard', 'homeTaxSeasonBanner'].filter((id) => {
        const n = document.getElementById(id);
        const r = n.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }));
      const chipKeys = () => page.$$eval('#homeRemindersBar [data-alert-chip]', (cs) => cs.map((c) => c.dataset.alertChip));

      check('home alerts: only the highest-priority warning is a full card after the lazy card loads',
        JSON.stringify(await fullCards()) === '["homeForecastWarnings"]', JSON.stringify(await fullCards()));
      check('home alerts: the other warnings become chips in the reminders bar', JSON.stringify(await chipKeys()) === '["insights","tax"]', JSON.stringify(await chipKeys()));
      check('home alerts: periodic entries share the reminders bar',
        await page.evaluate(() => ['homeMonthCloseBtn', 'homeMonthlyWrappedBtn', 'homeAiHealthBtn'].every((id) => {
          const n = document.getElementById(id);
          return n?.parentElement?.id === 'homeRemindersBar' && !n.hidden;
        })));
      check('home alerts: AI and 買前問問 are one row of pills',
        await page.evaluate(() => ['homeAiTextBtn', 'homeAiPhotoBtn', 'homeAiAskBtn', 'homeAffordabilityBtn'].every((id) => document.getElementById(id)?.parentElement?.id === 'homeQuickBar')
          && document.getElementById('homeQuickBar').getBoundingClientRect().height <= 44));
      check('home alerts: two short accounts show one row and a fold',
        (await page.locator('#homeForecastWarnings .forecast-warning').evaluateAll((rows) => rows.filter((r) => r.getBoundingClientRect().height > 0).length)) === 1
        && ((await page.textContent('#homeForecastMore')) || '').includes('另有 1 個帳戶不足'));
      const firstRowAboveNav = () => page.evaluate(() => {
        const title = document.querySelector('#homeRecentList .item-title');
        const nav = document.getElementById('simpleNav');
        return Boolean(title && nav) && title.getBoundingClientRect().bottom < nav.getBoundingClientRect().top;
      });
      check('home alerts: the first recent transaction is above the bottom nav', await firstRowAboveNav());
      check('home alerts: single ledger hides the ledger bar', !(await isVisible(page, 'homeLedgerBar')));

      await page.click('#homeForecastMore');
      check('home alerts: the fold reveals every short account',
        (await page.locator('#homeForecastWarnings .forecast-warning').evaluateAll((rows) => rows.filter((r) => r.getBoundingClientRect().height > 0).length)) === 2
        && !(await isVisible(page, 'homeForecastMore')));

      await page.click('#homeRemindersBar [data-alert-chip="insights"]');
      check('home alerts: a chip swaps which warning is open',
        JSON.stringify(await fullCards()) === '["homeInsightsCard"]' && JSON.stringify(await chipKeys()) === '["forecast","tax"]',
        JSON.stringify([await fullCards(), await chipKeys()]));

      await page.click('#homeRemindersBar [data-alert-chip="tax"]');
      check('home alerts: the tax chip opens the tax banner', JSON.stringify(await fullCards()) === '["homeTaxSeasonBanner"]');
      await page.click('#homeTaxSeasonBanner .tax-season-banner-close');
      await page.waitForTimeout(100);
      check('home alerts: closing the open warning leaves no stale chip and opens the next one',
        JSON.stringify(await fullCards()) === '["homeForecastWarnings"]' && JSON.stringify(await chipKeys()) === '["insights"]',
        JSON.stringify([await fullCards(), await chipKeys()]));

      // closing a warning while it is a chip: reload so the tax banner returns, then dismiss it from the expanded state of another card
      await page.evaluate(() => localStorage.removeItem('finance_tax_season_banner_dismissed_year'));
      await page.reload({ waitUntil: 'networkidle' });
      await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
      await page.click('#simpleNav [data-simple-tab="home"]');
      await page.locator('#homeInsightsCard .insights-item').first().waitFor({ state: 'attached', timeout: 5000 });
      await page.waitForTimeout(150);
      check('home alerts: after a reload still exactly one full card', (await fullCards()).length === 1, JSON.stringify(await fullCards()));
      await page.evaluate(() => document.querySelector('#homeTaxSeasonBanner .tax-season-banner-close')?.click());
      await page.waitForTimeout(100);
      check('home alerts: closing a collapsed warning removes its chip',
        !(await chipKeys()).includes('tax') && (await fullCards()).length === 1, JSON.stringify([await fullCards(), await chipKeys()]));
      check('home alerts: no page errors', errors.length === 0, errors.join(' | '));
    } finally {
      await context.close();
    }
  }
  await checkHomeAlerts();

  // v2.64.0（Pkg M3 §5.2）：資產頁去重 —— 自動區排除股票、配置固定「比例＋金額」、活存的校準與排序搬到「現金與活存」
  async function checkAssetsDedup(variant, { editable = 2 } = {}) {
    const { context, page, errors } = await openApp(browser, variant);
    const classic = variant === 'classic';
    try {
      // 台灣時間 2027-05-12：不在月結時間窗（25 日～次月 5 日）
      await page.clock.setFixedTime(new Date('2027-05-12T02:00:00.000Z'));
      await page.evaluate(async (count) => {
        const stamp = new Date().toISOString();
        const request = indexedDB.open('personal-finance-pwa-db');
        await new Promise((resolve, reject) => {
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction('kv', 'readwrite');
            const store = tx.objectStore('kv');
            const snapshot = store.get('snapshot');
            snapshot.onsuccess = () => {
              const snap = snapshot.result || {};
              const asset = (id, over) => ({
                id, ledgerId: 'default', majorType: '資產', liquidity: '高', isLinkedSavings: false, isDefaultSavings: false,
                currency: 'TWD', quantityOrAmount: 1000, unitPrice: 1, ticker: '', updateMode: '手動快照', note: '',
                createdAt: stamp, updatedAt: stamp, ...over,
              });
              const bank = (id, name, sortOrder, over = {}) =>
                asset(id, { itemName: name, subCategory: '活存', isLinkedSavings: true, sortOrder, ...over });
              const banks = [bank('dd-bank-a', '去重測試活存A', 1, { isDefaultSavings: true })];
              if (count >= 2) banks.push(bank('dd-bank-b', '去重測試活存B', 2));
              banks.push(bank('dd-bank-ro', '唯讀共同活存', 3, { ledgerId: 'dd-ro-ledger', isDefaultSavings: true }));
              store.put({
                ...snap,
                ledgers: [...(snap.ledgers || []).filter((l) => l.id !== 'dd-ro-ledger'), {
                  id: 'dd-ro-ledger', name: '唯讀共同帳本', includeInNetWorth: true, note: '', createdAt: stamp, updatedAt: stamp,
                  isShared: true, myRole: 'viewer', ownerDisplayName: '朋友', memberCount: 2,
                }],
                assetItems: [
                  ...banks,
                  asset('dd-stock', { itemName: '去重測試台積電', subCategory: '台股', ticker: '2330', updateMode: '自動更新', quantityOrAmount: 10, unitPrice: 900, sortOrder: 4 }),
                  asset('dd-usd', { itemName: '去重測試美金', subCategory: '美金', currency: 'USD', updateMode: '自動更新', quantityOrAmount: 100, sortOrder: 5 }),
                ],
                cashflowLogs: [], savingsAdjustments: [], installmentPlans: [], sinkingItems: [], recurringItems: [],
              }, 'snapshot');
            };
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onabort = () => { db.close(); reject(tx.error); };
          };
        });
        localStorage.setItem('finance_masked', '0');
        localStorage.setItem('finance_alloc_mode', 'pct');
      }, editable);
      await page.reload({ waitUntil: 'networkidle' });
      await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
      await page.click(classic ? '#bottomNav [data-tab="assets"]' : '#simpleNav [data-simple-tab="assets"]');
      await page.locator('#allocLegend .alloc-tile').first().waitFor({ state: 'visible' });
      const tag = `${variant}${editable === 1 ? ' (1 editable)' : ''}`;

      if (editable === 1) {
        await page.click('#simpleAccountsRow');
        await page.locator('#accountsList').waitFor({ state: 'visible' });
        check(`${tag}: one editable plus one read-only account shows no sort button`, !(await isVisible(page, 'accountsReorderBtn')));
        check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
        return;
      }

      const autoText = await page.textContent('#autoAssetsList');
      if (classic) {
        check('classic: auto assets still list stocks and foreign currency', autoText.includes('去重測試台積電') && autoText.includes('去重測試美金'), autoText);
        check('classic: alloc tiles keep the saved 比例 mode', await page.locator('#allocLegend .alloc-secondary-val').count() === 0
          && await page.locator('#allocModeToggle [data-alloc-mode="pct"]').evaluate((b) => b.classList.contains('active')));
        check('classic: savings list and its sort button stay on assets', await isVisible(page, 'savingsAccountsList') && await isVisible(page, 'reorderSavingsBtn'));
      } else {
        check('simple: auto assets skip stocks but keep foreign currency',
          await isVisible(page, 'assetInvestmentsSection') && autoText.includes('去重測試美金') && !autoText.includes('去重測試台積電'), autoText);
        check('simple: alloc tiles show amount and share even with a saved 比例 mode',
          await page.locator('#allocLegend .alloc-secondary-val').count() > 0
          && await page.evaluate(() => localStorage.getItem('finance_alloc_mode')) === 'pct');
      }

      await page.click(classic ? '#savingsViewAllBtn' : '#simpleAccountsRow');
      await page.locator('#accountsList').waitFor({ state: 'visible' });
      check(`${tag}: two editable accounts show the sort button`, await isVisible(page, 'accountsReorderBtn'));
      await page.click('#accountsReorderBtn');
      const reorderIds = () => page.locator('#accountsReorderList [data-reorder-id]').evaluateAll((rows) => rows.map((r) => r.dataset.reorderId));
      check(`${tag}: sort list holds only the editable accounts`, JSON.stringify(await reorderIds()) === JSON.stringify(['dd-bank-a', 'dd-bank-b']),
        JSON.stringify(await reorderIds()));
      await page.getByRole('button', { name: '將 去重測試活存B 上移' }).click();
      await page.getByRole('button', { name: '儲存排序' }).click();
      await page.locator('#accountsList').waitFor({ state: 'visible' });
      const order = await page.locator('#accountsList [data-account-id]').evaluateAll((cards) => cards.map((c) => c.dataset.accountId));
      check(`${tag}: saved order is kept and the read-only account stays in place`,
        order.indexOf('dd-bank-b') < order.indexOf('dd-bank-a') && order.indexOf('dd-bank-ro') > order.indexOf('dd-bank-a'), JSON.stringify(order));

      await page.click('#accountsList [data-account-id="dd-bank-ro"]');
      await page.locator('#accountDetailCard').waitFor({ state: 'visible' });
      check(`${tag}: read-only account has no reconcile button`, !(await isVisible(page, 'accountReconcileBtn')));
      await page.click('#tab-accounts [data-accounts-back]');
      await page.click('#accountsList [data-account-id="dd-bank-a"]');
      await page.locator('#accountReconcileBtn').waitFor({ state: 'visible' });
      await page.click('#accountReconcileBtn');
      await page.fill('#recActual', '4321');
      await page.getByRole('button', { name: '確認校準餘額' }).click();
      await page.waitForFunction(() => document.getElementById('accountDetailCard')?.textContent.includes('4,321'));
      check(`${tag}: reconcile from the account detail updates the balance`,
        (await page.textContent('#accountDetailCard')).includes('4,321'));
      check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
    } finally {
      await context.close();
    }
  }
  await checkAssetsDedup('classic');
  await checkAssetsDedup('simple');
  await checkAssetsDedup('simple', { editable: 1 });

  // v2.65.0 (Pkg N §8.1): 連接 AI 助理（MCP）設定——建立、只顯示一次、撤銷、關閉與離線
  async function checkMcpTokens(variant) {
    const TOKEN = `pfm_${'Ab1-'.repeat(10)}xyz`;
    const server = { enabled: true, tokens: [], posts: [], deletes: [], reject: true };
    const { context, page, errors } = await openApp(browser, variant, { permissions: ['clipboard-read', 'clipboard-write'] });
    try {
      await page.route('**/api/auth/status', (route) => route.fulfill({ json: {
        initialized: true, authenticated: true, pinEnabled: false, pinId: null, pinRev: 0, passkeyCount: 0, passkeys: [], securityNotices: [],
        user: { id: 'mcp-user', username: 'mcp', displayName: 'MCP 測試', role: 'member', showUtilityTab: false },
      } }));
      await page.route('**/api/mcp-tokens**', (route) => {
        const req = route.request();
        if (req.method() === 'POST') {
          const body = req.postDataJSON();
          server.posts.push(body);
          if (server.reject) return route.fulfill({ status: 403, json: { error: '主密碼不正確。', code: 'INVALID_PASSWORD' } });
          const info = {
            id: 't1', name: body.name, hint: TOKEN.slice(-4), scopes: body.scopes, createdAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + body.expiresInDays * 864e5).toISOString(), lastUsedAt: null, status: 'active',
          };
          server.tokens.push(info);
          return route.fulfill({ json: { ok: true, token: TOKEN, tokenInfo: info } });
        }
        if (req.method() === 'DELETE') {
          server.deletes.push(new URL(req.url()).pathname);
          server.tokens.forEach((t) => { t.status = 'revoked'; });
          return route.fulfill({ json: { ok: true } });
        }
        return route.fulfill({ json: { ok: true, enabled: server.enabled, tokens: server.tokens } });
      });
      await page.reload({ waitUntil: 'networkidle' });
      await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
      const openSettings = async () => {
        await closeOverlays(page);
        if (variant === 'classic') await page.click('#securityBtn');
        else {
          await page.click('#simpleMoreBtn');
          await clickMoreRow(page, 'settings');
        }
        await page.waitForTimeout(300);
      };
      const tokenInPage = () => page.evaluate((t) => document.documentElement.outerHTML.includes(t) || JSON.stringify({ ...localStorage, ...sessionStorage }).includes(t), TOKEN);

      await openSettings();
      await page.click('#openMcpTokensBtn');
      await page.click('#mcpCreateBtn');
      const scopes = () => page.locator('.mcp-scope input').evaluateAll((n) => n.map((i) => i.checked));
      check(`${variant}: MCP form opens only the summary scope by default`, JSON.stringify(await scopes()) === '[true,false,false,false]');
      await page.fill('#mcpName', '我的 Claude');
      await page.fill('#mcpPassword', 'wrong-password');
      await page.locator('.mcp-scope .slider').first().click();
      await page.locator('.mcp-form button[type="submit"]').click();
      check(`${variant}: MCP form needs at least one scope`, server.posts.length === 0 && (await page.textContent('.mcp-form [role="alert"]')).includes('至少'));
      await page.locator('.mcp-scope .slider').first().click();
      await page.locator('.mcp-scope .slider').nth(2).click();
      await page.locator('.mcp-form button[type="submit"]').click();
      await page.waitForFunction(() => document.querySelector('.mcp-form [role="alert"]')?.textContent.includes('主密碼不正確'));
      check(`${variant}: MCP wrong password keeps the form but clears the password`,
        await page.inputValue('#mcpName') === '我的 Claude' && await page.inputValue('#mcpPassword') === '');
      server.reject = false;
      await page.fill('#mcpPassword', 'test-password');
      await page.locator('.mcp-form button[type="submit"]').click();
      await page.locator('#mcpCreated').waitFor({ state: 'visible' });
      const sent = server.posts.at(-1);
      check(`${variant}: MCP create sends the chosen scopes and expiry`,
        JSON.stringify(sent.scopes) === '["summary:read","transactions:read"]' && sent.expiresInDays === 90, JSON.stringify(sent.scopes));
      await page.getByRole('button', { name: '複製指令' }).click();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      check(`${variant}: MCP copies the Claude Code command`,
        copied === `claude mcp add --transport http jinliuyu ${base}/api/mcp --header "Authorization: Bearer ${TOKEN}"`);
      check(`${variant}: MCP window fits the screen`, await page.evaluate(() => {
        const sheet = document.getElementById('modalSheet');
        return sheet.scrollWidth <= sheet.clientWidth + 1;
      }));
      await page.click('#closeModalBtn');
      await page.waitForTimeout(100);
      check(`${variant}: MCP token is gone after closing the window`, !(await tokenInPage()));

      await openSettings();
      await page.click('#openMcpTokensBtn');
      await page.locator('[data-mcp-token="active"]').waitFor({ state: 'visible' });
      const card = await page.textContent('[data-mcp-token="active"]');
      check(`${variant}: MCP list shows name, hint and scopes only`,
        card.includes('我的 Claude') && card.includes(TOKEN.slice(-4)) && card.includes('彙總、逐筆帳目') && !(await tokenInPage()), card);

      // 管理員關閉功能：仍可撤銷，不能建立；沒有有效權杖後入口消失（§4.8）
      server.enabled = false;
      await openSettings();
      await page.waitForFunction(() => document.getElementById('mcpSettingsSlot')?.textContent.includes('管理員已關閉'));
      await page.click('#openMcpTokensBtn');
      await page.locator('[data-mcp-token="active"]').waitFor({ state: 'visible' });
      check(`${variant}: MCP switched off hides create`, await page.locator('#mcpCreateBtn').count() === 0);
      page.once('dialog', (d) => void d.accept());
      await page.getByRole('button', { name: '撤銷「我的 Claude」' }).click();
      await page.waitForFunction(() => !document.querySelector('[data-mcp-token="active"]') && document.querySelector('[data-mcp-token="revoked"]'));
      check(`${variant}: MCP revoke calls the server`, server.deletes.join() === '/api/mcp-tokens/t1', server.deletes.join());
      await openSettings();
      check(`${variant}: MCP entry is hidden when off and nothing is left to revoke`, await page.locator('#openMcpTokensBtn').count() === 0);

      server.enabled = true;
      await openSettings();
      await page.locator('#openMcpTokensBtn').waitFor({ state: 'visible' });
      await context.setOffline(true);
      await openSettings();
      check(`${variant}: MCP entry is disabled with a reason while offline`,
        await page.locator('#openMcpTokensBtn').isDisabled() && (await page.textContent('#mcpSettingsSlot')).includes('需要網路'));
      await context.setOffline(false);
      check(`${variant}: MCP settings have no page errors`, errors.length === 0, errors.join(' | '));
    } finally {
      await context.close();
    }
  }
  await checkMcpTokens('classic');
  await checkMcpTokens('simple');

  // Pkg LS1 (SDD §7.2): launch splash playback, skip, reduced-motion, CSS cap, stalled bootstrap, and chunked HTML
  async function checkLaunchSplash() {
    const MAX_MS = 1600;
    const rawHtml = readFileSync(resolve(root, 'index.html'));

    // 1. Default classic: topmost on load, auto-removed with data-launching within MAX_MS + 200ms, no replay
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      try {
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        const top = await page.evaluate(() => {
          const el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
          const splash = document.getElementById('launchSplash');
          return { exists: Boolean(splash), isTop: Boolean(splash && el && (el === splash || splash.contains(el))) };
        });
        check('splash: present and topmost on load', top.exists && top.isTop, JSON.stringify(top));
        await page.waitForFunction(() => !document.getElementById('launchSplash') && !document.documentElement.hasAttribute('data-launching'), null, { timeout: MAX_MS + 400 });
        check('splash: removed and data-launching cleared within MAX_MS', true);
        const replayed = await page.evaluate(() => {
          document.dispatchEvent(new Event('visibilitychange'));
          window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
          return Boolean(document.getElementById('launchSplash'));
        });
        check('splash: does not replay on visibilitychange/pageshow', !replayed);
        check('splash: no page errors on default load', errors.length === 0, errors.join(' | '));
      } finally {
        await context.close();
      }
    }

    // 2. Tap skip swallows click so button underneath gets 0 clicks
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      await context.addInitScript(() => {
        window.__underClicks = 0;
        document.addEventListener('DOMContentLoaded', () => {
          const btn = document.createElement('button');
          btn.id = '__splashUnderBtn';
          btn.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:1;opacity:0;';
          btn.addEventListener('click', () => { window.__underClicks += 1; });
          document.body.appendChild(btn);
        });
      });
      const page = await context.newPage();
      try {
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        await page.mouse.click(195, 422);
        await page.waitForTimeout(350);
        const state = await page.evaluate(() => ({
          goneOrLeaving: !document.getElementById('launchSplash') || document.getElementById('launchSplash').classList.contains('launch-splash--leaving'),
          underClicks: window.__underClicks,
        }));
        check('splash: tap skips and swallows click', state.goneOrLeaving && state.underClicks === 0, JSON.stringify(state));
      } finally {
        await context.close();
      }
    }

    // 3. Keyboard skip (Enter/Space/Escape skip & stop propagation; 'a' does not skip)
    for (const key of ['Enter', ' ', 'Escape']) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      await context.addInitScript(() => {
        window.__bubbledKeys = [];
        document.addEventListener('keydown', (e) => { window.__bubbledKeys.push(e.key); });
      });
      const page = await context.newPage();
      try {
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        await page.keyboard.press(key === ' ' ? 'Space' : key);
        await page.waitForTimeout(350);
        const state = await page.evaluate((k) => ({
          goneOrLeaving: !document.getElementById('launchSplash') || document.getElementById('launchSplash').classList.contains('launch-splash--leaving'),
          bubbled: window.__bubbledKeys.includes(k),
        }), key);
        check(`splash: key ${key === ' ' ? 'Space' : key} skips without bubbling`, state.goneOrLeaving && !state.bubbled, JSON.stringify(state));
      } finally {
        await context.close();
      }
    }
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      const page = await context.newPage();
      try {
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        await page.keyboard.press('a');
        await page.waitForTimeout(100);
        const stillThere = await page.evaluate(() => {
          const el = document.getElementById('launchSplash');
          return Boolean(el && !el.classList.contains('launch-splash--leaving'));
        });
        check('splash: unrelated key "a" does not skip', stillThere);
      } finally {
        await context.close();
      }
    }

    // 4. Reduced motion & theme colors (chen) & toggle off
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
      await context.addInitScript(() => { localStorage.setItem('finance_theme_pack', 'chen'); });
      const page = await context.newPage();
      try {
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        const info = await page.evaluate(() => {
          const splash = document.getElementById('launchSplash');
          const bg = splash ? getComputedStyle(splash).backgroundColor : '';
          const stageNodes = Array.from(document.querySelectorAll('#launchSplashStage, #launchSplashStage *'));
          const anyAnim = stageNodes.some((n) => getComputedStyle(n).animationName !== 'none');
          return { bg, anyAnim };
        });
        check('splash: chen background color is #080F17', info.bg === 'rgb(8, 15, 23)', JSON.stringify(info));
        check('splash: reduced motion disables stage animations', !info.anyAnim, JSON.stringify(info));
      } finally {
        await context.close();
      }
    }
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      await context.addInitScript(() => { localStorage.setItem('finance_launch_splash', '0'); });
      const page = await context.newPage();
      try {
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        const hidden = await page.evaluate(() => {
          const el = document.getElementById('launchSplash');
          return !el || getComputedStyle(el).display === 'none';
        });
        check('splash: toggle off hides splash immediately', hidden);
      } finally {
        await context.close();
      }
    }

    // 5. Main JS delayed 3s: CSS cap hides splash and stops intercepting clicks within MAX_MS + 200ms
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      await context.addInitScript(() => {
        window.__capClicks = 0;
        document.addEventListener('DOMContentLoaded', () => {
          const btn = document.createElement('button');
          btn.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:1;opacity:0;';
          btn.addEventListener('click', () => { window.__capClicks += 1; });
          document.body.appendChild(btn);
        });
      });
      const page = await context.newPage();
      await page.route('**/assets/index-*.js', async (route) => {
        await new Promise((r) => setTimeout(r, 3000));
        await route.continue().catch(() => {});
      });
      try {
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(MAX_MS + 200);
        await page.mouse.click(195, 422);
        const state = await page.evaluate(() => {
          const el = document.getElementById('launchSplash');
          return { hidden: !el || getComputedStyle(el).visibility === 'hidden', clicks: window.__capClicks };
        });
        check('splash: CSS cap frees clicks when main JS is delayed 3s', state.hidden && state.clicks === 1, JSON.stringify(state));
      } finally {
        await context.close();
      }
    }

    // 6. Stalled bootstrap (indexedDB.open never resolves): animationend cleans up DOM & keyboard listener
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      await context.addInitScript(() => {
        indexedDB.open = () => ({ addEventListener() {}, removeEventListener() {}, result: undefined });
        window.__stallClicks = 0;
        document.addEventListener('DOMContentLoaded', () => {
          const btn = document.createElement('button');
          btn.id = '__stallBtn';
          btn.textContent = 'ok';
          btn.addEventListener('click', () => { window.__stallClicks += 1; });
          document.body.appendChild(btn);
          btn.focus();
        });
      });
      const page = await context.newPage();
      try {
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => !document.getElementById('launchSplash'), null, { timeout: MAX_MS + 1000 });
        await page.keyboard.press('Enter');
        await page.keyboard.press('Space');
        const state = await page.evaluate(() => ({
          noAttr: !document.documentElement.hasAttribute('data-launching'),
          clicks: window.__stallClicks,
        }));
        check('splash: stalled bootstrap cleans up DOM and keyboard listener', state.noAttr && state.clicks === 2, JSON.stringify(state));
      } finally {
        await context.close();
      }
    }

    // 7. P1 regression: 3-chunk HTML ensures chunk-2 images (hero + 4 swords) bind via MutationObserver before DOMContentLoaded
    {
      const htmlStr = rawHtml.toString('utf8');
      const stageIdx = htmlStr.indexOf('id="launchSplashStage"');
      const split1 = stageIdx + 200;
      const split2 = htmlStr.indexOf('<div id="themeBgLayer"');
      const chunkServer = createServer((req, res) => {
        const u = new URL(req.url, 'http://localhost');
        if (u.pathname === '/') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.write(htmlStr.slice(0, split1));
          setTimeout(() => {
            res.write(htmlStr.slice(split1, split2));
            setTimeout(() => {
              res.end(htmlStr.slice(split2));
            }, 400);
          }, 400);
          return;
        }
        let f = resolve(root, '.' + u.pathname);
        if (!f.startsWith(root) || !existsSync(f) || statSync(f).isDirectory()) f = resolve(root, 'index.html');
        res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
        res.end(readFileSync(f));
      });
      await new Promise((r) => chunkServer.listen(0, '127.0.0.1', r));
      const chunkBase = `http://localhost:${chunkServer.address().port}`;
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      await context.addInitScript(() => {
        localStorage.setItem('finance_theme_pack', 'chen');
        localStorage.setItem('finance_launch_splash', '1');
        window.__splashSrcTimes = {};
        window.__dclAt = null;
        const obs = new MutationObserver(() => {
          document.querySelectorAll('[data-splash-pack="chen"] img[data-splash-src]').forEach((img) => {
            const key = img.getAttribute('data-splash-src');
            if (key && img.getAttribute('src') && !(key in window.__splashSrcTimes)) {
              window.__splashSrcTimes[key] = performance.now();
            }
          });
        });
        obs.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
        document.addEventListener('DOMContentLoaded', () => {
          window.__dclAt = performance.now();
          obs.disconnect();
        }, { once: true });
      });
      const page = await context.newPage();
      try {
        await page.goto(chunkBase + '/', { waitUntil: 'domcontentloaded' });
        const result = await page.evaluate(() => ({
          dclAt: window.__dclAt,
          times: window.__splashSrcTimes,
          srcs: Array.from(document.querySelectorAll('[data-splash-pack="chen"] img[data-splash-src]')).map((img) => ({
            expected: img.getAttribute('data-splash-src'),
            actual: img.getAttribute('src'),
          })),
        }));
        const allSet = result.srcs.length === 6 && result.srcs.every((x) => x.actual === x.expected);
        const chunk2Keys = [
          '/splash/chen/sword_chuyi.webp',
          '/splash/chen/sword_shiwu.webp',
          '/splash/chen/sword_cage.webp',
          '/splash/chen/sword_silver.webp',
          '/splash/chen/hero_standing.webp',
        ];
        const allChunk2BeforeDcl = typeof result.dclAt === 'number' && chunk2Keys.every((k) => {
          const t = result.times[k];
          return typeof t === 'number' && t < result.dclAt - 100;
        });
        check('splash: chunked HTML sets src on all 6 chen images', allSet, JSON.stringify(result.srcs));
        check('splash: MutationObserver binds hero and 4 swords before DOMContentLoaded', allChunk2BeforeDcl, JSON.stringify({ times: result.times, dclAt: result.dclAt }));
      } finally {
        await context.close();
        chunkServer.close();
      }
    }

    // 8. Main JS returns 404 (SDD §7.2 #10): CSS cap hides splash and stops intercepting clicks within MAX_MS + 200ms
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      await context.addInitScript(() => {
        window.__errClicks = 0;
        document.addEventListener('DOMContentLoaded', () => {
          const btn = document.createElement('button');
          btn.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:1;opacity:0;';
          btn.addEventListener('click', () => { window.__errClicks += 1; });
          document.body.appendChild(btn);
        });
      });
      const page = await context.newPage();
      await page.route('**/assets/index-*.js', (route) => route.fulfill({ status: 404, body: 'not found' }));
      try {
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(MAX_MS + 200);
        await page.mouse.click(195, 422);
        const state = await page.evaluate(() => {
          const el = document.getElementById('launchSplash');
          return { hidden: !el || getComputedStyle(el).visibility === 'hidden', clicks: window.__errClicks };
        });
        check('splash: CSS cap frees clicks when main JS returns 404', state.hidden && state.clicks === 1, JSON.stringify(state));
      } finally {
        await context.close();
      }
    }

    // 9. Slow/failed splash image does not block DOM or App init, and falls back to /icons/icon-192.png (SDD §7.2 #16)
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      await context.addInitScript(() => {
        localStorage.setItem('finance_theme_pack', 'pug');
      });
      const page = await context.newPage();
      let imageResponded = false;
      await page.route('**/splash/pug/waving.webp', async (route) => {
        await new Promise((r) => setTimeout(r, 3000));
        imageResponded = true;
        await route.continue().catch(() => {});
      });
      try {
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        const domReadyBeforeImg = await page.evaluate(() => Boolean(document.getElementById('tab-home')));
        check('splash: delayed image does not block main DOM parsing', domReadyBeforeImg && !imageResponded);
        await page.waitForFunction(() => !document.getElementById('launchSplash'), null, { timeout: MAX_MS + 400 });
        check('splash: delayed image does not block splash removal', true);
      } finally {
        await context.close();
      }
    }
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      await context.addInitScript(() => {
        localStorage.setItem('finance_theme_pack', 'pug');
        window.__pugImgLog = [];
        document.addEventListener('error', (e) => {
          const t = e.target;
          if (t && t.id === 'launchSplashIcon') {
            window.__pugImgTracked = t;
            window.__pugImgLog.push('error:' + (t.getAttribute('src') || ''));
          }
        }, true);
        document.addEventListener('load', (e) => {
          const t = e.target;
          if (t && t.id === 'launchSplashIcon') {
            window.__pugImgTracked = t;
            window.__pugImgLog.push('load:' + (t.getAttribute('src') || ''));
          }
        }, true);
      });
      const page = await context.newPage();
      await page.route('**/splash/pug/waving.webp', (route) => route.fulfill({ status: 404, body: '' }));
      try {
        await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => {
          const img = window.__pugImgTracked || document.getElementById('launchSplashIcon');
          return window.__pugImgLog.includes('load:/icons/icon-192.png') ||
            Boolean(img && img.getAttribute('src') === '/icons/icon-192.png' && img.complete && img.naturalWidth > 0);
        }, null, { timeout: 5000 }).catch(() => undefined);
        const state = await page.evaluate(() => {
          const img = window.__pugImgTracked || document.getElementById('launchSplashIcon');
          return {
            log: window.__pugImgLog,
            src: img ? img.getAttribute('src') : null,
            complete: img ? img.complete : null,
            naturalWidth: img ? img.naturalWidth : null,
          };
        });
        const ok = state.log.includes('load:/icons/icon-192.png') ||
          (state.src === '/icons/icon-192.png' && state.complete === true && state.naturalWidth > 0);
        check('splash: failed pug image falls back to /icons/icon-192.png', ok, JSON.stringify(state));
      } finally {
        await context.close();
      }
    }

    // 10. PIN cold-start (stays visible over app-concealed) and grace-period cold-start (SDD §7.2 #7 & #8)
    {
      const saltHex = '0123456789abcdef0123456789abcdef';
      const pinId = 'e2e0splash0pin01';
      const iterations = 1000;
      const hashHex = pbkdf2Sync('2580', Buffer.from(saltHex, 'hex'), iterations, 32, 'sha256').toString('hex');
      const userId = 'e2e-user';
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      await context.addInitScript(() => {
        if (sessionStorage.getItem('__e2eDropGrace') === '1') {
          sessionStorage.removeItem('__e2eDropGrace');
          localStorage.removeItem('finance_unlocked_activity');
        }
      });
      const page = await context.newPage();
      try {
        await page.goto(base + '/', { waitUntil: 'networkidle' });
        await page.waitForFunction(() => !document.getElementById('launchSplash'), null, { timeout: MAX_MS + 400 });
        await page.evaluate(
          async ({ saltHex, pinId, iterations, hashHex, userId }) => {
            localStorage.setItem('finance_last_account_v1', JSON.stringify({ id: userId, username: 'e2e', displayName: 'E2E' }));
            await new Promise((resolve, reject) => {
              const req = indexedDB.open(`personal-finance-pwa-db:${userId}`, 1);
              req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
                if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'mutationId' });
              };
              req.onsuccess = () => {
                const db = req.result;
                const tx = db.transaction('kv', 'readwrite');
                tx.objectStore('kv').put(
                  {
                    lastSyncedAt: new Date().toISOString(),
                    pinEnabled: true,
                    pinId,
                    pinRev: 1,
                    pinCheckedAt: Date.now(),
                    offlinePinEnabled: true,
                    pinLocal: { v: 1, pinId, salt: saltHex, iterations, hash: hashHex, length: 4, failCount: 0 },
                  },
                  'meta'
                );
                tx.oncomplete = () => { db.close(); resolve(); };
                tx.onerror = () => reject(tx.error);
              };
              req.onerror = () => reject(req.error);
            });
            sessionStorage.setItem('__e2eDropGrace', '1');
          },
          { saltHex, pinId, iterations, hashHex, userId }
        );

        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(200);
        const duringPin = await page.evaluate(() => {
          const splash = document.getElementById('launchSplash');
          const el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
          return {
            exists: Boolean(splash),
            visible: Boolean(splash && getComputedStyle(splash).visibility === 'visible'),
            isTop: Boolean(splash && el && (el === splash || splash.contains(el))),
          };
        });
        check('splash: stays visible and topmost during PIN cold start', duringPin.exists && duringPin.visible && duringPin.isTop, JSON.stringify(duringPin));

        await page.waitForFunction(() => !document.getElementById('launchSplash'), null, { timeout: MAX_MS + 400 });
        const afterPin = await page.evaluate(() => ({
          lockOpen: Boolean(document.getElementById('lockScreen')?.classList.contains('open')),
          appHidden: getComputedStyle(document.getElementById('tab-log')).visibility === 'hidden',
        }));
        check('splash: reveals lock screen with main UI concealed after fade', afterPin.lockOpen && afterPin.appHidden, JSON.stringify(afterPin));

        // Unlock with PIN (which writes finance_unlocked_activity via writeUnlockedActivity), then reload within grace period
        for (const d of ['2', '5', '8', '0']) {
          await page.click(`#pinPad [data-k="${d}"]`);
        }
        await page.waitForFunction(() => !document.getElementById('lockScreen')?.classList.contains('open'), null, { timeout: 5000 });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => !document.getElementById('launchSplash'), null, { timeout: MAX_MS + 400 });
        const graceLockOpen = await page.evaluate(() => Boolean(document.getElementById('lockScreen')?.classList.contains('open')));
        check('splash: grace-period cold start goes straight to app without lock screen', !graceLockOpen);
      } finally {
        await context.close();
      }
    }
  }
  await checkLaunchSplash();

  // Pkg LS2 (SDD_ios_startup_image.md §7.2): iOS startup links, media matching, independent toggle, and non-iOS isolation
  async function checkIosStartup() {
    // 1. Non-iOS Chromium: no apple-touch-startup-image links, no /ios-startup/ requests, no toggle in Theme Studio
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      await context.addInitScript(() => { localStorage.setItem('finance_ui_variant', 'classic'); });
      const page = await context.newPage();
      const startupReqs = [];
      page.on('request', (req) => {
        if (req.url().includes('/ios-startup/')) startupReqs.push(req.url());
      });
      try {
        await page.goto(base + '/', { waitUntil: 'networkidle' });
        await page.waitForFunction(() => !document.getElementById('launchSplash'), null, { timeout: 5000 });
        const linkCount = await page.evaluate(() => document.querySelectorAll('link[rel="apple-touch-startup-image"]').length);
        check('ios-startup: non-iOS injects 0 links', linkCount === 0, String(linkCount));
        check('ios-startup: non-iOS makes 0 /ios-startup/ requests', startupReqs.length === 0, startupReqs.join(','));
        await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
        await page.click('#securityBtn');
        await page.locator('#launchSplashToggle').waitFor({ state: 'visible', timeout: 5000 });
        const toggleCount = await page.locator('#iosStartupImageToggle').count();
        check('ios-startup: non-iOS hides toggle in Theme Studio', toggleCount === 0);
      } finally {
        await context.close();
      }
    }

    // 2. Simulated iPhone (430x932 @3, pug, light): 24 links, 1 matching href returning image/png, 0 auto downloads
    {
      const context = await browser.newContext({
        viewport: { width: 430, height: 932 },
        deviceScaleFactor: 3,
        colorScheme: 'light',
        serviceWorkers: 'block',
      });
      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'standalone', { value: false, configurable: true });
        localStorage.setItem('finance_ui_variant', 'classic');
        localStorage.setItem('finance_theme_pack', 'pug');
      });
      const page = await context.newPage();
      const startupReqs = [];
      page.on('request', (req) => {
        if (req.url().includes('/ios-startup/')) startupReqs.push(req.url());
      });
      try {
        await page.goto(base + '/', { waitUntil: 'networkidle' });
        await page.waitForFunction(() => !document.getElementById('launchSplash'), null, { timeout: 5000 });
        const info = await page.evaluate(() => {
          const links = Array.from(document.querySelectorAll('link[rel="apple-touch-startup-image"]')).map((l) => ({
            href: l.getAttribute('href') || '',
            media: l.getAttribute('media') || '',
          }));
          // Replace device-width/height with viewport width/height only for matchMedia check in headless Chromium
          const matching = links.filter((l) =>
            window.matchMedia(l.media.replace(/device-width/g, 'width').replace(/device-height/g, 'height')).matches
          );
          return { total: links.length, matching: matching.map((m) => m.href) };
        });
        check('ios-startup: iPhone pug system injects 24 links', info.total === 24, JSON.stringify(info));
        check('ios-startup: iPhone 430x932@3 light matches pug-light-1290x2796.png',
          info.matching.length === 1 && info.matching[0] === '/ios-startup/pug-light-1290x2796.png', JSON.stringify(info));
        check('ios-startup: page does not eagerly download startup images', startupReqs.length === 0, startupReqs.join(','));

        const fetchRes = await page.evaluate(async () => {
          const res = await fetch('/ios-startup/pug-light-1290x2796.png');
          return { status: res.status, type: res.headers.get('content-type') || '' };
        });
        check('ios-startup: matched PNG returns 200 image/png', fetchRes.status === 200 && fetchRes.type.includes('image/png'), JSON.stringify(fetchRes));

        // 3 & 4. Toggle visible on iOS, turning it off removes startup links while keeping #launchSplash active
        await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
        await page.click('#securityBtn');
        await page.locator('#launchSplashToggle').waitFor({ state: 'visible', timeout: 5000 });
        const toggleVisible = await page.locator('#iosStartupImageToggle').isVisible();
        check('ios-startup: simulated iPhone shows toggle in Theme Studio', toggleVisible);
        await page.click('#iosStartupImageToggle');
        await page.reload({ waitUntil: 'domcontentloaded' });
        const afterOff = await page.evaluate(() => ({
          links: document.querySelectorAll('link[rel="apple-touch-startup-image"]').length,
          splashExists: Boolean(document.getElementById('launchSplash')),
        }));
        check('ios-startup: toggle off removes links without affecting #launchSplash', afterOff.links === 0 && afterOff.splashExists, JSON.stringify(afterOff));
      } finally {
        await context.close();
      }
    }
  }
  await checkIosStartup();

  // Pkg NS1 (SDD_networth_snapshot_items.md §6): snapshot items modal in both UI variants at 360px
  async function checkNetWorthSnapshotItems() {
    for (const variant of ['classic', 'simple']) {
      const context = await browser.newContext({ viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
      await context.addInitScript((v) => {
        localStorage.setItem('finance_ui_variant', v);
        localStorage.setItem('finance_masked', '0');
        localStorage.setItem('finance_assets_collapsed_v1', JSON.stringify({ assetHistorySection: false }));
      }, variant);
      const page = await context.newPage();
      try {
        await page.goto(base + '/', { waitUntil: 'networkidle' });
        await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
        // Seed IndexedDB snapshot with 4 months: complete items, mismatch, breakdown-only, totals-only
        await page.evaluate(async () => {
          const stamp = new Date().toISOString();
          const history = [
            {
              yearMonth: '2026-12',
              snapshotDate: '2026-12-31',
              totalAssets: 1200000,
              totalLiabilities: 250000,
              netWorth: 950000,
              highLiquidityAssets: 200000,
              investmentAssets: 1000000,
              insuranceAssets: 0,
              monthlyIncome: 100000,
              monthlyConsumption: 60000,
              savingsRate: 0.4,
              note: '測試備註內容',
              updatedAt: stamp,
              breakdown: { assets: { 活存: 200000, 台股: 1000000 }, liabilities: { 房貸餘額: 250000 } },
              items: [
                {
                  assetId: 'sav-1',
                  name: '超長名稱台幣薪轉銀行活存帳戶用來確認窄螢幕會自動換行不會造成橫向捲動',
                  side: 'asset',
                  subCategory: '活存',
                  ledgerId: 'default',
                  ledgerName: '個人主帳本',
                  included: true,
                  currency: 'TWD',
                  fxRate: 1,
                  amount: 200000,
                  twdValue: 200000,
                },
                {
                  assetId: 'stk-1',
                  name: '元大台灣50',
                  side: 'asset',
                  subCategory: '台股',
                  ledgerId: 'default',
                  ledgerName: '個人主帳本',
                  included: true,
                  currency: 'TWD',
                  fxRate: 1,
                  amount: 1000000,
                  twdValue: 1000000,
                  ticker: 'TPE:0050',
                  shares: 5000,
                  price: 200,
                  costBasis: 800000,
                },
                {
                  assetId: 'loan-1',
                  name: '房屋貸款',
                  side: 'liability',
                  subCategory: '房貸餘額',
                  ledgerId: 'default',
                  ledgerName: '個人主帳本',
                  included: true,
                  currency: 'TWD',
                  fxRate: 1,
                  amount: 250000,
                  twdValue: 250000,
                },
                {
                  assetId: 'ex-1',
                  name: '公司代管帳戶',
                  side: 'asset',
                  subCategory: '活存',
                  ledgerId: 'biz',
                  ledgerName: '公司帳本',
                  included: false,
                  currency: 'USD',
                  fxRate: 32,
                  amount: 1000,
                  twdValue: 32000,
                },
              ],
            },
            {
              yearMonth: '2026-11',
              snapshotDate: '2026-11-30',
              totalAssets: 500000,
              totalLiabilities: 0,
              netWorth: 500000,
              highLiquidityAssets: 500000,
              investmentAssets: 0,
              insuranceAssets: 0,
              monthlyIncome: 80000,
              monthlyConsumption: 50000,
              savingsRate: 0.375,
              note: '',
              updatedAt: stamp,
              breakdown: { assets: { 活存: 500000 }, liabilities: {} },
              items: [
                {
                  assetId: 'sav-partial',
                  name: '剩餘項目',
                  side: 'asset',
                  subCategory: '活存',
                  ledgerId: 'default',
                  ledgerName: '個人主帳本',
                  included: true,
                  currency: 'TWD',
                  fxRate: 1,
                  amount: 300000,
                  twdValue: 300000,
                },
              ],
            },
            {
              yearMonth: '2026-10',
              snapshotDate: '2026-10-31',
              totalAssets: 400000,
              totalLiabilities: 0,
              netWorth: 400000,
              highLiquidityAssets: 400000,
              investmentAssets: 0,
              insuranceAssets: 0,
              monthlyIncome: 0,
              monthlyConsumption: 0,
              savingsRate: 0,
              note: '',
              updatedAt: stamp,
              breakdown: { assets: { 活存: 400000 }, liabilities: {} },
              items: null,
            },
            {
              yearMonth: '2026-09',
              snapshotDate: '2026-09-30',
              totalAssets: 300000,
              totalLiabilities: 0,
              netWorth: 300000,
              highLiquidityAssets: 300000,
              investmentAssets: 0,
              insuranceAssets: 0,
              monthlyIncome: 0,
              monthlyConsumption: 0,
              savingsRate: 0,
              note: '',
              updatedAt: stamp,
              breakdown: null,
              items: null,
            },
          ];
          const req = indexedDB.open('personal-finance-pwa-db');
          await new Promise((resolve, reject) => {
            req.onerror = () => reject(req.error);
            req.onsuccess = () => {
              const db = req.result;
              const tx = db.transaction('kv', 'readwrite');
              const store = tx.objectStore('kv');
              const g = store.get('snapshot');
              g.onsuccess = () => {
                store.put({ ...(g.result || {}), netWorthHistory: history }, 'snapshot');
              };
              tx.oncomplete = () => { db.close(); resolve(); };
              tx.onabort = () => { db.close(); reject(tx.error); };
            };
          });
        });
        await page.reload({ waitUntil: 'networkidle' });
        await page.addStyleTag({ content: '#authScreen,#lockScreen,.loading-bar{display:none!important}' });
        await page.click(variant === 'classic' ? '#bottomNav [data-tab="assets"]' : '#simpleNav [data-simple-tab="assets"]');
        await page.locator('#historyList .nw-history-row').first().waitFor({ state: 'visible', timeout: 5000 });

        // 2. 360px list shows total liabilities & savings rate without ellipsis clipping
        const firstSubInfo = await page.evaluate(() => {
          const sub = document.querySelector('#historyList .nw-history-row .nw-history-sub');
          if (!sub) return null;
          const cs = getComputedStyle(sub);
          return { text: sub.textContent || '', whiteSpace: cs.whiteSpace, overflow: cs.overflow };
        });
        check(`${variant} nws: 360px list subtitle wraps and shows liabilities & savings rate`,
          firstSubInfo && firstSubInfo.text.includes('總負債') && firstSubInfo.text.includes('儲蓄率') && firstSubInfo.whiteSpace !== 'nowrap',
          JSON.stringify(firstSubInfo));

        // 1. Open from list, navigate months
        await page.locator('#historyList .nw-history-row').first().click();
        await page.locator('#modalBackdrop.open .nws-modal').waitFor({ state: 'visible', timeout: 5000 });
        check(`${variant} nws: list opens 2026-12 detail modal`, (await page.textContent('#modalTitle')).includes('2026-12'));
        const noHScroll = await page.evaluate(() => {
          const body = document.getElementById('modalBody');
          const sheet = document.getElementById('modalSheet');
          return body.scrollWidth <= body.clientWidth + 1 && sheet.scrollWidth <= sheet.clientWidth + 1;
        });
        check(`${variant} nws: 360px detail modal has no horizontal scroll`, noHScroll);

        // Next month button disabled on latest, prev goes to 2026-11 (mismatch)
        check(`${variant} nws: newer button disabled on latest month`,
          await page.locator('.nws-nav button', { hasText: '下個月' }).isDisabled());
        await page.locator('.nws-nav button', { hasText: '上個月' }).click();
        const mismatchText = await page.textContent('#modalBody');
        check(`${variant} nws: mismatch snapshot shows warning and keeps original total`,
          mismatchText.includes('這個月的明細不完整') && mismatchText.includes('500,000'), mismatchText.slice(0, 200));

        // 2026-10: breakdown only
        await page.locator('.nws-nav button', { hasText: '上個月' }).click();
        const breakdownText = await page.textContent('#modalBody');
        check(`${variant} nws: breakdown-only snapshot shows explanation`,
          breakdownText.includes('只記錄到分類'));

        // 2026-09: totals only
        await page.locator('.nws-nav button', { hasText: '上個月' }).click();
        const totalsText = await page.textContent('#modalBody');
        check(`${variant} nws: totals-only snapshot shows explanation`,
          totalsText.includes('只記錄合計'));

        await page.click('#closeModalBtn');

        // 1b. Open from chart's 完整明細 button
        await page.locator('#networthChartCard .nw-detail-open-btn').click();
        await page.locator('#modalBackdrop.open .nws-modal').waitFor({ state: 'visible', timeout: 5000 });
        check(`${variant} nws: chart button opens detail modal`, (await page.textContent('#modalTitle')).includes('2026-12'));
        await page.click('#closeModalBtn');

        // 3. Masked mode hides ALL numeric amounts in modal
        await page.evaluate(() => document.getElementById('maskBtn')?.click());
        await page.locator('#historyList .nw-history-row').first().click();
        await page.locator('#modalBackdrop.open .nws-modal').waitFor({ state: 'visible', timeout: 5000 });
        const maskedModalText = await page.textContent('#modalBody');
        const leaksMoney =
          /NT\$\s*\d|USD\s*\d|\d[\d,]*\s*股|\d+(?:\.\d+)?%|950,000|1,200,000|250,000|200,000|5,000|40\.0%/.test(
            maskedModalText || ''
          );
        check(`${variant} nws: masked mode hides all numeric amounts`, !leaksMoney && maskedModalText.includes('•••••'),
          leaksMoney ? maskedModalText.slice(0, 300) : '');
        await page.click('#closeModalBtn');
      } finally {
        await context.close();
      }
    }
  }
  await checkNetWorthSnapshotItems();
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
