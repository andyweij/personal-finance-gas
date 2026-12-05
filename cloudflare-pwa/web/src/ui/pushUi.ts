/**
 * v2.13.0: 設定裡的「通知（這台裝置）」卡片：開啟／關閉推播、每日記帳提醒時間、預算提醒、測試通知。
 */
import { DEFAULT_PUSH_PREFS, type PushPrefs } from '../../../shared/pushNotifications';
import { showToast } from './helpers';
import {
  detectPushSupport,
  disablePush,
  enablePush,
  fetchPushConfig,
  readPushDeviceState,
  savePushPrefs,
  sendTestPush,
} from './pushClient';

function hourLabel(h: number): string {
  const period = h < 5 ? '凌晨' : h < 12 ? '早上' : h < 13 ? '中午' : h < 18 ? '下午' : '晚上';
  const twelve = h % 12 === 0 ? 12 : h % 12;
  return `${period} ${twelve} 點（${String(h).padStart(2, '0')}:00）`;
}

function segmented(label: string, value: boolean, onChange: (v: boolean) => void, disabled = false): HTMLDivElement {
  const seg = document.createElement('div');
  seg.className = 'mini-seg';
  seg.setAttribute('role', 'radiogroup');
  seg.setAttribute('aria-label', label);
  for (const [v, text] of [[true, '開'], [false, '關']] as const) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mini-seg-btn' + (value === v ? ' active' : '');
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', value === v ? 'true' : 'false');
    b.textContent = text;
    b.disabled = disabled;
    b.addEventListener('click', () => {
      if (value !== v) onChange(v);
    });
    seg.appendChild(b);
  }
  return seg;
}

function row(label: string, control: Node): HTMLDivElement {
  const r = document.createElement('div');
  r.className = 'push-row';
  const l = document.createElement('span');
  l.className = 'push-row-label';
  l.textContent = label;
  r.appendChild(l);
  r.appendChild(control);
  return r;
}

function note(text: string): HTMLDivElement {
  const n = document.createElement('div');
  n.className = 'muted';
  n.style.cssText = 'font-size:12px;line-height:1.5';
  n.textContent = text;
  return n;
}

function button(text: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

/** 在設定視窗裡建立通知卡片（狀態是非同步讀取的，先顯示「讀取中」） */
export function buildPushSettingsCard(): HTMLDivElement {
  const card = document.createElement('div');
  card.className = 'push-card';
  card.style.cssText = 'padding:12px 13px;border-radius:12px;background:var(--surface-alt);margin-bottom:14px';
  const title = document.createElement('div');
  title.style.cssText = 'font-size:13px;font-weight:700;margin-bottom:3px';
  title.textContent = '通知（只套用在這台裝置）';
  const sub = document.createElement('div');
  sub.className = 'muted';
  sub.style.cssText = 'font-size:11px;margin-bottom:10px';
  sub.textContent = '每日記帳提醒：當天還沒記帳時，在你選的時間提醒。預算提醒：本月預算用到八成、超支時各提醒一次。帳單與到期提醒會在台灣時間上午 9 點至中午前送出。';
  const body = document.createElement('div');
  body.className = 'push-body';
  card.appendChild(title);
  card.appendChild(sub);
  card.appendChild(body);

  let publicKey: string | null = null;
  let busy = false;

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    body.querySelectorAll('button, select').forEach((n) => ((n as HTMLButtonElement).disabled = true));
    try {
      await work();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '通知設定失敗', 'error');
    } finally {
      busy = false;
      await render();
    }
  };

  const renderOff = (permission: NotificationPermission) => {
    if (permission === 'denied') {
      body.appendChild(note('通知權限已被封鎖。請到手機的「設定 → 通知」（或瀏覽器的網站設定）允許「金流嶼」的通知，再回來開啟。'));
      return;
    }
    const enable = button('開啟通知', 'btn btn-primary btn-sm', () => {
      if (!publicKey) return;
      const key = publicKey;
      // requestPermission must run in this click (iOS shows no prompt otherwise): no await before enablePush
      void run(async () => {
        await enablePush(key, DEFAULT_PUSH_PREFS);
        showToast('已開啟通知', 'success');
      });
    });
    body.appendChild(enable);
  };

  const renderOn = (prefs: PushPrefs) => {
    const update = (next: PushPrefs) =>
      run(async () => {
        await savePushPrefs(next);
      });

    const hourSelect = document.createElement('select');
    hourSelect.className = 'push-hour';
    hourSelect.setAttribute('aria-label', '提醒時間');
    for (let h = 0; h < 24; h++) {
      const opt = document.createElement('option');
      opt.value = String(h);
      opt.textContent = hourLabel(h);
      opt.selected = h === prefs.reminderHour;
      hourSelect.appendChild(opt);
    }
    hourSelect.disabled = !prefs.dailyReminder;
    hourSelect.addEventListener('change', () => void update({ ...prefs, reminderHour: Number(hourSelect.value) }));

    body.appendChild(row('每日記帳提醒', segmented('每日記帳提醒', prefs.dailyReminder, (v) => void update({ ...prefs, dailyReminder: v }))));
    body.appendChild(row('提醒時間', hourSelect));
    body.appendChild(row('預算提醒', segmented('預算提醒', prefs.budgetAlert, (v) => void update({ ...prefs, budgetAlert: v }))));
    body.appendChild(row('帳單與到期提醒', segmented('帳單與到期提醒', prefs.billAlert, (v) => void update({ ...prefs, billAlert: v }))));

    const actions = document.createElement('div');
    actions.className = 'push-actions';
    actions.appendChild(
      button('傳送測試通知', 'btn btn-tinted btn-sm', () =>
        void run(async () => {
          await sendTestPush();
          showToast('已送出，幾秒內會收到通知', 'success');
        })
      )
    );
    actions.appendChild(
      button('關閉通知', 'btn btn-outline btn-sm', () =>
        void run(async () => {
          await disablePush();
          showToast('已關閉這台裝置的通知');
        })
      )
    );
    body.appendChild(actions);
  };

  const render = async () => {
    body.innerHTML = '';
    const support = detectPushSupport();
    if (!support.ok) {
      body.appendChild(
        note(
          support.reason === 'ios-needs-install'
            ? 'iPhone／iPad 要先在 Safari 點「分享 → 加入主畫面」，再從主畫面的圖示打開金流嶼，才能開啟通知（需要 iOS 16.4 以上）。'
            : '這個瀏覽器不支援推播通知。'
        )
      );
      return;
    }
    body.appendChild(note('讀取中…'));
    try {
      if (publicKey === null) {
        const config = await fetchPushConfig();
        if (!config.available || !config.publicKey) {
          body.innerHTML = '';
          body.appendChild(note('伺服器尚未設定推播金鑰（VAPID），請管理員依部署說明設定後再試。'));
          return;
        }
        publicKey = config.publicKey;
      }
      const state = await readPushDeviceState();
      body.innerHTML = '';
      if (state.subscribed) renderOn(state.prefs);
      else renderOff(state.permission);
    } catch (err) {
      body.innerHTML = '';
      body.appendChild(note(err instanceof Error ? err.message : '讀取通知設定失敗'));
    }
  };

  void render();
  return card;
}
