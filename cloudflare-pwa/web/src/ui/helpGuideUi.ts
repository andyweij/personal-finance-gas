import { openModal, showToast } from './helpers';
import {
  APP_VERSION,
  BUILD_COMMIT,
  BUILD_TIME,
  DB_SCHEMA_VERSION,
  SW_CACHE_VERSION,
  VERSION_HIGHLIGHTS,
} from '../version';

import type { HelpSectionId } from './helpSections';
export type { HelpSectionId };

interface HelpBullet {
  lead: string;
  text: string;
}

interface HelpSection {
  id: HelpSectionId;
  title: string;
  formula?: string;
  bullets: HelpBullet[];
}

const HELP_SECTIONS: HelpSection[] = [
  {
    id: 'start',
    title: '快速上手',
    bullets: [
      {
        lead: '找不到功能時',
        text: '經典版點頂列右側的 🔍，簡潔版在「更多」頁最上方點「🔍 找功能」，可以依分類瀏覽所有功能，或直接打字搜尋（例如「AA」「訂閱」「匯率」）。點一下就會切到那一頁並標出位置，有使用說明的功能還可以按「說明」。離線也能用。',
      },
      {
        lead: '先設定帳本與帳戶',
        text: '在「資產」新增活存、定存、現金或信用卡。活存可填入銀行實際餘額與基準日，也可設為該帳本的預設連動帳戶。',
      },
      {
        lead: '現金與活存頁',
        text: '資產頁活存區的「查看全部」（簡潔版為「現金與活存」列）會列出所有活存與定存／現金帳戶、各幣別合計與未來 30 天的不足提示。點帳戶可看逐筆往來紀錄與每筆之後的餘額，基準生效日之前的紀錄會標示「不影響餘額」；也能直接記一筆、轉帳、存入／轉出、對帳校準或編輯帳戶；有兩個以上可編輯的活存帳戶時，清單上方的「⇅ 排序」可調整順序（唯讀共同帳本的帳戶不參與排序）。定存／現金帳戶沒有逐筆紀錄，只顯示餘額。',
      },
      {
        lead: '用其他幣別換算金額',
        text: '金額欄位旁的「⇄」可輸入其他幣別的金額，依「多幣別與匯率」的設定匯率換算成欄位的幣別帶入；換錢時可改填實際成交匯率。勾選「把換算資訊加入備註」會在備註最後記下原幣金額與匯率，同一次編輯再換算會取代上一次的紀錄。需先在「多幣別與匯率」啟用其他幣別。',
      },
      {
        lead: '銀行帳號與定存期限',
        text: '活存與定存／現金帳戶可填銀行代碼與帳號，卡片只顯示末 4 碼；點「顯示」看完整帳號，「複製」會複製代碼加帳號方便網銀轉帳。開啟金額遮罩時不顯示帳號。定存可填起存日與期數，到期後可在卡片上續存、轉到其他帳戶或不再追蹤。帳號不會送給 AI，也不會出現在通知裡。',
      },
      {
        lead: '記第一筆流水',
        text: '在「記帳」確認帳本、日期與幣別，再輸入類型、分類、項目和金額。選擇連動帳戶後，同一筆流水也會反映在帳戶餘額。',
      },
      {
        lead: '瀏覽明細與月份',
        text: '明細依日期分組並顯示每日收支小計。切到「月曆」可查看消費強度和無消費日，點日期即可補記。手機左滑可複製或刪除一般流水帳，刪除後可在 5 秒內復原。簡潔版從首頁切月，點分類色條可查看該月的分類明細。',
      },
      {
        lead: '帳單與到期推播',
        text: '「設定 → 通知」可替這台裝置開關帳單與到期提醒。信用卡在繳款日前 3 天和當天提醒，先存後付攤提在到期月提醒一次，年繳項目在扣款前 7 天提醒，定存在到期前 7 天和當天提醒。通知於台灣時間上午 9 點至中午前送出，鎖定畫面會隱藏金額。',
      },
      {
        lead: '查看未來 30 天扣款',
        text: '資產頁活存區上方可展開現金流時間軸。預測把同一天的扣款排在入帳之前，以各帳戶原幣找出最低餘額。卡費、未綁卡分期、貸款和攤提暫以預設活存為扣款帳戶。看到不足警示時，可從「轉帳補款」預填建議差額。',
      },
      {
        lead: '查看資產趨勢',
        text: '淨資產走勢在資產摘要下方。信用卡、拆帳、投資、其他資產與負債、最近快照可各自收合，開合設定會記在這台裝置。',
      },
      {
        lead: '查找舊帳與重複記帳',
        text: '流水帳可依關鍵字、日期、類型、分類、金額、連動帳戶與帳本範圍篩選，並匯出可備份的篩選結果。常用項目可儲存範本，下次套用或一鍵直記。已失效的綁定須先更新範本才能一鍵直記。',
      },
    ],
  },
  {
    id: 'quick_capture',
    title: '快速記帳入口（主畫面捷徑、分享與 iPhone 捷徑）',
    bullets: [
      {
        lead: 'Android 長按 App 圖示',
        text: '將金流嶼加入主畫面後，長按主畫面圖示即可直接點選「記一筆支出」「記一筆收入」或「AI 拍照記帳」。（桌機 Chrome／Edge 在工作列或 Dock 右鍵同樣可用。）',
      },
      {
        lead: '開啟 App 時的開場動畫',
        text: '開啟 App 時會播放開場動畫，點一下可以跳過；可在『外觀與個人主題』關閉。iPhone 從主畫面打開時，會先顯示開場的底色，避免閃白畫面；可在『外觀與個人主題』單獨關閉，切換或換主題後要重新加入主畫面才會更新（先確認帳目已同步；在 Safari 設定好並重新載入後再加入）。Android 開啟時最先出現的底色跟安裝時選的 App 圖示有關，深色模式下會先看到淺色再轉深色。',
      },
      {
        lead: 'Android 從其他 App 分享圖片或扣款通知',
        text: '在付款 App、銀行 App 或相簿按「分享 → 金流嶼」，圖片會直接暫存在本機並送進 AI 拍照記帳，解析完成、取消或超過 10 分鐘即自動刪除；分享文字會帶入 AI 一句話記帳輸入框，讓你確認後再送出。需先設定 AI 記帳金鑰。',
      },
      {
        lead: 'iPhone 使用 Apple「捷徑」App',
        text: 'iOS Safari 不支援 PWA 長按捷徑與系統分享選單，可改在「捷徑」App 建立一個「打開 URL」動作，貼上下方任一個快速連結，再「加入主畫面」，或到 iOS「設定 → 輔助使用 → 觸控 → 背面輕點」及動作按鈕綁定該捷徑。',
      },
      {
        lead: 'iPhone 首次使用提醒',
        text: '「捷徑」的打開 URL 會在 Safari 開啟；iOS 上 Safari 與主畫面 PWA 的儲存空間是分開的，第一次從捷徑開啟時請在 Safari 登入一次帳號，之後就能直接離線秒開。有設 PIN／Face ID 鎖時，會在解鎖後才開啟對應記帳畫面。',
      },
      {
        lead: '記帳自動分類規則（關鍵字 → 分類／改名）',
        text: '在記帳表單點「⚙️ 自動規則」（簡潔版在「更多 → 帳本與系統設定 → 自動分類規則」）可設定最多 100 條規則，支援不分大小寫與全半形的子字串比對、由上往下第一條命中生效，並可從歷史帳本一鍵找建議。套用範圍涵蓋記帳表單、AI 記帳草稿與電子發票匯入；快速記帳範本與固定自動入帳不套用。',
      },
      {
        lead: '錄音記帳（用說的）',
        text: '設定好 AI 記帳後，在「✨ AI 記帳」按 🎤（經典版在記帳頁，簡潔版在「記一筆」面板最上方），說「今天早餐紅茶 30」之類的話，再按「完成」，最長 20 秒。AI 聽完會產生和打字一樣的草稿，上方顯示「AI 聽到」的內容，聽錯了可以按「改這句」改成文字再解析。錄音只送給 Gemini，不會存在伺服器或這台裝置，算 1 次 AI 次數。第一次使用要允許麥克風；也可以點輸入框，用鍵盤上的 🎤 聽寫。',
      },
      {
        lead: 'AI 補分類（規則沒對到時）',
        text: '已在「設定 → AI 記帳」輸入 Gemini 金鑰時，記帳表單的品名沒有對到任何規則，也不是從歷史紀錄帶入的，AI 會從這個類型的分類中挑一個：很有把握時直接選好並顯示「✨ AI：分類（百分比）」，可以按「復原」；不太確定時只列出「✨ 是不是：」幾個候選讓你點，不會自動選。只送出品名與分類名稱，不送金額、日期、帳戶或備註；離線或 AI 出錯時不顯示，照常自己選。接受後可以存成規則，同一個品名下次就直接由規則帶出，不再問 AI。',
      },
      {
        lead: '電子發票載具 CSV 匯入',
        text: '從財政部電子發票平台（einvoice.nat.gov.tw）下載消費明細 CSV 後，在明細頁點「🧾 匯入發票」（簡潔版在「更多 → 常用工具 → 匯入電子發票」）離線解析，不上傳原檔也不留存載具號碼。每張發票僅允許存在於一個帳本（跨所有帳本排除確定重複）；若要換帳本，先刪除原紀錄再重新匯入新帳本即可。若兩台裝置同時離線把同張發票匯入不同帳本，兩邊本機無法互相偵測，下次預覽或對帳時可再清理。匯入後 24 小時內支援一鍵復原。有設定 AI 時，預覽畫面可按「✨ 用 AI 分類」把未分類的發票一次交給 AI：有把握的直接分好並標示「✨ AI」，不確定的列出候選讓你點；只送出店名與分類名稱，整批只算 1 次分類額度。',
      },
    ],
  },
  {
    id: 'ledgers',
    title: '個人帳本與共同帳本',
    bullets: [
      {
        lead: '分開管理並選擇統計範圍',
        text: '從帳本選單開啟「多帳本管理」，可為旅遊、家庭開支或副業建立帳本。個人主帳本固定計入淨值。其他帳本可選擇是否納入個人總資產與淨值統計，也可在資產頁單獨排除指定項目。',
      },
      {
        lead: '分享或加入帳本',
        text: '在「多帳本管理」點自建帳本旁的「共用」，選擇權限與有效天數，產生一次性邀請碼。已註冊的對方可開啟邀請連結，或從「加入帳本」輸入邀請碼。預設個人主帳本無法分享。',
      },
      {
        lead: '權限與淨值偏好',
        text: '擁有者可管理邀請與成員。可編輯成員能協作記帳和管理共同帳本內的紀錄，僅檢視成員可查閱資料。加入的帳本預設不納入個人淨值，可從該帳本的「設定」自行調整。',
      },
      {
        lead: '共同帳本內的連動',
        text: '共同流水、固定收支、拆帳與分期應連動同一共同帳本內的帳戶。舊紀錄若仍連動帳本外的有效帳戶，只有擁有者可編輯或刪除，建議分享前先檢查並調整。退出或遭移除後，下次同步會清除本機上的該帳本資料與未送出的異動。',
      },
    ],
  },
  {
    id: 'savings',
    title: '總覽、儲蓄率與稅金攤提',
    formula: '總儲蓄 ＝ 總收入 − 消費性總支出 ＝ 投資流出 ＋ 自由現金流',
    bullets: [
      {
        lead: '真實儲蓄率',
        text: '總儲蓄除以總收入。投資流出代表現金轉為投資資產，會從自由現金流扣除，仍計入總儲蓄。點總覽有箭頭的大項即可展開明細。',
      },
      {
        lead: '匯出月度回顧卡',
        text: '在總覽的月份列或簡潔版「更多」開啟月度回顧卡。圖片可切換淺色與深色，預設隱藏絕對金額，也可在離線時下載 PNG。',
      },
      {
        lead: '每月預算扣哪些支出',
        text: '預設只扣「日常花費」。在「預算與緊急預備金」的「計入預算的支出」可以把訂閱扣款、固定支出、大額攤提也放進來；大額攤提可選依每月提撥額或依實際支出（二選一，避免重複扣）。投資流出屬於儲蓄，不會扣預算。勾選後預算卡會顯示扣款組成，記得視需要調高每月預算。',
      },
      {
        lead: '當月攤提與年度實支',
        text: '當月視角採用「工具 → 大額攤提」中該月在期間內的每月預留金額，所以月初可能先顯示負數；記「稅金與大額」時可以選它對應哪一筆攤提，已對應的由每月提撥代表，「不屬於任何攤提」的大額支出則在發生的月份直接計入。年度累計採用已記錄的稅金與大額實支。設定開始月份後，攤提只在開始月起算的「月數」內計入，期滿自動結束；選「每年重複」則每年從開始月份再算一輪。沒有開始月份的舊項目維持每月計入，停用前不會結束。',
      },
      {
        lead: '緊急預備金',
        text: '可支撐月數為高流動資產除以當月消費性總支出。信用卡額度不屬於高流動資產。',
      },
      {
        lead: '淨資產歷史',
        text: '在「資產」查看月底淨資產走勢與資產結構，可切換近 12 個月或全部期間，並選取單月查看明細。折線圖的「自訂統計」可以點選要計入的資產與負債分類（例如不含投資、不含股票），多畫一條線看扣掉市場漲跌後的變化。v2.11.0 之前的快照只有合計，只有投資類整組、保單、負債全部扣或不扣的組合畫得出來。',
      },
      {
        lead: '異常與漲價留意',
        text: '簡潔版首頁與經典版總覽頂部會在本機離線檢查最近 35 天的疑似重複記帳（含跨可見帳本的同號發票）、過去 3～4 個月金額穩定但本月突然變動的固定費用、未設子預算的日常花費分類暴增（含月初 10 天內保護），以及大額單筆支出。點一下直接跳到相關流水帳明細；重複項目可點「刪除其中一筆」（唯讀共同帳本無法刪除）。按「忽略」會在該裝置暫時隱藏 90 天；若想停用特定規則，可到「設定 → 異常與漲價留意」個別開關。開啟隱藏金額時，留意卡片只顯示百分比與筆數，不會露出金額。',
      },
    ],
  },
  {
    id: 'recurring',
    title: '固定收支、幣別與工具',
    bullets: [
      {
        lead: '固定收支的入帳日',
        text: '到「工具 → 固定收支」設定週期、連動帳戶與每月入帳日。若當月沒有指定日期，就以月底入帳。記帳時勾選「設為每月固定自動入帳」會同時建立固定收支項目，沿用該筆流水的日期作為入帳日。',
      },
      {
        lead: '手動補入帳',
        text: '連線時可在「固定收支」點「立即入帳本月」，確認畫面所選年月後執行。已入帳的項目會略過。請先確認固定收支設定已同步。',
      },
      {
        lead: '多幣別與匯率',
        text: '點上方匯率膠囊可選擇啟用幣別、調整匯率或切換自動更新。資產與報表會依幣別換算為台幣，跨幣別轉帳可填入實際轉出與到帳金額。',
      },
      {
        lead: '買前問問',
        text: '從簡潔版首頁、經典版記帳表單或小狗快捷選單試算一次付清和分期，查看預算、預備金、預計活存最低餘額與目標進度。試算可離線使用；選用 AI 短評時，只傳消費類別、試算比例和月數。',
      },
      {
        lead: 'AI 記帳的連動帳戶',
        text: '句子裡提到某張卡或某個帳戶時，AI 會選那個帳戶；說「現金」「不連動」「不扣款」就不連動。沒提到付款方式時，沿用記帳表單目前選的連動帳戶（選「不連動」就不連動）。每張預覽卡下方都能直接點選要連動的帳戶或信用卡，再按記帳。',
      },
      {
        lead: '從發票建立保固 Memo',
        text: '用 AI 記帳拍下發票或購買證明，草稿若有保固資料，可勾選同步建立 Memo，再點「編輯保固資料」修正型號、序號、月數或待辦。確認記帳後，Memo 會連結到該筆帳；可從明細的 📝 標記開啟。',
      },
      {
        lead: 'Memo 快速筆記',
        text: '「工具 → Memo」（簡潔版在「更多 → 常用工具」；首頁有置頂 Memo 時，標題旁也有「＋ 新增」）。可用 - 或 * 開頭寫清單、1. 或 1、寫編號、- [ ] 寫待辦；## 或 ### 開頭的標題可以點一下折疊，標題結尾加「 >」代表預設收合。在清單行按 Enter 會自動接續下一項，空的項目再按一次 Enter 結束清單。內容停止輸入後自動儲存並同步。點 📋（Memo 列表每一則的右側、首頁置頂卡片或 Memo 頁頂端）可以一鍵複製整則內容；開啟金額遮罩時列表與首頁卡片上的 📋 會隱藏。按 📌 置頂的 Memo 會顯示在簡潔版首頁，置頂超過 2 則時，在首頁左右滑動可以看到全部，待辦可以直接勾選（可在 Memo 列表關閉首頁顯示）。點開一筆帳，在「相關 Memo」可以新增或連結 Memo，用來記錄規格、保固、分期等詳細內容；連結後明細會出現 📝 標記，點標記直接開啟 Memo。新增 Memo 時可以選放在共同帳本，該帳本的成員都看得到並顯示最後由誰編輯；「僅檢視」的成員不能修改。共同帳本的 Memo 只能連結同帳本的帳；已存檔的 Memo 不能換帳本，可用「⋯ → 複製到其他帳本」。兩台裝置同時改同一則 Memo 時，只勾選待辦的會自動合併，其他情況可以選「保留兩份」。',
      },
      {
        lead: '現金分配',
        text: '「工具 → 現金分配」（簡潔版在「更多」）。上方選單可切換多份分配單，每份有名稱與日期：「＋ 新增」沿用目前的項目與分擔人、金額清空（適合每月重複的分配），「複製」整份照抄，「✕」刪除這份。主金額逐筆記錄收到的現金（例如每位房客交的錢）並自動加總；金額欄位可以按旁邊的計算機，或直接輸入算式（例如 15000+5000）。人員名單所有分配單共用，取消勾選代表這份分配單不參與。新增分擔費用並點選由哪幾個人分擔，該費用只從這些人平均扣除；取消勾選項目代表這次不扣。結算顯示每人實得，金額四捨五入到元，尾差依小數大小分配，合計等於主金額扣掉分擔費用。資料會同步到雲端；頁面底部的「刪除全部資料」會清除所有分配單與人員。',
      },
      {
        lead: '計算機與水電分攤',
        text: '懸浮計算機可把算式結果帶回金額等欄位。有水電分攤權限的帳號可在「工具」輸入本期度數與帳單，查看分攤、租金合計及歷史紀錄。',
      },
    ],
  },
  {
    id: 'savings_link',
    title: '活存、帳戶互轉與對帳',
    formula: '目前活存 ＝ 基準日餘額 ＋ 基準後的存轉調整 ＋ 基準後的連動流水淨額',
    bullets: [
      {
        lead: '存入、轉出與互轉',
        text: '本金移轉可在活存卡片使用「存入／轉出」，或用「帳戶互轉」成對登記活存、定存或現金帳戶的增減。只有另外填寫的轉帳手續費會列入支出。涉及共同帳本的互轉限同一共同帳本。撤銷成對的活存互轉時，畫面會提示一併撤銷對方帳戶的紀錄。',
      },
      {
        lead: '餘額與銀行不符',
        text: '使用「對帳校準」（資產頁活存區；簡潔版在「現金與活存」點帳戶後的詳情頁）輸入銀行實際餘額與日期，讓系統從新基準計算後續變動。已包含在基準餘額中的舊帳不會再加扣。',
      },
    ],
  },
  {
    id: 'credit',
    title: '信用卡帳單與分期付款',
    bullets: [
      {
        lead: '刷卡與繳卡費',
        text: '在「資產 → 信用卡與分期付款」新增卡片並設定結帳日、繳款日與額度。記帳選信用卡時，消費會計入預算並增加卡片未繳金額。繳款時從卡片點「繳卡費」，同時扣減付款帳戶並沖銷卡片餘額，避免再記一次消費。',
      },
      {
        lead: '查看帳單與對帳',
        text: '卡片會區分已出帳未繳與未出帳金額。用「對帳校準」輸入實際未繳餘額後，同日已納入校準的刷卡會略過重算。',
      },
      {
        lead: '建立分期與補入帳',
        text: '用「＋分期」設定信用卡、總額、期數、起始月及入帳日。系統按期入帳，亦可在分期區手動補入到期未入帳的期數。已入帳的計畫無法再改總額或期數，剩餘期數可用「提前清償」一次入帳。',
      },
    ],
  },
  {
    id: 'splits',
    title: '代墊與拆帳應收',
    bullets: [
      {
        lead: '先付款再向他人收回',
        text: '在「記帳」使用「拆帳」，填寫實付金額、付款帳戶及各人的分攤額。付款帳戶扣除全額，流水只計入自己應負擔的支出，其餘列為應收。',
      },
      {
        lead: '收回或免還',
        text: '到「資產 → 代墊款與拆帳應收」選「收回入帳」，可部分或全額收回，並指定入帳帳戶。確定不再收取時，可用「免還轉支出」認列剩餘金額，付款帳戶不會再次扣款。',
      },
    ],
  },
  {
    id: 'stocks',
    title: '持股、觀察清單與再平衡',
    bullets: [
      {
        lead: '用券商截圖入帳',
        text: '設定 Gemini 金鑰後，可在持股頁拍成交或配息截圖，核對每筆的日期、股數、毛額與費稅再確認入帳。草稿會依證券代號比對；也可建立新持股，或選擇是否連動活存。',
      },
      {
        lead: '買入與記帳只做一次',
        text: '定期定額已由「固定收支」記為投資流出時，補登持股只需更新股數與成交價。臨時加碼可在買入時勾選同步寫入流水帳，讓系統一併記錄投資流出及扣減選取的活存。',
      },
      {
        lead: '報價、成本與配息',
        text: '填入支援的股票代碼可更新現價與昨收，畫面會顯示報價更新時間。不含息報酬以買入成本計算，含息口徑也納入已記錄的配息。可在配息月曆查閱年度分布及消費覆蓋率（簡潔版的配置圖、配息月曆與再平衡在持股清單下方的「📊 配息月曆、配置與再平衡」，點開後會記住展開狀態）。',
      },
      {
        lead: '股利二代健保與綜所稅試算',
        text: '在持股頁配息月曆下方點「💰 股利稅務試算」（簡潔版在「更多 → 年度與進階工具」），可離線彙整指定年度截至今日已發放的國內與海外股利、估算單次達門檻之二代健保補充保費，並填入不含股利的綜合所得淨額比較「合併計稅（8.5% 抵減，每戶上限 8 萬元）」與「分開計稅（28%）」。畫面一律標示「試算僅供參考」及所採用的財政部／健保署公告年度；其中「已扣金額待確認」代表紀錄的扣費（可能含匯費）與預估補充保費相差超過 1 元，畫面會同時顯示兩個數字供核對；「僅淨額」代表未連動持股的流水帳缺少扣費明細；「所得來源待確認」代表無法確認屬於國內或海外所得（如未註明來源之流水帳或市場分類矛盾），暫不計入稅額與海外門檻試算；台股 ETF 配息因可能含資本利得或收益平準金，實際扣費與可抵減額請以發放通知為準。若持股已出清，建議記「賣出」保留 0 股以維持跨裝置資訊；刪除持股後，既有裝置會在本機保留其市場分類與帳本供稅務試算，但換新裝置或重新登入後該持股之孤立配息會改列「所得來源待確認」（可於配息備註註明「國內股利」或「海外所得」）。',
      },
      {
        lead: '觀察與配置',
        text: '觀察清單可追蹤標的報價，買入後可轉為持股。觀察項目不計入資產與投資組合。持股可自訂分類，並以列表、翻牌或圖表檢視。可依分類或標的設定再平衡目標，試算只買不賣或買賣調倉金額。',
      },
    ],
  },
  {
    id: 'goals',
    title: '財務目標與達成推估',
    bullets: [
      {
        lead: '選擇追蹤範圍',
        text: '在「總覽 → 財務目標與達成推估」新增目標，可依總淨資產、FIRE 財務自由、帳本、指定資產組合或手動存錢桶追蹤進度。',
      },
      {
        lead: '試算達成月份',
        text: '系統依設定的每月投入與預期年化報酬估算達成時間。每月投入留空時，採近 12 個月內可用的平均月儲蓄。若填入期望達成日，也可反推每月應存金額。實際收入、存款與報酬改變時，估算會隨之變動。',
      },
    ],
  },
  {
    id: 'loans',
    title: '貸款自動試算與快照校準',
    bullets: [
      {
        lead: '估算剩餘本金',
        text: '為房貸或車貸填入基準日餘額、年利率、月付金及扣款日，系統會按本息均攤估算剩餘本金與利息。可開啟「攤還試算表」查看後續期數。',
      },
      {
        lead: '利率未知或銀行餘額有差',
        text: '用「反推年利率」依貸款資料試算，或透過「快照校準」以向銀行查到的實際本金重設基準。也可關閉自動推算，改為手動更新餘額。',
      },
    ],
  },
  {
    id: 'insurance',
    title: '保單繳費與到期總覽',
    bullets: [
      {
        lead: '登記保單',
        text: '經典版在「資產負債 → 其他資產與負債」點「🛡️ 保單總覽」，簡潔版在「更多 → 年度與進階工具 → 保單總覽」。填入保單名稱、每期保費、繳費週期、任一期的繳費日，以及繳費年期或滿期日，系統會自動推算之後每一期的繳費日（31 日遇小月以月底計）。也可以從既有的常態收支或大額攤提帶入名稱與金額。最多 50 張。',
      },
      {
        lead: '總覽與日曆',
        text: '總覽列出有效保單數、今年保費合計與下一筆繳費，並以 12 個月長條顯示保費高峰月份，方便規劃大額攤提。保單依被保險人分組，可依狀態、類型、被保險人篩選。已繳期數依繳費年期推算，不比對實際付款紀錄；推算已繳完時會提示「已繳清？」並可一鍵標示。',
      },
      {
        lead: '記錄這期保費',
        text: '在保單卡片點「記錄這期保費」，會開啟已預填「稅金與大額／保費」、金額、日期與扣款帳戶的記帳表單，確認後才寫入。同一期只會記一次（付款日不同也算同一期）；若這期已在其他帳本記錄，會先顯示那筆紀錄。要改記到其他帳本，請先刪除原紀錄再重新記錄。',
      },
      {
        lead: '現金流與提醒',
        text: '尚未記錄的保費會列入「未來 30 天預計現金流」並計入活存最低餘額；刷卡保費併入該卡帳單。連結的常態收支或大額攤提已涵蓋同一期時只列一次。開啟帳單提醒推播時，會在繳費日前設定的天數（預設 14 天）與前 1 天各提醒一次；通知只放保單名稱，不含金額。常態收支自動入帳的保費屬「固定支出／保費」，與「稅金與大額／保費」在統計上分開。',
      },
      {
        lead: '隱私',
        text: '保單號碼只存後 4 碼，不會出現在推播、CSV 匯出或 AI 請求。保單是個人設定，不隨共同帳本分享；保單本身不計入淨資產，保價金仍以連結的「保單(保價金)」資產計算。',
      },
    ],
  },
  {
    id: 'month_close',
    title: '月結對帳精靈',
    bullets: [
      {
        lead: '什麼時候、從哪裡進去',
        text: '每月 25 日到次月 5 日，簡潔版首頁會出現「🧾 X 月月結」（25 日起對帳本月，月初 1～5 日補做上個月），完成後改成「✅ X 月已月結」，點一下可看紀錄或重新月結。經典版在「資產負債」頁頂部，簡潔版也可從「更多 → 每月帳務與預算」進入。',
      },
      {
        lead: '6 個步驟，每步都可略過',
        text: '① 待確認項目：分類為「其他」的流水帳、同步衝突與同步被拒的變更；② 活存帳戶對帳；③ 信用卡對帳；④ 超過 25 天沒更新的手動資產（有連結保單的保價金排最前，自動攤還的貸款用「快照校準」）；⑤ 本月回顧：異常偵測結果與收入、支出、儲蓄率和上月比較；⑥ 更新本月淨資產快照。中途關閉時可選擇保留進度，24 小時內再打開會接著做。',
      },
      {
        lead: '對帳差額怎麼處理',
        text: '輸入實際餘額並按「比對」後，有差額時可選「補記差額」（建立一筆「月結對帳差額」流水帳：錢比帳上少記為日常花費／其他，比帳上多記為其他收入／其他，之後仍可在流水帳刪除）或「直接校準」（與原本的對帳校準相同，重設基準、差額不留紀錄）。兩種都要你點選才會執行，不點就不會改任何資料。',
      },
      {
        lead: '更新快照',
        text: '精靈會先確認這次對帳的變更都已同步到伺服器，才更新本月快照；離線、尚未同步、發生衝突或被拒時會保留進度並說明原因，可處理後重試，或明確「略過快照」完成月結。若操作時已跨過月底，不會寫入錯的月份，上月快照已在月底自動凍結，這次更新的資產會反映在本月。月初補做上個月時也是如此。',
      },
      {
        lead: '淨資產快照會記錄什麼',
        text: '系統在每月最後一天自動建立快照，也可以在資產負債頁按「記錄本月淨值快照」或從月結精靈手動更新（同月會覆蓋）。除了總資產、總負債、高流動資產、投資資產、保單與當月收支外，還會保存各細分類小計，以及當時每個帳戶餘額、每檔持股的股數／股價／成本與每筆負債（不存銀行代碼、帳號與備註）；未計入淨資產的項目會另外分組，不影響合計。想回顧明細，可從資產頁下方「最近 12 個月快照」點選任一月份、在走勢圖點「完整明細」，或用「🔍 找功能」搜尋「淨資產歷史快照」。',
      },
      {
        lead: '月結紀錄與隱私',
        text: '完成後會記下校準帳戶數、差額合計、更新資產數與略過的步驟，保留最近 24 個月，讓你看出帳是否越來越準；同一個月可以重做（覆蓋紀錄）。月結紀錄是個人設定，不隨共同帳本分享。隱私遮罩開啟時，精靈裡的金額一律遮蔽。',
      },
    ],
  },
  {
    id: 'sync',
    title: '離線記帳、同步與備份',
    bullets: [
      {
        lead: '離線前先登入並同步',
        text: '已在此裝置登入並載入的資料可離線查看和編輯。連線後會同步待送紀錄，也可點頂部同步狀態手動同步。邀請、加入帳本和更新行情需要網路。',
      },
      {
        lead: '處理衝突與還原後的異動',
        text: '同一筆資料在多部裝置上改動時，可從同步提示查看差異並決定保留哪個版本。若雲端經覆蓋還原，還原前待送異動會暫停上傳，可從提示檢視後捨棄或重新套用。共同帳本只凍結受影響帳本的異動。',
      },
      {
        lead: '匯出與還原',
        text: '到「帳號、顯示與安全設定」匯出完整 JSON 或流水帳 CSV，或匯入原 Google Sheets 的 CSV。「從 JSON 備份檔還原」會合併備份內容。匯入含自己共同帳本的備份時，畫面會提醒你確認，因為備份可能覆寫同一筆紀錄的新修改。JSON 與流水帳 CSV 都可包含自己擁有的共同帳本，會排除加入的他人帳本。',
      },
    ],
  },
  {
    id: 'privacy',
    title: '帳號隱私、解鎖與密碼重設',
    bullets: [
      {
        lead: '帳號與資料權限',
        text: '個人帳目限本人帳號查閱。共同帳本依成員權限開放資料。家庭管理員負責帳號狀態、註冊邀請與密碼重置。',
      },
      {
        lead: 'Passkey 與離線 PIN',
        text: '可在安全設定綁定 Passkey 以快速登入，並設定 4～6 位 PIN 解鎖此裝置。若裝置無法離線驗證 Passkey，可使用 PIN 解鎖。',
      },
      {
        lead: '重設密碼與登出',
        text: '忘記密碼時，請管理員提供一次性重置碼，由本人設定新密碼。重設會使既有登入失效並清除已設定的 Passkey 與 PIN。登出會清除這台裝置的本機帳本資料，請先確認待送紀錄已同步。',
      },
    ],
  },
  {
    id: 'mcp',
    title: '連接 AI 助理（MCP）',
    bullets: [
      {
        lead: '可以做什麼',
        text: '讓 Claude Code、claude.ai 等支援 MCP 的 AI 助理查詢你的帳務，例如「這個月外食花了多少」「下週有哪些帳單」。AI 助理只能讀取，不能新增或修改帳目。需由管理員在伺服器開放後，設定裡才會出現。',
      },
      {
        lead: '建立權杖',
        text: '到「設定」的「連接 AI 助理（MCP）」按「管理連線 → 建立權杖」，填名稱、選擇可以讀取的資料與期限，再輸入主密碼。簡潔版的設定在「更多 → 帳號、安全、配色與備份」。預設只開放彙總數字；逐筆帳目、未來收支明細與持股要自行開啟。每個帳號最多 5 個有效權杖。',
      },
      {
        lead: '在 Claude Code 使用',
        text: '複製建立後顯示的指令，在終端機執行一次即可。',
      },
      {
        lead: '在 claude.ai 使用',
        text: '新增自訂連接器，貼上「連線網址」，再加入一個名稱為 Authorization 的要求標頭，內容貼上「標頭內容」。各服務的畫面名稱可能不同。',
      },
      {
        lead: '資料會送到哪裡',
        text: 'AI 助理查詢時，你授權的資料會傳送給該 AI 服務，之後的保存方式依該服務的規定。如果同一個對話還連接了其他工具，AI 可能把資料帶到那些工具，建議只開放需要的項目。',
      },
      {
        lead: '停止連線',
        text: '在「管理連線」按「撤銷」就會立即失效。變更或重設主密碼時，所有權杖也會一起撤銷，需要重新建立。App 上鎖或登出不會中斷連線。',
      },
      {
        lead: '查詢次數與資料時間',
        text: '每個權杖每分鐘最多 60 次要求，每天也有讀取量上限，在台灣時間早上 8 點重設。AI 助理看到的是已同步到雲端的資料，還沒同步的紀錄不會出現。',
      },
    ],
  },
];

function formatBuildTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function openHelpGuideModal(focusSection?: HelpSectionId): void {
  const body = openModal('使用指南與計算口徑說明');

  const intro = document.createElement('div');
  intro.className = 'help-intro';
  intro.textContent =
    '依主題展開查看操作步驟與計算方式。指南可離線查閱。';
  body.appendChild(intro);

  const list = document.createElement('div');
  list.className = 'help-list';

  let focusedEl: HTMLDetailsElement | null = null;

  for (const sec of HELP_SECTIONS) {
    const details = document.createElement('details');
    details.className = 'help-item';
    if (focusSection ? sec.id === focusSection : sec.id === 'start') {
      details.open = true;
      if (focusSection === sec.id) {
        focusedEl = details;
      }
    }

    const summary = document.createElement('summary');
    summary.className = 'help-summary';
    summary.textContent = sec.title;
    details.appendChild(summary);

    const content = document.createElement('div');
    content.className = 'help-content';

    if (sec.formula) {
      const f = document.createElement('div');
      f.className = 'help-formula tnum';
      f.textContent = sec.formula;
      content.appendChild(f);
    }

    const ul = document.createElement('ul');
    ul.className = 'help-bullets';
    for (const b of sec.bullets) {
      const li = document.createElement('li');
      const strong = document.createElement('strong');
      strong.textContent = b.lead + '：';
      li.appendChild(strong);
      li.appendChild(document.createTextNode(b.text));
      ul.appendChild(li);
    }
    content.appendChild(ul);
    if (sec.id === 'quick_capture') {
      const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
      const linksBox = document.createElement('div');
      linksBox.className = 'help-quick-links';
      const title = document.createElement('div');
      title.className = 'help-quick-links-title';
      title.textContent = '可複製的快速連結（適用 iPhone「捷徑」打開 URL）：';
      linksBox.appendChild(title);
      const entries: Array<[string, string]> = [
        ['記一筆支出', `${origin}/?action=add-expense`],
        ['記一筆收入', `${origin}/?action=add-income`],
        ['AI 一句話記帳', `${origin}/?action=ai-text`],
        ['AI 拍照記帳', `${origin}/?action=ai-photo`],
      ];
      for (const [label, url] of entries) {
        const row = document.createElement('div');
        row.className = 'help-quick-link-row';
        const info = document.createElement('div');
        info.className = 'help-quick-link-info';
        const strong = document.createElement('strong');
        strong.textContent = label;
        const code = document.createElement('code');
        code.className = 'help-quick-link-url';
        code.textContent = url;
        info.appendChild(strong);
        info.appendChild(code);
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn btn-outline btn-sm';
        copyBtn.textContent = '複製';
        copyBtn.addEventListener('click', () => {
          void navigator.clipboard
            ?.writeText(url)
            .then(() => showToast(`已複製「${label}」連結`, 'success'))
            .catch(() => showToast('複製失敗，請手動選取網址', 'error'));
        });
        row.appendChild(info);
        row.appendChild(copyBtn);
        linksBox.appendChild(row);
      }
      content.appendChild(linksBox);
    }
    details.appendChild(content);
    list.appendChild(details);
  }

  body.appendChild(list);

  // Version & system info card
  const verCard = document.createElement('div');
  verCard.className = 'help-version-card';

  const verHead = document.createElement('div');
  verHead.className = 'help-version-head';
  const verTitle = document.createElement('span');
  verTitle.className = 'help-version-title';
  verTitle.textContent = '目前版本資訊';
  const verBadge = document.createElement('span');
  verBadge.className = 'badge tnum';
  verBadge.style.marginRight = '0';
  verBadge.textContent = `v${APP_VERSION}`;
  verHead.appendChild(verTitle);
  verHead.appendChild(verBadge);
  verCard.appendChild(verHead);

  const verGrid = document.createElement('div');
  verGrid.className = 'help-version-grid tnum';
  const metaRows: Array<[string, string]> = [
    ['建置編號', BUILD_COMMIT],
    ['建置時間', formatBuildTime(BUILD_TIME)],
    ['資料庫 Schema', `v${DB_SCHEMA_VERSION}`],
    ['離線快取', `${SW_CACHE_VERSION}（每次建置自動更新）`],
  ];
  for (const [k, v] of metaRows) {
    const cell = document.createElement('div');
    cell.className = 'help-version-cell';
    const kl = document.createElement('span');
    kl.className = 'help-version-k';
    kl.textContent = k;
    const vl = document.createElement('span');
    vl.className = 'help-version-v';
    vl.textContent = v;
    cell.appendChild(kl);
    cell.appendChild(vl);
    verGrid.appendChild(cell);
  }
  verCard.appendChild(verGrid);

  const changelog = document.createElement('details');
  changelog.className = 'help-changelog';
  const clSum = document.createElement('summary');
  clSum.textContent = '版本更新紀錄';
  changelog.appendChild(clSum);

  const relUl = document.createElement('ul');
  relUl.className = 'help-bullets';
  relUl.style.marginTop = '6px';
  for (const line of VERSION_HIGHLIGHTS) {
    const li = document.createElement('li');
    const sepIdx = line.indexOf('：');
    if (sepIdx > 0) {
      const strong = document.createElement('strong');
      strong.textContent = line.slice(0, sepIdx + 1);
      li.appendChild(strong);
      li.appendChild(document.createTextNode(line.slice(sepIdx + 1)));
    } else {
      li.textContent = line;
    }
    relUl.appendChild(li);
  }
  changelog.appendChild(relUl);
  verCard.appendChild(changelog);
  body.appendChild(verCard);

  if (focusedEl) {
    requestAnimationFrame(() => {
      focusedEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }
}
