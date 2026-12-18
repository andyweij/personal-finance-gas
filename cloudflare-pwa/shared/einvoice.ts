/**
 * v2.51.0: 電子發票載具 CSV 本機解析、記帳草稿轉換與重複比對引擎（100% 離線純函式）。
 *
 * 隱私與安全（SDD QC-7、QC-8）：
 * - 只讀取財政部電子發票整合服務平台下載的 CSV，不上傳原檔。
 * - 絕不保留或寫入載具號碼、載具自訂名稱等個資欄位。
 * - 確定性 id 為 `einv-<ledgerId>-<invoiceNo>`（PR 85 複審定案），換帳本時於新帳本建立新紀錄，
 *   不碰原帳本的 tombstone，不觸發 SL-5 帳本邊界保護；「一張發票只存在一個帳本」由跨帳本確定重複保證。
 */
import type { AiCategorizeItem, AiCategoryCandidate, AiCategoryPick } from './aiCategorize';
import { buildAutocompleteSuggestions } from './autocomplete';
import { getEffectiveLedgerId } from './calculations';
import { matchCategoryRule, normalizeForMatch } from './categoryRules';
import { CASHFLOW_TYPES, DEFAULT_LEDGER_ID } from './constants';
import type { CashFlowLog, CategoryRule } from './types';
import { normalizeLedgerId, parseLocalDate } from './validation';

export const EINVOICE_MAX_BYTES = 2 * 1024 * 1024; // 2 MB
export const EINVOICE_MAX_RECORDS = 2000;
export const EINVOICE_IMPORTED_HISTORY_MAX = 5000;
export const EINVOICE_NOTE_ITEMS_MAX = 60;

export const EINVOICE_NO_RE = /^[A-Z]{2}\d{8}$/;
export const EINVOICE_ID_RE = /^einv-(.+)-([A-Z]{2}\d{8})$/;
export const EINVOICE_TAG_RE = /\[發票\s+([A-Z]{2}\d{8})\]/i;

export interface EInvoiceRecord {
  invoiceNo: string; // 兩碼英文 + 8 碼數字，正規化為大寫
  date: string; // YYYY-MM-DD
  amount: number; // TWD 整數元
  sellerName: string;
  sellerTaxId?: string;
  items: Array<{ name: string; amount: number }>;
  status: 'issued' | 'void' | 'allowance' | 'unknown';
}

export interface EInvoiceSkippedLine {
  line: number;
  reason: string;
  invoiceNo?: string;
}

export interface EInvoiceParseResult {
  records: EInvoiceRecord[];
  skipped: EInvoiceSkippedLine[];
  format: string;
}

export interface DraftContext {
  categoriesByType: Record<string, string[]>;
  historyLogs: readonly CashFlowLog[];
  activeLedgerId: string;
  todayYmd: string;
}

export interface EInvoiceDraft {
  invoiceNo: string;
  date: string;
  type: string;
  category: string;
  itemName: string;
  amount: number;
  currency: 'TWD';
  note: string;
  source: '匯入';
  sellerName: string;
  sellerTaxId?: string;
  /** v2.72.0（Pkg AC2）：'ai' = 由 AI 分類，或使用者點了 AI 的候選 */
  categorySource: 'rule' | 'history' | 'ai' | 'unclassified';
  matchedRuleId?: string;
  /** v2.72.0（Pkg AC2）：AI 的前幾名候選（只在匯入精靈的記憶體中，不寫進資料庫） */
  aiCandidates?: AiCategoryCandidate[];
}

export interface EInvoiceImportedEntry {
  invoiceNo: string;
  ledgerId: string;
  importedAt: string;
}

export interface DuplicateMatch {
  kind: 'exact' | 'deleted_previously' | 'possible';
  existingLog?: CashFlowLog;
  existingLedgerId: string;
  existingLedgerName?: string;
  importedAt?: string;
  reason: string;
}

export interface FindDuplicatesOptions {
  targetLedgerId?: string;
  ledgerNameById?: ReadonlyMap<string, string> | Record<string, string>;
  importedHistory?: Record<string, EInvoiceImportedEntry>;
}

export class EInvoiceFormatError extends Error {
  readonly detectedPreview: string[];

  constructor(message: string, detectedPreview: string[] = []) {
    super(message);
    this.name = 'EInvoiceFormatError';
    this.detectedPreview = detectedPreview;
  }
}

export function normalizeInvoiceNo(raw: string): string {
  return String(raw ?? '')
    .normalize('NFKC')
    .replace(/[\s-]+/g, '')
    .toUpperCase()
    .trim();
}

/** 確定性 ID：納入帳本避免跨帳本換帳本時碰觸原帳本 tombstone 而被 SL-5 拒絕 */
export function einvoiceRecordId(ledgerId: string, invoiceNo: string): string {
  const lid = normalizeLedgerId(ledgerId);
  const no = normalizeInvoiceNo(invoiceNo);
  if (!EINVOICE_NO_RE.test(no)) {
    throw new Error(`無效的發票號碼：${invoiceNo}`);
  }
  return `einv-${lid}-${no}`;
}

export function parseEinvoiceRecordId(id: string): { ledgerId: string; invoiceNo: string } | null {
  const m = EINVOICE_ID_RE.exec(String(id ?? '').trim());
  if (!m) return null;
  return { ledgerId: m[1], invoiceNo: m[2] };
}

/** 從既有流水帳解析發票號碼（id 為主、備註標記為輔） */
export function extractInvoiceNoFromLog(log: Pick<CashFlowLog, 'id' | 'note'>): string | null {
  const fromId = parseEinvoiceRecordId(log.id);
  if (fromId) return fromId.invoiceNo;
  const fromNote = EINVOICE_TAG_RE.exec(String(log.note || ''));
  if (fromNote) return fromNote[1].toUpperCase();
  return null;
}

/** 先嘗試 UTF-8（去 BOM），偵測到替換字元 U+FFFD 時自動改以 Big5 重新解碼 */
export function decodeEInvoiceBytes(bytes: Uint8Array): { text: string; encoding: 'utf-8' | 'big5' } {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (!utf8.includes('\uFFFD')) {
    return { text: utf8.replace(/^\uFEFF/, ''), encoding: 'utf-8' };
  }
  try {
    const big5 = new TextDecoder('big5').decode(bytes);
    return { text: big5.replace(/^\uFEFF/, ''), encoding: 'big5' };
  } catch {
    return { text: utf8.replace(/^\uFEFF/, ''), encoding: 'utf-8' };
  }
}

/** 精簡賣方公司名稱（例如「全聯實業股份有限公司」→「全聯」） */
export function simplifySellerName(name: string): string {
  const orig = String(name ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
  if (!orig) return '';
  let s = orig;
  // 先去掉分公司尾綴（若前面仍有公司主體）
  s = s.replace(/(?:股份)?有限公司.+分公司$/, '有限公司');
  s = s.replace(/第?[一二三四五六七八九十\d]+分公司$/, '');
  // 去除常見公司組織後綴
  const suffixes = [
    '實業股份有限公司',
    '企業股份有限公司',
    '商業股份有限公司',
    '科技股份有限公司',
    '開發股份有限公司',
    '流通股份有限公司',
    '國際股份有限公司',
    '百貨股份有限公司',
    '股份有限公司',
    '實業有限公司',
    '企業有限公司',
    '商業有限公司',
    '有限公司',
    '實業社',
    '企業社',
    '商行',
    '實業',
  ];
  for (const suf of suffixes) {
    if (s.endsWith(suf) && s.length > suf.length) {
      s = s.slice(0, -suf.length).trim();
      break;
    }
  }
  s = s.replace(/[-－—·・、,，\s]+$/, '').trim();
  return s || orig;
}

/** 支援西元 YYYYMMDD / YYYY/MM/DD / YYYY-MM-DD 與民國 YYYMMDD / YYY/MM/DD / YYY-MM-DD */
export function parseEInvoiceDate(raw: string): string | null {
  const s = String(raw ?? '')
    .normalize('NFKC')
    .trim()
    .split(/\s+/)[0] || '';
  if (!s) return null;

  let year: number;
  let month: number;
  let day: number;

  const adCompact = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  const adSep = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  const rocCompact = /^(\d{2,3})(\d{2})(\d{2})$/.exec(s);
  const rocSep = /^(\d{2,3})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);

  if (adCompact) {
    year = Number(adCompact[1]);
    month = Number(adCompact[2]);
    day = Number(adCompact[3]);
  } else if (adSep) {
    year = Number(adSep[1]);
    month = Number(adSep[2]);
    day = Number(adSep[3]);
  } else if (rocCompact) {
    year = Number(rocCompact[1]) + 1911;
    month = Number(rocCompact[2]);
    day = Number(rocCompact[3]);
  } else if (rocSep) {
    year = Number(rocSep[1]) + 1911;
    month = Number(rocSep[2]);
    day = Number(rocSep[3]);
  } else {
    return null;
  }

  if (year < 2000 || year > 2100) return null;
  const ymd = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  try {
    parseLocalDate(ymd);
    return ymd;
  } catch {
    return null;
  }
}

function parseEInvoiceAmount(raw: string): number | null {
  const cleaned = String(raw ?? '')
    .normalize('NFKC')
    .replace(/[,$\s]|NT\$/gi, '')
    .trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  return Math.round(n);
}

function splitDelimitedLine(line: string, delimiter: '|' | ','): string[] {
  if (delimiter === '|') {
    return line.split('|').map((c) => c.trim());
  }
  const cols: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

function detectDelimiter(lines: string[]): '|' | ',' {
  let pipeScore = 0;
  let commaScore = 0;
  for (const line of lines.slice(0, 8)) {
    pipeScore += (line.match(/\|/g) || []).length;
    commaScore += (line.match(/,/g) || []).length;
  }
  return pipeScore >= commaScore && pipeScore > 0 ? '|' : ',';
}

function findHeaderIndex(headers: string[], aliases: string[]): number {
  const normHeaders = headers.map((h) => h.replace(/^表頭=/, '').replace(/\s+/g, '').trim());
  for (const alias of aliases) {
    const exact = normHeaders.indexOf(alias);
    if (exact >= 0) return exact;
  }
  for (const alias of aliases) {
    const partial = normHeaders.findIndex((h) => h.includes(alias));
    if (partial >= 0) return partial;
  }
  return -1;
}

function classifyStatus(statusRaw: string, allowanceRaw: string): EInvoiceRecord['status'] {
  const st = String(statusRaw || '').trim();
  const al = String(allowanceRaw || '').trim().toUpperCase();
  if (st.includes('作廢')) return 'void';
  if (st.includes('折讓') || al === '是' || al === 'Y' || al === 'YES' || al === '1' || al === 'TRUE') {
    return 'allowance';
  }
  if (!st || st.includes('開立') || st.includes('正常')) return 'issued';
  return 'unknown';
}

export function parseEInvoiceCsv(bytes: Uint8Array): EInvoiceParseResult {
  if (bytes.byteLength > EINVOICE_MAX_BYTES) {
    throw new Error('電子發票 CSV 檔案超過 2 MB 上限，請縮短日期區間後重新下載。');
  }
  const { text, encoding } = decodeEInvoiceBytes(bytes);
  const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const nonEmptyEntries = rawLines
    .map((line, i) => ({ line: line.trim(), lineNo: i + 1 }))
    .filter((entry) => entry.line.length > 0);

  if (nonEmptyEntries.length === 0) {
    throw new EInvoiceFormatError('檔案內容是空的，看起來不是電子發票載具明細。', []);
  }

  const delimiter = detectDelimiter(nonEmptyEntries.map((e) => e.line));
  const preview = nonEmptyEntries
    .slice(0, 3)
    .map((e) => splitDelimitedLine(e.line, delimiter).slice(0, 8).join(' / '));

  // 偵測是否為財政部「表頭=M / 表頭=D」或「M|... / D|...」主檔＋明細格式
  const mHeaderEntry = nonEmptyEntries.find((e) => {
    const cols = splitDelimitedLine(e.line, delimiter);
    return cols[0] === '表頭=M' || (cols[0] === 'M' && cols.some((c) => c.includes('發票號碼')));
  });
  const dHeaderEntry = nonEmptyEntries.find((e) => {
    const cols = splitDelimitedLine(e.line, delimiter);
    return cols[0] === '表頭=D' || (cols[0] === 'D' && cols.some((c) => c.includes('品項') || c.includes('品名')));
  });

  const hasMdRows =
    Boolean(mHeaderEntry) ||
    nonEmptyEntries.some((e) => {
      const cols = splitDelimitedLine(e.line, delimiter);
      return cols[0] === 'M' && cols.length >= 5 && EINVOICE_NO_RE.test(normalizeInvoiceNo(cols[3] || ''));
    });

  const skipped: EInvoiceSkippedLine[] = [];
  const records: EInvoiceRecord[] = [];
  const byInvoiceNo = new Map<string, EInvoiceRecord>();

  if (hasMdRows) {
    const mHeaders = mHeaderEntry
      ? splitDelimitedLine(mHeaderEntry.line, delimiter)
      : ['表頭=M', '載具自訂名稱', '發票日期', '發票號碼', '發票金額', '發票狀態', '折讓', '賣方統一編號', '賣方名稱'];
    const dHeaders = dHeaderEntry
      ? splitDelimitedLine(dHeaderEntry.line, delimiter)
      : ['表頭=D', '發票號碼', '小計', '品項名稱'];

    const idxDate = findHeaderIndex(mHeaders, ['發票日期', '消費日期', '日期']);
    const idxNo = findHeaderIndex(mHeaders, ['發票號碼', '發票字軌號碼']);
    const idxAmt = findHeaderIndex(mHeaders, ['發票金額', '消費金額', '總金額', '金額']);
    const idxStatus = findHeaderIndex(mHeaders, ['發票狀態', '狀態']);
    const idxAllow = findHeaderIndex(mHeaders, ['折讓', '是否折讓']);
    const idxTaxId = findHeaderIndex(mHeaders, ['賣方統一編號', '賣方統編', '統一編號']);
    const idxSeller = findHeaderIndex(mHeaders, ['賣方名稱', '商店名稱', '商家名稱', '賣方']);

    if (idxDate < 0 || idxNo < 0 || idxAmt < 0) {
      throw new EInvoiceFormatError('看起來不是電子發票載具明細（找不到發票日期、發票號碼或金額欄位）。', preview);
    }

    const dIdxNo = findHeaderIndex(dHeaders, ['發票號碼']);
    const dIdxAmt = findHeaderIndex(dHeaders, ['小計', '品項金額', '金額']);
    const dIdxName = findHeaderIndex(dHeaders, ['品項名稱', '品名', '商品名稱']);

    const itemsByNo = new Map<string, Array<{ name: string; amount: number }>>();
    let totalMasters = 0;

    for (const { line, lineNo } of nonEmptyEntries) {
      const cols = splitDelimitedLine(line, delimiter);
      const tag = cols[0];
      if (tag === '表頭=M' || tag === '表頭=D' || tag.startsWith('表頭=')) continue;
      if (tag === 'M' && cols.some((c) => c.includes('發票號碼'))) continue;
      if (tag === 'D' && cols.some((c) => c.includes('發票號碼'))) continue;

      if (tag === 'M') {
        totalMasters += 1;
        if (totalMasters > EINVOICE_MAX_RECORDS) {
          throw new Error(`檔案包含超過 ${EINVOICE_MAX_RECORDS} 張發票，請縮短查詢日期區間後重新匯入。`);
        }
        const invoiceNo = normalizeInvoiceNo(cols[idxNo] || '');
        if (!EINVOICE_NO_RE.test(invoiceNo)) {
          skipped.push({ line: lineNo, reason: '發票號碼格式無效' });
          continue;
        }
        const status = classifyStatus(idxStatus >= 0 ? cols[idxStatus] || '' : '', idxAllow >= 0 ? cols[idxAllow] || '' : '');
        if (status !== 'issued') {
          skipped.push({
            line: lineNo,
            invoiceNo,
            reason: status === 'void' ? '發票已作廢' : status === 'allowance' ? '發票含折讓' : '發票狀態非開立',
          });
          continue;
        }
        const date = parseEInvoiceDate(cols[idxDate] || '');
        if (!date) {
          skipped.push({ line: lineNo, invoiceNo, reason: '發票日期格式無法辨識' });
          continue;
        }
        const amount = parseEInvoiceAmount(cols[idxAmt] || '');
        if (amount === null || amount <= 0) {
          skipped.push({ line: lineNo, invoiceNo, reason: '發票金額須為正數' });
          continue;
        }
        const sellerName = (idxSeller >= 0 ? cols[idxSeller] || '' : '').trim();
        const sellerTaxId = (idxTaxId >= 0 ? cols[idxTaxId] || '' : '').trim() || undefined;
        if (byInvoiceNo.has(invoiceNo)) {
          skipped.push({ line: lineNo, invoiceNo, reason: '檔案內發票號碼重複' });
          continue;
        }
        const rec: EInvoiceRecord = {
          invoiceNo,
          date,
          amount,
          sellerName,
          ...(sellerTaxId ? { sellerTaxId } : {}),
          items: [],
          status: 'issued',
        };
        byInvoiceNo.set(invoiceNo, rec);
        records.push(rec);
      } else if (tag === 'D') {
        const invoiceNo = normalizeInvoiceNo(dIdxNo >= 0 ? cols[dIdxNo] || '' : cols[1] || '');
        const itemName = (dIdxName >= 0 ? cols[dIdxName] || '' : cols[3] || '').trim();
        const itemAmt = parseEInvoiceAmount(dIdxAmt >= 0 ? cols[dIdxAmt] || '' : cols[2] || '') ?? 0;
        if (EINVOICE_NO_RE.test(invoiceNo) && itemName) {
          const list = itemsByNo.get(invoiceNo) || [];
          list.push({ name: itemName, amount: itemAmt });
          itemsByNo.set(invoiceNo, list);
        }
      } else {
        skipped.push({ line: lineNo, reason: '無法辨識的資料列' });
      }
    }

    for (const rec of records) {
      const list = itemsByNo.get(rec.invoiceNo);
      if (list) rec.items = list;
    }

    return {
      records,
      skipped,
      format: `mof-md-${delimiter === '|' ? 'pipe' : 'csv'}-${encoding}`,
    };
  }

  // 格式 B：一般平面表頭 CSV（例如逗號或直線分隔，第一列為欄位名稱）
  const headerEntry = nonEmptyEntries[0];
  const headers = splitDelimitedLine(headerEntry.line, delimiter);
  const idxDate = findHeaderIndex(headers, ['發票日期', '消費日期', '日期']);
  const idxNo = findHeaderIndex(headers, ['發票號碼', '發票字軌號碼']);
  const idxAmt = findHeaderIndex(headers, ['發票金額', '消費金額', '總金額', '金額']);
  const idxStatus = findHeaderIndex(headers, ['發票狀態', '狀態']);
  const idxAllow = findHeaderIndex(headers, ['折讓', '是否折讓']);
  const idxTaxId = findHeaderIndex(headers, ['賣方統一編號', '賣方統編', '統一編號']);
  const idxSeller = findHeaderIndex(headers, ['賣方名稱', '商店名稱', '商家名稱', '賣方']);
  const idxItem = findHeaderIndex(headers, ['品項名稱', '品名', '商品名稱']);

  if (idxDate < 0 || idxNo < 0 || idxAmt < 0) {
    throw new EInvoiceFormatError('看起來不是電子發票載具明細（找不到發票日期、發票號碼或金額欄位）。', preview);
  }

  for (let i = 1; i < nonEmptyEntries.length; i++) {
    const { line, lineNo } = nonEmptyEntries[i];
    if (records.length >= EINVOICE_MAX_RECORDS) {
      throw new Error(`檔案包含超過 ${EINVOICE_MAX_RECORDS} 張發票，請縮短查詢日期區間後重新匯入。`);
    }
    const cols = splitDelimitedLine(line, delimiter);
    const invoiceNo = normalizeInvoiceNo(cols[idxNo] || '');
    if (!EINVOICE_NO_RE.test(invoiceNo)) {
      skipped.push({ line: lineNo, reason: '發票號碼格式無效' });
      continue;
    }
    const status = classifyStatus(idxStatus >= 0 ? cols[idxStatus] || '' : '', idxAllow >= 0 ? cols[idxAllow] || '' : '');
    if (status !== 'issued') {
      skipped.push({
        line: lineNo,
        invoiceNo,
        reason: status === 'void' ? '發票已作廢' : status === 'allowance' ? '發票含折讓' : '發票狀態非開立',
      });
      continue;
    }
    const date = parseEInvoiceDate(cols[idxDate] || '');
    if (!date) {
      skipped.push({ line: lineNo, invoiceNo, reason: '發票日期格式無法辨識' });
      continue;
    }
    const amount = parseEInvoiceAmount(cols[idxAmt] || '');
    if (amount === null || amount <= 0) {
      skipped.push({ line: lineNo, invoiceNo, reason: '發票金額須為正數' });
      continue;
    }
    const sellerName = (idxSeller >= 0 ? cols[idxSeller] || '' : '').trim();
    const sellerTaxId = (idxTaxId >= 0 ? cols[idxTaxId] || '' : '').trim() || undefined;
    const itemName = (idxItem >= 0 ? cols[idxItem] || '' : '').trim();
    const existing = byInvoiceNo.get(invoiceNo);
    if (existing) {
      if (itemName) existing.items.push({ name: itemName, amount: 0 });
      continue;
    }
    const rec: EInvoiceRecord = {
      invoiceNo,
      date,
      amount,
      sellerName,
      ...(sellerTaxId ? { sellerTaxId } : {}),
      items: itemName ? [{ name: itemName, amount }] : [],
      status: 'issued',
    };
    byInvoiceNo.set(invoiceNo, rec);
    records.push(rec);
  }

  return {
    records,
    skipped,
    format: `flat-${delimiter === '|' ? 'pipe' : 'csv'}-${encoding}`,
  };
}

function buildInvoiceNote(r: EInvoiceRecord): string {
  const tag = `[發票 ${r.invoiceNo}]`;
  const names = r.items.map((it) => it.name.trim()).filter(Boolean);
  if (names.length === 0) return tag;
  const full = `品項：${names.join('、')}`;
  const trimmed =
    full.length > EINVOICE_NOTE_ITEMS_MAX
      ? `${full.slice(0, EINVOICE_NOTE_ITEMS_MAX - 1)}…`
      : full;
  return `${trimmed}\n${tag}`;
}

export function toCashFlowDraft(
  r: EInvoiceRecord,
  rules: readonly CategoryRule[],
  ctx: DraftContext
): EInvoiceDraft {
  const simplified = simplifySellerName(r.sellerName);
  const firstItem = r.items[0]?.name?.trim() || '';
  const itemsText = r.items.map((it) => it.name).join('、');
  const defaultItemName = simplified || r.sellerName || firstItem || r.invoiceNo;

  // 1. 優先套用 Pkg B 自動分類規則（itemName 與寫入流水帳的預設品名一致，原始店名放 storeName、品項明細放 note）
  const ruleHit = matchCategoryRule(
    rules,
    {
      itemName: defaultItemName,
      storeName: r.sellerName,
      note: itemsText,
    },
    ctx.categoriesByType
  );

  let type: string = CASHFLOW_TYPES.DAILY_EXPENSE;
  let category: string =
    ctx.categoriesByType[CASHFLOW_TYPES.DAILY_EXPENSE]?.includes('其他')
      ? '其他'
      : ctx.categoriesByType[CASHFLOW_TYPES.DAILY_EXPENSE]?.[0] || '其他';
  let itemName = defaultItemName;
  let categorySource: EInvoiceDraft['categorySource'] = 'unclassified';
  let matchedRuleId: string | undefined;

  if (ruleHit) {
    type = ruleHit.type;
    category = ruleHit.category;
    if (ruleHit.rule.renameTo?.trim()) {
      itemName = ruleHit.rule.renameTo.trim();
    }
    categorySource = 'rule';
    matchedRuleId = ruleHit.rule.id;
  } else if (simplified || r.sellerName) {
    // 2. 歷史推測：重用 buildAutocompleteSuggestions 查詢同店名在過去最常用的分類
    const query = simplified || r.sellerName;
    const suggestions = buildAutocompleteSuggestions([...ctx.historyLogs], {
      query,
      type: CASHFLOW_TYPES.DAILY_EXPENSE,
      activeLedgerId: ctx.activeLedgerId,
      todayYmd: ctx.todayYmd,
      limit: 5,
    });
    const normQuery = normalizeForMatch(query);
    const matchedHistory = suggestions.find((s) => {
      const n = normalizeForMatch(s.itemName);
      return (
        (n === normQuery || n.includes(normQuery) || normQuery.includes(n)) &&
        ctx.categoriesByType[s.type]?.includes(s.category)
      );
    });
    if (matchedHistory) {
      type = matchedHistory.type;
      category = matchedHistory.category;
      categorySource = 'history';
    }
  }

  return {
    invoiceNo: r.invoiceNo,
    date: r.date,
    type,
    category,
    itemName: itemName.slice(0, 80),
    amount: r.amount,
    currency: 'TWD',
    note: buildInvoiceNote(r),
    source: '匯入',
    sellerName: r.sellerName,
    ...(r.sellerTaxId ? { sellerTaxId: r.sellerTaxId } : {}),
    categorySource,
    ...(matchedRuleId ? { matchedRuleId } : {}),
  };
}

function dayDiffAbs(aYmd: string, bYmd: string): number {
  const pa = Date.parse(`${aYmd}T00:00:00Z`);
  const pb = Date.parse(`${bYmd}T00:00:00Z`);
  if (!Number.isFinite(pa) || !Number.isFinite(pb)) return 9999;
  return Math.abs(Math.round((pa - pb) / 86_400_000));
}

function resolveLedgerName(
  ledgerId: string,
  map?: ReadonlyMap<string, string> | Record<string, string>
): string {
  if (!map) return ledgerId === DEFAULT_LEDGER_ID ? '個人主帳本' : ledgerId;
  if (map instanceof Map) return map.get(ledgerId) || (ledgerId === DEFAULT_LEDGER_ID ? '個人主帳本' : ledgerId);
  const rec = map as Record<string, string>;
  return rec[ledgerId] || (ledgerId === DEFAULT_LEDGER_ID ? '個人主帳本' : ledgerId);
}

/**
 * 兩層重複比對（SDD §5.5）：
 * 1. 確定重複（跨所有帳本）：依發票 id (`einv-<任何帳本>-<invoiceNo>`) 或 note `[發票 <invoiceNo>]` 比對，O(N)。
 * 1b. 之前匯入後已刪除：不在現行流水帳，但命中本機 `importedHistory[invoiceNo]`。
 * 2. 可能重複（僅目標帳本、日期 ±1 天、同 TWD 金額）：店名與既有品名互相包含，或同日同金額僅一筆「手機記帳」。
 */
export function findDuplicates(
  drafts: readonly EInvoiceDraft[],
  logs: readonly CashFlowLog[],
  opts?: FindDuplicatesOptions
): Map<string, DuplicateMatch> {
  const result = new Map<string, DuplicateMatch>();
  const targetLedgerId = normalizeLedgerId(opts?.targetLedgerId || DEFAULT_LEDGER_ID);
  const importedHistory = opts?.importedHistory || {};

  // 1. 跨所有帳本建立發票號碼索引（僅非刪除紀錄）
  const activeLogs = logs.filter((l) => l && !l.deletedAt);
  const byInvoiceNo = new Map<string, CashFlowLog>();
  for (const log of activeLogs) {
    const no = extractInvoiceNoFromLog(log);
    if (no && !byInvoiceNo.has(no)) {
      byInvoiceNo.set(no, log);
    }
  }

  // 2. 目標帳本的流水帳依金額建索引（加速可能重複檢查）
  const targetLogsByAmt = new Map<number, CashFlowLog[]>();
  const targetSameDayAmtCount = new Map<string, number>();
  for (const log of activeLogs) {
    if (getEffectiveLedgerId(log) !== targetLedgerId) continue;
    const amt = Math.round(Number(log.twdAmount || 0));
    if (amt <= 0) continue;
    const bucket = targetLogsByAmt.get(amt);
    if (bucket) bucket.push(log);
    else targetLogsByAmt.set(amt, [log]);
    const dayKey = `${log.date}\0${amt}`;
    targetSameDayAmtCount.set(dayKey, (targetSameDayAmtCount.get(dayKey) || 0) + 1);
  }

  for (const draft of drafts) {
    // 確定重複（跨帳本）
    const exactLog = byInvoiceNo.get(draft.invoiceNo);
    if (exactLog) {
      const existingLedgerId = getEffectiveLedgerId(exactLog);
      const existingLedgerName = resolveLedgerName(existingLedgerId, opts?.ledgerNameById);
      result.set(draft.invoiceNo, {
        kind: 'exact',
        existingLog: exactLog,
        existingLedgerId,
        existingLedgerName,
        reason: `已在「${existingLedgerName}」`,
      });
      continue;
    }

    // 之前匯入後已刪除（本機歷史紀錄）
    const prevImported = importedHistory[draft.invoiceNo];
    if (prevImported) {
      const prevLedgerId = normalizeLedgerId(prevImported.ledgerId);
      const prevLedgerName = resolveLedgerName(prevLedgerId, opts?.ledgerNameById);
      result.set(draft.invoiceNo, {
        kind: 'deleted_previously',
        existingLedgerId: prevLedgerId,
        existingLedgerName: prevLedgerName,
        importedAt: prevImported.importedAt,
        reason: `之前曾匯入「${prevLedgerName}」後已刪除`,
      });
      continue;
    }

    // 可能重複（僅目標帳本 ±1 天、同 TWD 金額）
    const amt = Math.round(draft.amount);
    const candidates = targetLogsByAmt.get(amt);
    if (!candidates || candidates.length === 0) continue;

    const normDraftName = normalizeForMatch(draft.itemName);
    const normSeller = normalizeForMatch(simplifySellerName(draft.sellerName));
    let possibleHit: CashFlowLog | undefined;

    for (const log of candidates) {
      if (dayDiffAbs(draft.date, log.date) > 1) continue;
      const normLogName = normalizeForMatch(log.itemName);
      const nameOverlap =
        (Boolean(normDraftName) &&
          Boolean(normLogName) &&
          (normLogName.includes(normDraftName) || normDraftName.includes(normLogName))) ||
        (Boolean(normSeller) &&
          Boolean(normLogName) &&
          (normLogName.includes(normSeller) || normSeller.includes(normLogName)));
      const uniquePhoneEntrySameDay =
        log.source === '手機記帳' &&
        log.date === draft.date &&
        (targetSameDayAmtCount.get(`${log.date}\0${amt}`) || 0) === 1;
      if (nameOverlap || uniquePhoneEntrySameDay) {
        possibleHit = log;
        break;
      }
    }

    if (possibleHit) {
      const existingLedgerName = resolveLedgerName(targetLedgerId, opts?.ledgerNameById);
      result.set(draft.invoiceNo, {
        kind: 'possible',
        existingLog: possibleHit,
        existingLedgerId: targetLedgerId,
        existingLedgerName,
        reason: `可能重複：${possibleHit.date} ${possibleHit.itemName}（${possibleHit.category}）`,
      });
    }
  }

  return result;
}

/** 維護最多 5,000 筆的本機已匯入清單（依 importedAt FIFO 淘汰最舊項目） */
export function pruneEinvoiceImportedHistory(
  history: Record<string, EInvoiceImportedEntry>,
  maxEntries = EINVOICE_IMPORTED_HISTORY_MAX
): Record<string, EInvoiceImportedEntry> {
  const entries = Object.values(history);
  if (entries.length <= maxEntries) return { ...history };
  entries.sort((a, b) => String(a.importedAt || '').localeCompare(String(b.importedAt || '')));
  const kept = entries.slice(entries.length - maxEntries);
  const out: Record<string, EInvoiceImportedEntry> = {};
  for (const e of kept) out[e.invoiceNo] = e;
  return out;
}

// ─── v2.72.0（Pkg AC2）：發票匯入的批次 AI 分類（docs/SDD_ai_category_fallback.md §4） ───

/** 發票匯入讓 AI 一併判斷的類型（依優先順序；選項超過上限時從後面截掉） */
export const EINVOICE_AI_TYPES: readonly string[] = [
  CASHFLOW_TYPES.DAILY_EXPENSE,
  CASHFLOW_TYPES.FIXED_EXPENSE,
  CASHFLOW_TYPES.SUBSCRIPTION,
  CASHFLOW_TYPES.TAX_LARGE,
];

/** 精靈中的一列（只用到這幾個欄位） */
export interface EInvoiceAiRow {
  draft: EInvoiceDraft;
  userEditedCategory?: boolean;
  dup?: { kind: DuplicateMatch['kind'] };
}

/** 送給 AI 的代號：列的索引 */
export function einvoiceAiKey(index: number): string {
  return `r${index}`;
}

/** 可以交給 AI 的列：沒有規則或歷史命中、使用者沒改過分類、也不是重複發票 */
export function isEinvoiceAiEligible(row: EInvoiceAiRow): boolean {
  return row.draft.categorySource === 'unclassified' && !row.userEditedCategory && !row.dup;
}

/**
 * 要送出的項目：只有店名（簡化後當品名、原始店名另外附上），不含金額、品項明細與發票號碼。
 * `rows` 的順序必須和之後 applyAiPicksToDrafts 的一致（代號是索引）。
 */
export function buildEinvoiceAiItems(rows: readonly EInvoiceAiRow[]): AiCategorizeItem[] {
  const items: AiCategorizeItem[] = [];
  rows.forEach((row, idx) => {
    if (!isEinvoiceAiEligible(row)) return;
    const itemName = simplifySellerName(row.draft.sellerName) || row.draft.itemName;
    if (!itemName.trim()) return;
    items.push({ key: einvoiceAiKey(idx), itemName, ...(row.draft.sellerName ? { storeName: row.draft.sellerName } : {}) });
  });
  return items;
}

/**
 * 把 AI 結果套回各列（picks 的 key 是 einvoiceAiKey(索引)，且已經過 normalizeAiCategoryPicks 驗證）。
 * - 只改仍然可以交給 AI 的列：請求期間使用者改過、或後來命中規則的列不覆蓋
 * - auto：改成第一名的類型與分類，來源標成 'ai'
 * - suggest：分類不變，只記下候選讓使用者點
 * - none 與未知的 key：不變
 * 回傳新的陣列；沒變的列原樣回傳。
 */
export function applyAiPicksToDrafts<R extends EInvoiceAiRow>(rows: readonly R[], picks: readonly AiCategoryPick[]): R[] {
  const byKey = new Map(picks.map((p) => [p.key, p]));
  return rows.map((row, idx) => {
    const pick = byKey.get(einvoiceAiKey(idx));
    if (!pick || pick.level === 'none' || pick.candidates.length === 0 || !isEinvoiceAiEligible(row)) return row;
    const aiCandidates = pick.candidates.map((c) => ({ ...c }));
    if (pick.level === 'auto') {
      const top = pick.candidates[0];
      return { ...row, draft: { ...row.draft, type: top.type, category: top.category, categorySource: 'ai', aiCandidates } };
    }
    return { ...row, draft: { ...row.draft, aiCandidates } };
  });
}
