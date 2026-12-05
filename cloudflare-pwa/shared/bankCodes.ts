/**
 * v2.34.0: 台灣常用金融機構代碼（3 碼總行代碼），供帳戶表單下拉選單與顯示名稱查詢。
 * 依財金資訊公司公告的金融機構代碼整理；清單外的代碼仍可手動輸入（validation 只檢查 3 碼數字）。
 */
export interface BankCodeEntry {
  code: string;
  name: string;
}

export const TW_BANK_CODES: ReadonlyArray<BankCodeEntry> = [
  { code: '004', name: '臺灣銀行' },
  { code: '005', name: '臺灣土地銀行' },
  { code: '006', name: '合作金庫' },
  { code: '007', name: '第一銀行' },
  { code: '008', name: '華南銀行' },
  { code: '009', name: '彰化銀行' },
  { code: '011', name: '上海商銀' },
  { code: '012', name: '台北富邦' },
  { code: '013', name: '國泰世華' },
  { code: '016', name: '高雄銀行' },
  { code: '017', name: '兆豐銀行' },
  { code: '018', name: '全國農業金庫' },
  { code: '021', name: '花旗(台灣)' },
  { code: '048', name: '王道銀行' },
  { code: '050', name: '臺灣企銀' },
  { code: '052', name: '渣打銀行' },
  { code: '053', name: '台中銀行' },
  { code: '054', name: '京城銀行' },
  { code: '081', name: '滙豐(台灣)' },
  { code: '101', name: '瑞興銀行' },
  { code: '102', name: '華泰銀行' },
  { code: '103', name: '新光銀行' },
  { code: '108', name: '陽信銀行' },
  { code: '118', name: '板信銀行' },
  { code: '147', name: '三信銀行' },
  { code: '700', name: '中華郵政' },
  { code: '803', name: '聯邦銀行' },
  { code: '805', name: '遠東銀行' },
  { code: '806', name: '元大銀行' },
  { code: '807', name: '永豐銀行' },
  { code: '808', name: '玉山銀行' },
  { code: '809', name: '凱基銀行' },
  { code: '810', name: '星展(台灣)' },
  { code: '812', name: '台新銀行' },
  { code: '816', name: '安泰銀行' },
  { code: '822', name: '中國信託' },
  { code: '823', name: '將來銀行' },
  { code: '824', name: '連線銀行' },
  { code: '826', name: '樂天銀行' },
];

const BANK_NAME_BY_CODE = new Map(TW_BANK_CODES.map((b) => [b.code, b.name]));

/** 查銀行簡稱；清單外或空值回傳 null。 */
export function bankName(code: string | null | undefined): string | null {
  if (!code) return null;
  return BANK_NAME_BY_CODE.get(String(code).trim()) ?? null;
}

/** 末 4 碼遮罩，例如 `****5678`；空值回傳空字串。 */
export function maskBankAccountNo(no: string | null | undefined): string {
  const s = String(no || '');
  if (!s) return '';
  return `****${s.slice(-4)}`;
}

/** 完整帳號每 4 碼一個空格，例如 `1234 5678 9012`。 */
export function groupBankAccountNo(no: string | null | undefined): string {
  return String(no || '').replace(/(.{4})(?=.)/g, '$1 ');
}

/** 帳戶銀行資訊的顯示標籤，例如 `822 中國信託 · ****5678`；都沒填回傳空字串。 */
export function formatBankLabel(
  item: { bankCode?: string | null; bankAccountNo?: string | null },
  opts: { revealFull?: boolean } = {}
): string {
  const parts: string[] = [];
  if (item.bankCode) {
    const name = bankName(item.bankCode);
    parts.push(name ? `${item.bankCode} ${name}` : item.bankCode);
  }
  if (item.bankAccountNo) {
    parts.push(opts.revealFull ? groupBankAccountNo(item.bankAccountNo) : maskBankAccountNo(item.bankAccountNo));
  }
  return parts.join(' · ');
}

/** 「複製」用的純字串：銀行代碼＋帳號。 */
export function bankCopyText(item: { bankCode?: string | null; bankAccountNo?: string | null }): string {
  return `${item.bankCode || ''}${item.bankAccountNo || ''}`;
}
