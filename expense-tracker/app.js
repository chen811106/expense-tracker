/* =========================================================
   拾光記帳 · Healing Ledger — 前端互動邏輯（V1 原型）

   儲存策略：
   - 一律先寫入 localStorage（單機也能用，離線不中斷）。
   - 若執行環境提供 Claude Artifact 的 `artifact` capability
     （也就是以 Claude Artifact 網址開啟時），額外把整份頁面
     連同最新資料發布出去，達成跨裝置同步 —— 每個打開同一個
     Artifact 連結的裝置，看到的都會是最後一次發布的版本。
   - 在一般網頁（GitHub Pages）或本機檔案開啟時沒有這個
     capability，會自動略過雲端同步，僅維持單機 localStorage。
   ========================================================= */

(function () {
  "use strict";

  /* ---------------- 禁止手機雙指縮放 / 雙擊縮放 ----------------
     CSS 的 touch-action 跟 viewport meta 的 maximum-scale／user-scalable
     在部分瀏覽器（特別是 iOS Safari 10 之後）其實會被忽略，所以額外用
     JS 攔截手勢事件當作第二層保險：
     - gesturestart/gesturechange 是 Safari 專屬的雙指縮放手勢事件。
     - touchmove 一旦偵測到兩指以上，代表使用者正在 pinch，直接擋掉。
     - touchend 距離上一次 touchend 在 300ms 內，視為雙擊，也擋掉，
       避免快速點兩下把畫面放大。 */
  document.addEventListener("gesturestart", (e) => e.preventDefault());
  document.addEventListener("gesturechange", (e) => e.preventDefault());
  document.addEventListener("touchmove", (e) => {
    if (e.touches.length > 1) e.preventDefault();
  }, { passive: false });
  let lastTouchEnd = 0;
  document.addEventListener("touchend", (e) => {
    const now = Date.now();
    if (now - lastTouchEnd <= 300) e.preventDefault();
    lastTouchEnd = now;
  }, { passive: false });

  /* ---------------- 支出分類設定 ----------------
     countsTowardPL：是否計入本月支出統計／圓餅圖（損益）。目前只有
     「調整」這種單純用來校正餘額、不是真正花費的分類預設為 false，
     其他都預設 true。使用者也可以在「管理分類」裡針對任何分類
     （不管內建還是自訂）另外覆寫這個設定，覆寫值存在
     state.categoryPLOverrides，優先權比這裡的預設值高。 */
  const CATEGORIES = [
    { key: "吃飯",        color: "var(--c-food)",    countsTowardPL: true,  keywords: ["早餐","午餐","晚餐","消夜","宵夜","咖啡","飲料","便當","餐廳","小吃","火鍋","燒烤","飯","麵","吃","茶","星巴克","超商","熱炒","早午餐","甜點","蛋糕","滷味","食材","買菜","生鮮","菜市場","果菜","蔬菜","水果","海鮮","豬肉","雞肉","牛肉","市場","肉","蛋","菜","優格","奇亞籽","食用油","橄欖油","沙拉油","苦茶油","麻油","堅果","牛奶","起司","豆腐","雞蛋"] },
    { key: "娛樂",        color: "var(--c-fun)",     countsTowardPL: true,  keywords: ["電影","KTV","唱歌","展覽","演唱會","旅遊","酒吧","門票","樂園","遊戲","娛樂","景點","飯店","住宿","機票"] },
    { key: "生活用品",     color: "var(--c-daily)",   countsTowardPL: true,  keywords: ["衛生紙","清潔","日用品","超市","全聯","家樂福","寶雅","洗髮精","牙膏","衛生棉","生活","雜貨","文具"] },
    { key: "油錢/停車費",  color: "var(--c-fuel)",    countsTowardPL: true,  keywords: ["加油","停車","油錢","停車費","高速公路","ETC","過路費","機車保養","汽車保養","洗車"] },
    { key: "交通",        color: "var(--c-transport)", countsTowardPL: true, keywords: ["捷運","公車","客運","火車","台鐵","高鐵","計程車","uber","Uber","悠遊卡","一卡通","電車","地鐵","轉乘","船票","公路局"] },
    { key: "會員費用",     color: "var(--c-member)",  countsTowardPL: true,  keywords: ["訂閱","會員","netflix","spotify","健身房","月費","年費","disney","youtube"] },
    { key: "服飾",        color: "var(--c-clothes)", countsTowardPL: true,  keywords: ["衣服","鞋子","包包","飾品","服飾","買衣","uniqlo","zara","gu","outlet","帽子","襪子"] },
    { key: "奢侈品",       color: "var(--c-luxury)",  countsTowardPL: true,  keywords: ["精品","名牌","珠寶","手錶","lv","gucci","chanel","奢侈","名錶","限量"] },
    { key: "投資",        color: "var(--c-invest)",  countsTowardPL: true,  keywords: ["買股","股票","定期定額","etf","基金","加碼","進場","證券","期貨","入手股","買進"] },
    { key: "調整",        color: "var(--c-adjust)",  countsTowardPL: false, keywords: ["調整","校正","更正","餘額調整","結餘調整","對帳","初始餘額","期初"] },
    { key: "代墊款支出",   color: "var(--c-reimburse)", countsTowardPL: false, keywords: [] }
  ];
  // 這些是「內建」分類，程式碼更新時會調整；使用者也可以在「分類關鍵字」
  // 設定裡自行新增專屬關鍵字，或整個新增自己的分類（都存在 state 裡、
  // 會跟著同步），不用每次都改程式碼。allCategories() 把內建的跟使用者
  // 自訂的分類合併成一份清單，之後不管是自動分類、圖表、顏色顯示都從
  // 這份合併後的清單去找。
  const FALLBACK_CATEGORY = "生活用品";

  function allCategories() {
    return CATEGORIES.concat(state.customCategories || []);
  }

  function categorize(text) {
    if (!text) return null;
    const t = text.toLowerCase();
    // 「投資」（含「期貨」關鍵字）優先判斷，確保期貨入金/出金、買賣股票
    // 這類交易不會被其他分類的關鍵字（含使用者自訂的）搶先比對走——
    // 投資資金流動要獨立統計，不能混進一般生活支出。
    const investCat = allCategories().find(c => c.key === "投資");
    if (investCat) {
      const customInvest = (state.categoryKeywords && state.categoryKeywords["投資"]) || [];
      if (investCat.keywords.concat(customInvest).some(k => t.includes(k.toLowerCase()))) return "投資";
    }
    for (const cat of allCategories()) {
      if (cat.key === "投資") continue;
      const custom = (state.categoryKeywords && state.categoryKeywords[cat.key]) || [];
      if (cat.keywords.concat(custom).some(k => t.includes(k.toLowerCase()))) return cat.key;
    }
    return FALLBACK_CATEGORY;
  }

  /* ---------------- 收入分類設定 ----------------
     「代墊款收入」：先替別人代墊費用，之後對方把錢還回來，本質是拿回
     自己先墊出去的錢，不是真正賺到的收入——跟「調整」一樣用
     countsTowardPL:false 排除在一般收入統計之外，也額外列在下面的
     LIFE_EXCLUDED_CATEGORIES（生活收支統計）裡；可以用 reimburseFor
     欄位指定要抵減哪個生活支出分類，在 computeLifeStats() 裡用來做
     淨額計算（細節見該函式的註解）。 */
  const INCOME_CATEGORIES = [
    { key: "薪資收入", color: "var(--c-salary)",    countsTowardPL: true,  keywords: ["薪水","薪資","月薪","工資","獎金","年終"] },
    { key: "生活費",   color: "var(--c-allowance)", countsTowardPL: true,  keywords: ["生活費","家用","零用錢","孝親費"] },
    { key: "股利收入", color: "var(--c-dividend)",  countsTowardPL: true,  keywords: ["股利","股息","配息","除權","除息"] },
    { key: "投資",     color: "var(--c-invest)",    countsTowardPL: true,  keywords: ["賣股","出場","賣出","股票","證券","期貨","獲利了結","出清"] },
    { key: "調整",     color: "var(--c-adjust)",    countsTowardPL: false, keywords: ["調整","校正","更正","餘額調整","結餘調整","對帳","初始餘額","期初"] },
    { key: "代墊款收入", color: "var(--c-reimburse)", countsTowardPL: false, keywords: [
        "代墊款收入","代墊款回收","代墊款歸還","代墊還款","朋友還款","同事還款","家人還款","幫付還款","代付還款",
        "還款","還我","還錢","給款","給我錢","錢還我","歸還","返還","補款","退還代墊","代墊","代付"
      ] },
    { key: "其他收入", color: "var(--c-other-income)", countsTowardPL: true, keywords: [] }
  ];
  const INCOME_FALLBACK_CATEGORY = "其他收入";

  function allIncomeCategories() {
    return INCOME_CATEGORIES.concat(state.customIncomeCategories || []);
  }

  // 「代墊款收入」的關鍵字（還款／給款／歸還…）語意比較模糊，可能跟
  // 信用卡、貸款的還款搞混，所以這些排除關鍵字的優先級設得比「代墊款
  // 收入」關鍵字更高：文字裡只要出現任何一個，就不會被判斷成代墊款
  // 收入（退款／退貨退款等商品退款情境也排除，沿用原本就會落到「其他
  // 收入」的 fallback，不另外建立退款分類）。
  const REIMBURSE_INCOME_EXCLUDE_KEYWORDS = [
    "信用卡","卡費","貸款","房貸","車貸","學貸","借款","分期","融資",
    "保證金退還","商品退款","訂單退款","退貨退款"
  ];

  // opts.skip：呼叫端想略過某個分類時使用（例如使用者手動把「代墊款
  // 收入」勾選框取消掉時，不該讓關鍵字又把它判回代墊款收入）。跟
  // categorize() 一樣，「投資」（含「期貨」）優先判斷；「代墊款收入」
  // 次之，且要先確認沒有命中排除關鍵字才判斷，確保「信用卡還款」
  // 「房貸還款」不會被「還款」這個泛用關鍵字誤判走。
  function categorizeIncome(text, opts) {
    if (!text) return null;
    const t = text.toLowerCase();
    const skip = (opts && opts.skip) || [];
    const investCat = allIncomeCategories().find(c => c.key === "投資");
    if (investCat && !skip.includes("投資")) {
      const customInvest = (state.incomeCategoryKeywords && state.incomeCategoryKeywords["投資"]) || [];
      if (investCat.keywords.concat(customInvest).some(k => t.includes(k.toLowerCase()))) return "投資";
    }
    const reimburseCat = allIncomeCategories().find(c => c.key === "代墊款收入");
    if (reimburseCat && !skip.includes("代墊款收入") && !REIMBURSE_INCOME_EXCLUDE_KEYWORDS.some(k => t.includes(k.toLowerCase()))) {
      const customReimburse = (state.incomeCategoryKeywords && state.incomeCategoryKeywords["代墊款收入"]) || [];
      if (reimburseCat.keywords.concat(customReimburse).some(k => t.includes(k.toLowerCase()))) return "代墊款收入";
    }
    for (const cat of allIncomeCategories()) {
      if (cat.key === "投資" || cat.key === "代墊款收入") continue;
      const custom = (state.incomeCategoryKeywords && state.incomeCategoryKeywords[cat.key]) || [];
      if (cat.keywords.concat(custom).some(k => t.includes(k.toLowerCase()))) return cat.key;
    }
    return INCOME_FALLBACK_CATEGORY;
  }

  // 「生活收支」統計排除的分類：投資／調整各自獨立統計，代墊款收入／
  // 代墊款支出是債務的收付、不是真正賺到或花掉的錢。要宣告在這裡（而
  // 不是等到 computeLifeStats 那一段才宣告）：下面 lifeExpenseCategories()
  // 在模組初始化時就會被同步呼叫一次（渲染「抵減哪個生活支出分類」
  // 預設選項），比它晚宣告會踩到 const 的暫時死區。
  const LIFE_EXCLUDED_CATEGORIES = ["投資", "調整", "代墊款收入", "代墊款支出"];

  // 「代墊款收入」可以指定「抵減哪個生活支出分類」，選項只能是一般生活
  // 分類，不能選 LIFE_EXCLUDED_CATEGORIES 裡那些本來就分開統計、不會
  // 出現在生活支出圖表裡的分類——選了也沒有對應的原始支出可以抵減，
  // 只會被當成「資料配對不到」警示。
  function lifeExpenseCategories() {
    return allCategories().filter(c => !LIFE_EXCLUDED_CATEGORIES.includes(c.key));
  }

  // 使用者自訂分類沒有固定的 CSS 色票可以用，新增時從這個小色盤依序輪流
  // 分配一個顏色（存起來，之後不會因為刪掉別的自訂分類而跟著變色）。
  const CUSTOM_CATEGORY_PALETTE = ["#8FA3A0","#B5A692","#9CA8B3","#C3A8A0","#A38C96","#BFA9CE","#CDB68A","#93A8A5"];

  function categoryColor(category, type) {
    const cat = (type === "income" ? allIncomeCategories() : allCategories()).find(c => c.key === category);
    if (cat) return cat.color;
    return type === "income" ? "var(--c-other-income)" : "var(--text-faint)";
  }

  // 「計入損益」＝這個分類算不算真正的支出/收入，會不會列入本月統計跟
  // 圓餅圖。支出跟收入各自有一個「調整」分類、剛好同名，所以覆寫值要
  // 用 type 一起當 key，不然改支出的「調整」會連收入的「調整」一起動到。
  function categoryPLKey(category, type) {
    return `${type}:${category}`;
  }
  function countsTowardPL(category, type) {
    const overrides = state.categoryPLOverrides || {};
    const compound = categoryPLKey(category, type);
    if (Object.prototype.hasOwnProperty.call(overrides, compound)) return overrides[compound];
    const cat = (type === "income" ? allIncomeCategories() : allCategories()).find(c => c.key === category);
    if (cat && typeof cat.countsTowardPL === "boolean") return cat.countsTowardPL;
    return true;
  }

  /* ---------------- 狀態 / 儲存 ---------------- */
  const STORAGE_KEY = "healing-ledger-v1";

  function currentMonthKey(d) {
    const now = d || new Date();
    return now.getFullYear() + "-" + (now.getMonth() + 1);
  }

  // 把 "YYYY-M" 或 "YYYY-MM"（<input type="month"> 存出來的格式）都轉成
  // 同一種可以互相比大小的數字，用來判斷「自動扣款到什麼時候」有沒有過期。
  function monthKeyToValue(key) {
    const [y, m] = String(key).split("-").map(Number);
    return y * 12 + m;
  }

  function seedState() {
    const now = new Date();
    const iso = (d) => d.toISOString().slice(0, 10);
    const thisMonth = (day) => iso(new Date(now.getFullYear(), now.getMonth(), day));
    const mKey = currentMonthKey(now);

    return {
      updatedAt: Date.now(),
      cashBalance: 1500,
      accounts: [
        { id: "a1", name: "國泰銀行", balance: 52340 },
        { id: "a2", name: "台北富邦", balance: 18000 },
        { id: "a3", name: "郵局帳戶", balance: 9000 }
      ],
      cards: [
        { id: "c1", name: "國泰 CUBE 卡", unbilled: 4200, billingDay: 20, dueDay: 5 },
        { id: "c2", name: "台新 Richart 卡", unbilled: 1500, billingDay: 15, dueDay: 3 }
      ],
      recurring: [
        { id: "r1", name: "房租", amount: 12000, done: false, resetDay: 1, lastResetMonth: mKey },
        { id: "r2", name: "電費", amount: 1200, done: false, resetDay: 10, lastResetMonth: mKey },
        { id: "r3", name: "網路費", amount: 799, done: true, resetDay: 5, lastResetMonth: mKey },
        { id: "r4", name: "健身房會員", amount: 1000, done: false, resetDay: 1, lastResetMonth: mKey }
      ],
      transactions: [
        { id: "t1", type: "expense", date: thisMonth(3),  item: "午餐便當",   amount: 120,  category: "吃飯",       paymentId: "cash" },
        { id: "t2", type: "expense", date: thisMonth(5),  item: "全聯日用品", amount: 640,  category: "生活用品",   paymentId: "a1" },
        { id: "t3", type: "expense", date: thisMonth(8),  item: "加油",       amount: 800,  category: "油錢/停車費", paymentId: "c1" },
        { id: "t4", type: "expense", date: thisMonth(10), item: "看電影",     amount: 320,  category: "娛樂",       paymentId: "c1" },
        { id: "t5", type: "expense", date: thisMonth(14), item: "Netflix 訂閱", amount: 390, category: "會員費用",  paymentId: "a2" },
        { id: "t6", type: "expense", date: thisMonth(18), item: "UNIQLO 買衣", amount: 1290, category: "服飾",      paymentId: "c2" },
        { id: "t7", type: "income",  date: thisMonth(5),  item: "薪資入帳",   amount: 45000, category: "薪資收入",  paymentId: "a1" }
      ]
    };
  }

  function readJson(str) {
    try { return JSON.parse(str); } catch (e) { return null; }
  }

  // 從頁面內嵌的 <script id="app-state"> 讀出「目前這份文件」記錄的資料
  // （Claude Artifact 每次發布都會把最新資料連同整份頁面一起存起來，
  //  所以其他裝置打開同一個網址時，這個內嵌資料就是最新的雲端版本）
  function readEmbeddedState() {
    const el = document.getElementById("app-state");
    if (!el || !el.textContent.trim()) return null;
    return readJson(el.textContent);
  }

  function readLocalState() {
    return readJson(localStorage.getItem(STORAGE_KEY) || "");
  }

  // 本機與內嵌（雲端）兩份資料都存在時，用 updatedAt 挑比較新的那份
  function loadState() {
    const embedded = readEmbeddedState();
    const local = readLocalState();
    let chosen;
    if (embedded && local) {
      chosen = (local.updatedAt || 0) >= (embedded.updatedAt || 0) ? local : embedded;
    } else {
      chosen = embedded || local || seedState();
    }
    if (!chosen.updatedAt) chosen.updatedAt = Date.now();
    migrateState(chosen);
    return chosen;
  }

  // 舊資料相容：固定繳費項目補上各自的重置日；交易紀錄補上 type；
  // 每個分類補上使用者自訂關鍵字的儲存位置（只在缺少時建立空陣列，
  // 絕不覆蓋使用者已經新增過的自訂關鍵字）
  function migrateState(s) {
    const mKey = currentMonthKey();
    // 現金：原本只是記帳時的一個付款選項，沒有真正記錄餘額；現在跟銀行
    // 帳戶一樣有自己的餘額，可以在「帳戶」分頁查看／調整。舊資料沒有
    // 這個欄位的話，不能直接當成 0——有些人（包含在這之前就已經用「調整」
    // 分類手動記過一筆現金收入來代表目前現金餘額）過去記的現金相關紀錄
    // 其實是有意義的，所以用「重播」過去所有現金付款方式的支出/收入/
    // 信用卡繳款，算出遷移當下現金應該有多少，而不是讓數字憑空歸零。
    if (typeof s.cashBalance !== "number") {
      let cash = 0;
      (s.transactions || []).forEach(t => {
        if (t.paymentId !== "cash") return;
        if (t.type === "cardpayment") cash -= t.amount;
        else if ((t.type || "expense") === "income") cash += t.amount;
        else if ((t.type || "expense") === "expense") cash -= t.amount;
      });
      s.cashBalance = cash;
    }
    const legacyResetDay = s.recurringResetDay || 1;
    (s.recurring || []).forEach(r => {
      if (!r.resetDay) r.resetDay = legacyResetDay;
      // 沒有重置紀錄的舊資料：視為「這個月已經處理過」，避免一更新程式碼
      // 就把使用者已經勾選的項目重置掉
      if (!r.lastResetMonth) r.lastResetMonth = s.recurringLastResetMonth || mKey;
      // 自動扣款相關欄位：舊資料沒有的話一律視為「手動勾選」，不會突然
      // 幫使用者自動扣款。
      if (typeof r.autoDeduct !== "boolean") r.autoDeduct = false;
      if (r.autoPaymentId === undefined) r.autoPaymentId = null;
      if (r.autoUntil === undefined) r.autoUntil = null;
      if (r.lastTxId === undefined) r.lastTxId = null;
    });
    (s.transactions || []).forEach(t => {
      if (!t.type) t.type = "expense";
      if (t.reimburseFor === undefined) t.reimburseFor = null;
      // 舊版本用「其他收入」分類 + isReimbursement 旗標代表代墊款收入，
      // 現在改成一個真正的分類「代墊款收入」。這裡只處理「之前就已經
      // 明確判定過是代墊款」的舊紀錄（isReimbursement === true，來自
      // 更早一版遷移時掃關鍵字、或使用者自己勾選過的結果），直接把
      // 分類接上新分類，不是重新猜測；分類一旦等於「代墊款收入」，這個
      // 條件就不會再成立，所以每次載入重複執行也不會有副作用。
      if (t.isReimbursement === true && t.category !== "代墊款收入") {
        t.category = "代墊款收入";
      }
    });
    // 「其他收入」裡可能還有一些沒被上面那段處理到的舊紀錄（從來沒被
    // 標記過 isReimbursement，但文字其實看起來像代墊款收入，例如使用者
    // 當初手動打成「其他收入」、沒有勾過任何東西）——這些不自動改，只
    // 列出來讓使用者自己確認／批次套用（見 findReimburseReviewCandidates()
    // 跟「資料管理」裡的「檢查可能的代墊款收入」按鈕），使用者選擇忽略
    // 的紀錄 id 記在這裡，之後不會再被列出來打擾。
    if (!Array.isArray(s.reimburseReviewDismissedIds)) s.reimburseReviewDismissedIds = [];
    // 信用卡：把「本期應繳金額」（statementAmount，結帳日已鎖定、等
    // 繳款截止日要繳的錢）跟「已刷卡未出帳金額」（unbilled，結帳日之後
    // 新刷的、算在下一期帳單的錢）分開追蹤。舊資料只有一個 unbilled
    // 欄位，遷移時當成「本期應繳」處理（比較符合使用者原本輸入這個
    // 欄位時的認知），並把 lastBilledMonth 設成這個月，避免遷移完
    // 馬上又被下面的結帳邏輯誤判成「這個月還沒結帳」而重複合併一次。
    (s.cards || []).forEach(c => {
      if (c.statementAmount === undefined) {
        c.statementAmount = c.unbilled || 0;
        c.unbilled = 0;
      }
      if (!c.lastBilledMonth) c.lastBilledMonth = mKey;
    });
    // 使用者自己新增的分類（不是內建關鍵字，是整個新分類，例如「交通」
    // 以外自己想再加的類別），存在這兩個陣列裡，跟內建分類合併使用。
    if (!Array.isArray(s.customCategories)) s.customCategories = [];
    if (!Array.isArray(s.customIncomeCategories)) s.customIncomeCategories = [];
    // 舊的自訂分類（在「是否計入損益」這個功能出現之前新增的）預設當作
    // 一般分類，計入統計。
    s.customCategories.forEach(c => { if (typeof c.countsTowardPL !== "boolean") c.countsTowardPL = true; });
    s.customIncomeCategories.forEach(c => { if (typeof c.countsTowardPL !== "boolean") c.countsTowardPL = true; });
    // 使用者針對個別分類覆寫的「是否計入損益」設定（不管內建還是自訂
    // 分類都可以覆寫），key 是 "type:分類名稱"。
    if (!s.categoryPLOverrides || typeof s.categoryPLOverrides !== "object") s.categoryPLOverrides = {};

    if (!s.categoryKeywords) s.categoryKeywords = {};
    CATEGORIES.concat(s.customCategories).forEach(c => {
      if (!Array.isArray(s.categoryKeywords[c.key])) s.categoryKeywords[c.key] = [];
    });
    if (!s.incomeCategoryKeywords) s.incomeCategoryKeywords = {};
    INCOME_CATEGORIES.concat(s.customIncomeCategories).forEach(c => {
      if (!Array.isArray(s.incomeCategoryKeywords[c.key])) s.incomeCategoryKeywords[c.key] = [];
    });

    // 每月定期定額（股票代號/名稱、每月預設金額、扣款帳戶），跟週期性
    // 繳費是分開的清單——定期定額的重點是「每次實際扣款金額可能跟預設
    // 的有零頭差異」，所以確認繳款時金額一定要讓使用者自己填，不像
    // 一般固定繳費可以整個自動幫你記。
    if (!Array.isArray(s.dca)) s.dca = [];
    s.dca.forEach(d => {
      if (typeof d.resetDay !== "number") d.resetDay = 5;
      if (typeof d.done !== "boolean") d.done = false;
      if (!d.lastResetMonth) d.lastResetMonth = mKey;
      if (d.lastTxId === undefined) d.lastTxId = null;
    });

    // 別人欠我的錢（應收款項）：跟週期性繳費不一樣，這是一次性的待辦，
    // 沒有「每月重置」這回事，對方還錢、按掉之後就一直維持已收款狀態
    // （不會下個月又自動變回未收款）。
    if (!Array.isArray(s.receivables)) s.receivables = [];
    s.receivables.forEach(r => {
      if (typeof r.done !== "boolean") r.done = false;
      if (r.lastTxId === undefined) r.lastTxId = null;
      if (r.note === undefined) r.note = "";
      if (r.direction !== "owed_to_me" && r.direction !== "i_owe") r.direction = "owed_to_me";
    });
  }

  function persistLocal(s) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(s)); } catch (e) { /* 儲存空間不足等情況靜默略過 */ }
  }

  function embedStateInDom(s) {
    let el = document.getElementById("app-state");
    if (!el) {
      el = document.createElement("script");
      el.type = "application/json";
      el.id = "app-state";
      document.body.insertBefore(el, document.body.firstChild);
    }
    el.textContent = JSON.stringify(s);
  }

  // Claude Artifact 的 `artifact` capability：可用時，儲存動作會把整份
  // 頁面連同最新資料一起發布，所有打開同一連結的裝置都會同步到這份。
  let cloudApi = null;

  async function initCloud() {
    if (typeof window.claude === "undefined" || typeof window.claude.use !== "function") {
      return;
    }
    try {
      cloudApi = await window.claude.use("artifact");
    } catch (e) {
      cloudApi = null;
    }
    updateSyncBadge();
  }

  function updateSyncBadge() {
    const badge = document.getElementById("syncBadge");
    if (!badge) return;
    if (cloudApi) {
      badge.textContent = "☁ 雲端同步中";
      badge.classList.add("on");
    } else {
      badge.textContent = "";
      badge.classList.remove("on");
    }
  }

  // 所有會改變資料的操作，最後都呼叫這個函式：
  // 1) 先寫本機 localStorage（永遠成功，離線也能用）
  // 2) 更新頁面內嵌的 app-state（讓「發布出去的這份文件」帶有最新資料）
  // 3) 若有雲端 capability，排進一個「停手後才真的發布」的佇列（見下面
  //    schedulePublish 的說明），其他裝置打開同一連結就會看到最新資料。
  //    發布衝突是正常情況（例如兩台裝置差不多時間各自存了一筆），不
  //    重試 —— 之後 Claude 平台會把畫面同步回最終版本。
  async function saveState(s) {
    s.updatedAt = Date.now();
    persistLocal(s);
    embedStateInDom(s);
    if (!cloudApi) return;
    schedulePublish();
  }

  // 連續快速記好幾筆（例如一口氣把這個月忘記記的全部補上）時，不要
  // 每記一筆就立刻發布一次——document.documentElement.outerHTML 要把
  // 整份頁面（含所有交易紀錄）序列化成字串才能發布，資料越多越不是
  // 瞬間完成；如果緊接著使用者就開始打下一筆，很容易在打字打到一半時
  // 被這次發布、或平台收到發布後重新套用畫面的過程打斷，變成「打到
  // 一半畫面就跳開」。改成「停手一小段時間後才真的發布」：短時間內
  // 連續好幾次存檔只會重置這個計時器，不會真的各自發布一次；真正發布
  // 的永遠是當下最新的完整資料，不會漏掉中間任何一筆。本機
  // localStorage 每次 saveState() 都還是立刻寫入，不會因為延後發布
  // 雲端同步而有資料遺失的風險，只有「這份資料多久才會同步到別的
  // 裝置」會晚一點點。
  const PUBLISH_DEBOUNCE_MS = 1200;
  let pendingPublishTimer = null;

  function schedulePublish() {
    clearTimeout(pendingPublishTimer);
    pendingPublishTimer = setTimeout(() => { pendingPublishTimer = null; publishNow(); }, PUBLISH_DEBOUNCE_MS);
  }

  // 使用者記完就切分頁、切到背景分頁或關掉視窗時，還沒真正發布出去的
  // 最新資料不要卡著等那個延遲時間，立刻補發一次。
  function flushPendingPublish() {
    if (pendingPublishTimer) {
      clearTimeout(pendingPublishTimer);
      pendingPublishTimer = null;
      publishNow();
    }
  }
  window.addEventListener("beforeunload", flushPendingPublish);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushPendingPublish();
  });

  // 記住現在 .content 捲到哪裡，接下來這一小段時間內只要發現它被意外
  // 拉回頂端（不是使用者自己滑的）就立刻拉回原本的位置；一旦偵測到
  // 使用者自己造成的捲動（捲動位置變成不是 0、也不是我們剛拉回去的
  // 那個值），代表使用者自己接手了，立刻停止、不再插手。用在兩個
  // 情境：雲端同步完成那一刻、還有手機鍵盤彈出/收合前後——這兩種情況
  // 都「可能」把 .content 的捲動位置意外歸零（同步是平台重新套用整份
  // 畫面；鍵盤則是 iOS 用 100dvh 算的 .phone 高度一縮一放，底層瀏覽器
  // 重新排版時把捲動狀態清掉），但不是每次都會、也不是每次都剛好卡在
  // 同一個時間點發生，單次檢查常常抓不到，才需要這樣持續盯一段時間。
  function guardScrollPosition(durationMs, knownScrollTop) {
    const watchEl = document.querySelector(".content");
    if (!watchEl) return;
    // 预设读「現在」的捲動位置（focusin/focusout 當下、還沒被任何非同步
    // 重排影響，讀到的就是使用者原本停留的位置）；publishNow() 則是在
    // await 發布完成之後才會跑到這裡，現在讀到的可能已經被平台重設成
    // 0 了，所以改讓它把發布前記住的那個位置傳進來用。
    const scrollTop = typeof knownScrollTop === "number" ? knownScrollTop : watchEl.scrollTop;
    if (scrollTop <= 0) return;
    let watching = true;
    const onUserScroll = () => {
      if (watchEl.scrollTop !== 0 && watchEl.scrollTop !== scrollTop) watching = false;
    };
    watchEl.addEventListener("scroll", onUserScroll, { passive: true });
    const deadline = Date.now() + durationMs;
    const tick = () => {
      if (!watching || Date.now() > deadline) {
        watchEl.removeEventListener("scroll", onUserScroll);
        return;
      }
      if (watchEl.scrollTop === 0) watchEl.scrollTop = scrollTop;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // 點進欄位、點掉鍵盤都可能讓 iOS 把 .content 的捲動位置意外歸零
  // （見 guardScrollPosition 的說明），用 focusin/focusout 在 .content
  // 這一層代理監聽，涵蓋目前畫面上所有欄位，也涵蓋之後動態產生的
  // （例如彈窗、一次新增多筆清單裡的欄位）。
  document.addEventListener("focusin", (e) => {
    if (e.target.closest(".content")) guardScrollPosition(1200);
  }, true);
  document.addEventListener("focusout", (e) => {
    if (e.target.closest(".content")) guardScrollPosition(1200);
  }, true);

  async function publishNow() {
    if (!cloudApi) return;

    // 讓瀏覽器先把最新一次操作的畫面變化畫出來，序列化跟真正發布到
    // 雲端的動作延到下一個 tick 再做。
    await new Promise((resolve) => setTimeout(resolve, 0));

    // 發布是非同步的，跟使用者接下來的操作（例如切換到下一個欄位打字）
    // 有可能重疊；平台同步完成、重新套用畫面時，正在輸入的欄位或原本
    // 停留的捲動位置「可能」被打斷、跳掉，所以記住發布前 focus 在哪個
    // 欄位、捲到哪裡。但只有「真的被平台清掉」時才拉回來——不能無條件
    // 套用，原本這裡不分青紅皂白一律 focus 回去、捲回去，點下「新增
    // 紀錄」之類的按鈕後 activeElement 其實是那顆按鈕本身（不是文字
    // 欄位），於是發布完成的那一刻（可能是使用者已經往下滑、點別的
    // 東西之後）會把按鈕重新 focus、硬把捲動位置拉回剛送出那一刻，
    // 畫面因此被拉走、點不到下面的東西——這就是這裡原本的 bug。
    const RESTORABLE_TAGS = ["INPUT", "SELECT", "TEXTAREA"];
    const activeEl = document.activeElement;
    const activeId = (activeEl && RESTORABLE_TAGS.includes(activeEl.tagName)) ? activeEl.id : null;
    const scrollTopBefore = document.querySelector(".content")?.scrollTop || 0;

    try {
      const html = "<!doctype html>\n" + document.documentElement.outerHTML;
      await cloudApi.publish(html);
    } catch (e) {
      /* 衝突或離線：不重試，交給平台把畫面同步回最新版本 */
    } finally {
      // 只在發布完成後「整個頁面都沒有東西在 focus」時才搶救回來
      // （代表 focus 真的被平台重新套用畫面的過程清掉了），使用者這段
      // 期間自己點了別的欄位、別的分頁，activeElement 會是別的東西，
      // 這裡就不動它。
      if (activeId && (!document.activeElement || document.activeElement === document.body)) {
        const el = document.getElementById(activeId);
        if (el) el.focus({ preventScroll: true });
      }
      if (scrollTopBefore > 0) guardScrollPosition(1500, scrollTopBefore);
    }
  }

  let state = loadState();
  persistLocal(state);

  /* ---------------- 共用工具 ----------------
     這幾個要放在 maybeResetRecurring／maybeCloseBillingCycle 前面：
     它們宣告下方緊接著就會被呼叫一次，而 uid() 現在被自動扣款那段
     邏輯用到，用 const 宣告的東西在自己那行執行之前都處在 TDZ、
     不能提前存取，所以要先宣告好才能呼叫那兩個函式。 */
  const fmt = new Intl.NumberFormat("zh-Hant-TW");
  const money = (n) => "$" + fmt.format(Math.round(n));
  const uid = () => Math.random().toString(36).slice(2, 9);

  /* ---------------- 每筆固定繳費各自的每月自動重置 ----------------
     只在載入當下判斷、只更動本機資料；真正發布給雲端的動作
     會等到使用者下一次實際操作（新增/刪除/勾選…）時才一併送出，
     符合「只在使用者互動後才發布」的原則。 */
  function maybeResetRecurring() {
    const now = new Date();
    const mKey = currentMonthKey(now);
    let changed = false;
    state.recurring.forEach(r => {
      if (r.lastResetMonth !== mKey && now.getDate() >= r.resetDay) {
        // 設定了「自動扣款」，而且還沒過「自動扣款到什麼時候」的話，
        // 就不用等使用者手動勾選，直接在這裡記一筆支出（跟手動勾選
        // 繳款走的是同一套帳戶/現金/信用卡連動邏輯）。
        const autoActive = r.autoDeduct && (!r.autoUntil || monthKeyToValue(mKey) <= monthKeyToValue(r.autoUntil));
        if (autoActive) {
          const paymentId = r.autoPaymentId || "cash";
          const tx = {
            id: uid(),
            type: "expense",
            date: new Date(now.getFullYear(), now.getMonth(), r.resetDay).toISOString().slice(0, 10),
            item: r.name,
            amount: r.amount,
            category: categorize(r.name),
            paymentId,
            recurringId: r.id
          };
          state.transactions.unshift(tx);
          applyPaymentDelta(paymentId, tx.amount, +1);
          r.done = true;
          r.lastTxId = tx.id;
        } else {
          r.done = false;
          // 上一期繳款留下的那筆交易紀錄本身不會動（是已經花掉的真實
          // 支出，要繼續留在帳本裡），只是解除跟這個待辦項目的關聯，
          // 這樣新的一期勾選繳款時才會另外開一筆新的紀錄，不會誤刪到
          // 上一期的。
          r.lastTxId = null;
        }
        r.lastResetMonth = mKey;
        changed = true;
      }
    });
    if (changed) persistLocal(state);
  }
  maybeResetRecurring();

  /* ---------------- 每筆定期定額各自的每月自動重置 ----------------
     只重置「已確認」狀態，不會自動幫忙記帳——實際扣款金額每次可能有
     零頭差異，一定要等使用者自己看到扣款後填實際金額才記一筆，這點
     跟固定繳費的「自動扣款」不一樣。 */
  function maybeResetDca() {
    const now = new Date();
    const mKey = currentMonthKey(now);
    let changed = false;
    state.dca.forEach(d => {
      if (d.lastResetMonth !== mKey && now.getDate() >= d.resetDay) {
        d.done = false;
        d.lastTxId = null;
        d.lastResetMonth = mKey;
        changed = true;
      }
    });
    if (changed) persistLocal(state);
  }
  maybeResetDca();

  /* ---------------- 信用卡結帳日：把「已刷卡未出帳」併入「本期應繳」 ----------------
     每張卡結帳日一到，就把這段期間累積的 unbilled（已刷卡未出帳）併進
     statementAmount（本期應繳，繳款截止日前要繳的錢），unbilled 歸零、
     重新開始累積下一期的新刷卡金額。用「合併」而不是「取代」，所以就算
     上一期還沒繳完也不會不見，會繼續累加在 statementAmount 上——這樣
     不管有沒有準時繳款，金額永遠只會被記錄、合併，不會被自動清掉或刪除。
     同樣只在載入當下判斷、只更動本機資料，真正發布給雲端會等使用者
     下一次實際操作時才一併送出。 */
  function maybeCloseBillingCycle() {
    const now = new Date();
    const mKey = currentMonthKey(now);
    let changed = false;
    state.cards.forEach(c => {
      if (c.lastBilledMonth !== mKey && now.getDate() >= c.billingDay) {
        c.statementAmount = (c.statementAmount || 0) + (c.unbilled || 0);
        c.unbilled = 0;
        c.lastBilledMonth = mKey;
        changed = true;
      }
    });
    if (changed) persistLocal(state);
  }
  maybeCloseBillingCycle();

  function paymentLabel(id) {
    if (id === "cash") return "現金";
    const acc = state.accounts.find(a => a.id === id);
    if (acc) return acc.name;
    const card = state.cards.find(c => c.id === id);
    if (card) return card.name;
    return "未知帳戶";
  }

  // 收入不能存進信用卡，所以 excludeCards 會把信用卡選項拿掉
  function renderPaymentOptions(selectEl, opts) {
    const excludeCards = opts && opts.excludeCards;
    let html = `<option value="cash">現金</option>`;
    if (state.accounts.length) {
      html += `<optgroup label="銀行帳戶">`;
      html += state.accounts.map(a => `<option value="${a.id}">${a.name}</option>`).join("");
      html += `</optgroup>`;
    }
    if (!excludeCards && state.cards.length) {
      html += `<optgroup label="信用卡">`;
      html += state.cards.map(c => `<option value="${c.id}">${c.name}</option>`).join("");
      html += `</optgroup>`;
    }
    const prevValue = selectEl.value;
    selectEl.innerHTML = html;
    if ([...selectEl.options].some(o => o.value === prevValue)) selectEl.value = prevValue;
  }

  /* ================= 首頁：快速記帳 ================= */
  const itemInput = document.getElementById("itemInput");
  const amountInput = document.getElementById("amountInput");
  const paymentSelect = document.getElementById("paymentSelect");
  const paymentLabelEl = document.getElementById("paymentLabel");
  const itemLabelEl = document.getElementById("itemLabel");
  const catDot = document.getElementById("catDot");
  const catLabel = document.getElementById("catLabel");
  const addBtn = document.getElementById("addBtn");
  const formHint = document.getElementById("formHint");
  const typeToggle = document.getElementById("typeToggle");
  const reimburseField = document.getElementById("reimburseField");
  const reimburseCheck = document.getElementById("reimburseCheck");
  const reimburseCategoryField = document.getElementById("reimburseCategoryField");
  const reimburseCategorySelect = document.getElementById("reimburseCategorySelect");

  /* ---------------- 一次新增多筆（批次佇列） ----------------
     「停手後才發布」的 debounce 只能降低發布次數，碰到使用者本來就
     打算連續記一長串、或某一筆剛好想多想幾秒才選帳戶，還是可能撞上
     發布/平台同步那一刻。這裡提供另一個更直接的做法：連續記的時候
     完全不動到 state、也完全不發布，只先加進本機這份暫存清單
     （batchQueue，跟 state 分開、不會被發布出去），全部想記的都加完
     之後，開一個確認視窗讓使用者整批看一次、有打錯的可以個別修改，
     按下「確認新增全部」才真的一次記進 state、只發布這一次。
     batchQueue 額外存一份在 localStorage（不是 state 的一部分，也
     不會隨 state 發布出去），只是為了防止使用者正在排隊到一半時
     不小心重新整理頁面、把還沒確認的草稿弄丟。 */
  const batchModeToggle = document.getElementById("batchModeToggle");
  const batchQueueSection = document.getElementById("batchQueueSection");
  const batchQueueList = document.getElementById("batchQueueList");
  const batchConfirmBtn = document.getElementById("batchConfirmBtn");
  const BATCH_QUEUE_STORAGE_KEY = "healing-ledger-v1-batch-queue";

  let batchQueue = (() => {
    try {
      const raw = localStorage.getItem(BATCH_QUEUE_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  })();
  let batchMode = batchQueue.length > 0;
  batchModeToggle.checked = batchMode;

  function persistBatchQueue() {
    try { localStorage.setItem(BATCH_QUEUE_STORAGE_KEY, JSON.stringify(batchQueue)); } catch (e) { /* 空間不足等情況靜默略過 */ }
  }

  function updateAddBtnLabel() {
    if (batchMode) { addBtn.textContent = "加入清單"; return; }
    addBtn.textContent = entryType === "income" ? "新增收入" : "新增紀錄";
  }

  function renderBatchQueue() {
    persistBatchQueue();
    batchQueueSection.style.display = batchQueue.length ? "" : "none";
    batchQueueList.innerHTML = batchQueue.map(d => `
      <li class="list-item">
        <span class="item-dot" style="background:${categoryColor(d.category, d.type)}"></span>
        <div class="item-main">
          <div class="item-title">${escapeHtml(d.item)}</div>
          <div class="item-sub">${escapeHtml(d.category)} · ${escapeHtml(paymentLabel(d.paymentId))}</div>
        </div>
        <div class="item-amount${d.type === "income" ? " income" : ""}">${d.type === "income" ? "+" : "-"}${money(d.amount)}</div>
        <button class="item-edit" data-edit-batch="${d._qid}" aria-label="編輯">✎</button>
        <button class="item-delete" data-del-batch="${d._qid}" aria-label="刪除">✕</button>
      </li>`).join("");
    batchConfirmBtn.textContent = `確認新增全部（${batchQueue.length} 筆）`;

    batchQueueList.querySelectorAll("[data-del-batch]").forEach(btn => {
      btn.addEventListener("click", () => {
        batchQueue = batchQueue.filter(d => d._qid !== btn.getAttribute("data-del-batch"));
        renderBatchQueue();
      });
    });
    batchQueueList.querySelectorAll("[data-edit-batch]").forEach(btn => {
      btn.addEventListener("click", () => {
        const draft = batchQueue.find(d => d._qid === btn.getAttribute("data-edit-batch"));
        if (draft) openBatchEntryEditModal(draft);
      });
    });
  }

  // 編輯佇列裡的某一筆草稿（金額打錯、項目打錯字…），存檔時重新跑一次
  // 既有的 categorize()／categorizeIncome() 判斷分類，除非這筆原本就是
  // 「代墊款收入」（使用者在新增時特別勾選過），那個身分予以保留，不
  // 因為改了項目文字就被判斷掉。onDone 讓呼叫端決定存檔/取消後要做
  // 什麼——從佇列清單直接點編輯，就只重畫佇列；從「確認新增」視窗點
  // 編輯，存檔/取消後要回到那個確認視窗，而不是留在空白畫面。
  function openBatchEntryEditModal(draft, onDone) {
    let editType = draft.type;
    const wasReimbursement = draft.category === "代墊款收入";

    modalBody.innerHTML = `
      <h3>編輯這筆待新增紀錄</h3>
      <div class="type-toggle" id="batchEditType">
        <button type="button" class="type-btn ${editType === "expense" ? "active" : ""}" data-type="expense">支出</button>
        <button type="button" class="type-btn ${editType === "income" ? "active" : ""}" data-type="income">收入</button>
      </div>
      <label class="field-label">項目</label>
      <input id="batchEditItem" class="text-input" value="${escapeAttr(draft.item)}">
      <div class="row">
        <div class="field">
          <label class="field-label">金額</label>
          <input id="batchEditAmount" class="text-input" type="number" min="0" value="${draft.amount}">
        </div>
        <div class="field">
          <label class="field-label">支付方式</label>
          <select id="batchEditPayment" class="text-input"></select>
        </div>
      </div>
      <p class="hint-text" id="batchEditHint"></p>
      <div class="modal-actions">
        <button class="btn-cancel" id="batchEditCancelBtn">取消</button>
        <button class="btn-save" id="batchEditSaveBtn">儲存</button>
      </div>`;
    modalOverlay.classList.add("open");

    const paymentSelectEl = modalBody.querySelector("#batchEditPayment");
    renderPaymentOptions(paymentSelectEl, { excludeCards: editType === "income" });
    paymentSelectEl.value = draft.paymentId;

    modalBody.querySelector("#batchEditType").addEventListener("click", (e) => {
      const btn = e.target.closest(".type-btn");
      if (!btn) return;
      editType = btn.getAttribute("data-type");
      modalBody.querySelector("#batchEditType").querySelectorAll(".type-btn").forEach(b => b.classList.toggle("active", b === btn));
      renderPaymentOptions(paymentSelectEl, { excludeCards: editType === "income" });
    });

    const finish = () => { closeModal(); if (onDone) onDone(); else renderBatchQueue(); };
    modalBody.querySelector("#batchEditCancelBtn").addEventListener("click", finish);
    modalBody.querySelector("#batchEditSaveBtn").addEventListener("click", () => {
      const item = modalBody.querySelector("#batchEditItem").value.trim();
      const amount = parseFloat(modalBody.querySelector("#batchEditAmount").value);
      const paymentId = paymentSelectEl.value;
      const hint = modalBody.querySelector("#batchEditHint");
      if (!item) { hint.textContent = "請輸入項目"; return; }
      if (!amount || amount <= 0) { hint.textContent = "請輸入有效金額"; return; }

      draft.type = editType;
      draft.item = item;
      draft.amount = amount;
      draft.paymentId = paymentId;
      draft.category = (wasReimbursement && editType === "income")
        ? "代墊款收入"
        : (editType === "income" ? categorizeIncome(item, { skip: ["代墊款收入"] }) : categorize(item));
      if (!(editType === "income" && draft.category === "代墊款收入")) draft.reimburseFor = null;

      finish();
    });
  }

  // 確認視窗：使用者在佇列裡全部加完之後，點「確認新增全部」先整批看
  // 一次，有問題還能再點 ✎ 修改或 ✕ 移除，按下視窗裡的「確認新增全部」
  // 才真的一次記進 state、只發布這一次。
  function openBatchConfirmModal() {
    if (!batchQueue.length) return;
    modalBody.innerHTML = `
      <h3>確認新增這 ${batchQueue.length} 筆紀錄</h3>
      <p class="hint-text" style="margin:0 0 8px;">確認沒問題後才會真的記進去、同步到雲端；發現打錯可以點 ✎ 修改。</p>
      <ul class="plain-list modal-scroll-list" id="batchConfirmList"></ul>
      <div class="modal-actions">
        <button class="btn-cancel" id="batchConfirmBackBtn">返回繼續新增</button>
        <button class="btn-save" id="batchConfirmAllBtn">確認新增全部</button>
      </div>`;
    modalOverlay.classList.add("open");
    renderBatchConfirmList();

    modalBody.querySelector("#batchConfirmBackBtn").addEventListener("click", closeModal);
    modalBody.querySelector("#batchConfirmAllBtn").addEventListener("click", () => {
      commitBatchQueue();
      closeModal();
    });
  }

  function renderBatchConfirmList() {
    const list = modalBody.querySelector("#batchConfirmList");
    if (!list) return;
    list.innerHTML = batchQueue.map(d => `
      <li class="list-item">
        <span class="item-dot" style="background:${categoryColor(d.category, d.type)}"></span>
        <div class="item-main">
          <div class="item-title">${escapeHtml(d.item)}</div>
          <div class="item-sub">${escapeHtml(d.category)} · ${escapeHtml(paymentLabel(d.paymentId))}</div>
        </div>
        <div class="item-amount${d.type === "income" ? " income" : ""}">${d.type === "income" ? "+" : "-"}${money(d.amount)}</div>
        <button class="item-edit" data-edit-batch-confirm="${d._qid}" aria-label="編輯">✎</button>
        <button class="item-delete" data-del-batch-confirm="${d._qid}" aria-label="刪除">✕</button>
      </li>`).join("") || `<li class="empty-hint" style="display:block;">清單已經空了</li>`;

    list.querySelectorAll("[data-edit-batch-confirm]").forEach(btn => {
      btn.addEventListener("click", () => {
        const draft = batchQueue.find(d => d._qid === btn.getAttribute("data-edit-batch-confirm"));
        if (draft) openBatchEntryEditModal(draft, openBatchConfirmModal);
      });
    });
    list.querySelectorAll("[data-del-batch-confirm]").forEach(btn => {
      btn.addEventListener("click", () => {
        batchQueue = batchQueue.filter(d => d._qid !== btn.getAttribute("data-del-batch-confirm"));
        persistBatchQueue();
        if (!batchQueue.length) { closeModal(); renderBatchQueue(); return; }
        renderBatchConfirmList();
        renderBatchQueue();
      });
    });
  }

  // 真正把佇列裡的每一筆變成正式交易：日期統一用「確認當下」，逐筆
  // unshift（跟單筆新增時一樣，所以結清後最近加入的那筆會排在最上
  // 面）、逐筆套用帳戶增減，全部跑完只呼叫一次 saveState()——這一整批
  // 不管排了幾筆，雲端只會收到一次發布。
  function commitBatchQueue() {
    if (!batchQueue.length) return;
    const today = new Date().toISOString().slice(0, 10);
    batchQueue.forEach(d => {
      const tx = {
        id: uid(),
        type: d.type,
        date: today,
        item: d.item,
        amount: d.amount,
        category: d.category,
        paymentId: d.paymentId,
        reimburseFor: d.reimburseFor
      };
      state.transactions.unshift(tx);
      applyPaymentDelta(d.paymentId, d.amount, d.type === "expense" ? +1 : -1);
    });
    const count = batchQueue.length;
    batchQueue = [];
    renderBatchQueue();
    renderHome(); renderChart(); renderAccounts(); renderCards();
    saveState(state);
    showHint(`已一次新增 ${count} 筆紀錄 ✓`);
  }

  batchModeToggle.addEventListener("change", () => {
    if (!batchModeToggle.checked && batchQueue.length) {
      // 關掉多筆模式時清單裡還有東西：先維持勾選、強制跳出確認視窗，
      // 不要讓使用者沒注意到還有未確認的草稿就默默不見。
      batchModeToggle.checked = true;
      openBatchConfirmModal();
      return;
    }
    batchMode = batchModeToggle.checked;
    updateAddBtnLabel();
  });

  renderBatchQueue();

  function renderReimburseCategoryOptions() {
    reimburseCategorySelect.innerHTML = `<option value="">未指定</option>` +
      lifeExpenseCategories().map(c => `<option value="${escapeAttr(c.key)}">${escapeHtml(c.key)}</option>`).join("");
  }

  // 使用者自己手動點過這個勾選框之後，輸入框打字就不再自動幫他改
  // 勾選狀態了——不然打字過程中關鍵字判斷一變，剛手動勾的／取消的
  // 又被蓋回去，會讓人覺得「我明明勾了怎麼又跳掉」。切換支出/收入、
  // 或送出一筆之後才重置，讓下一筆重新從自動偵測開始。
  let reimburseManuallySet = false;
  reimburseCheck.addEventListener("change", () => {
    reimburseManuallySet = true;
    reimburseCategoryField.style.display = reimburseCheck.checked ? "" : "none";
    updateCategoryPreviewLabel();
  });

  let entryType = "expense"; // 'expense' | 'income'

  // 發布到雲端時會把當下整個畫面（含這個切換鈕目前反白在哪一顆）一起
  // 存起來；如果剛好是停在「收入」反白時存出去的，下次重新打開（甚至
  // 是別人打開同一個連結）畫面會停留在「收入」反白，但這個 entryType
  // 變數每次都是從 "expense" 重新開始，兩邊會對不起來——使用者看著
  // 畫面以為選的是收入，實際記下去的卻是支出，才會出現「選收入、按
  // 下去金額卻變成負的」這種情況。這裡主動把畫面同步回「支出」，
  // 不要相信存起來的畫面外觀，每次載入都強制從支出開始。
  typeToggle.querySelectorAll(".type-btn").forEach(b =>
    b.classList.toggle("active", b.getAttribute("data-type") === entryType)
  );
  updateAddBtnLabel();

  typeToggle.addEventListener("click", (e) => {
    const btn = e.target.closest(".type-btn");
    if (!btn) return;
    entryType = btn.getAttribute("data-type");
    typeToggle.querySelectorAll(".type-btn").forEach(b => b.classList.toggle("active", b === btn));
    // 切換支出/收入視為開始填一筆新的，代墊款勾選重新從自動偵測開始。
    reimburseManuallySet = false;
    reimburseCheck.checked = false;
    reimburseCategoryField.style.display = "none";

    if (entryType === "income") {
      itemLabelEl.textContent = "收入項目";
      itemInput.placeholder = "";
      paymentLabelEl.textContent = "存入帳戶";
    } else {
      itemLabelEl.textContent = "花費項目";
      itemInput.placeholder = "";
      paymentLabelEl.textContent = "支付方式";
    }
    updateAddBtnLabel();
    renderPaymentOptions(paymentSelect, { excludeCards: entryType === "income" });
    updateCategoryPreview();
  });

  // 只負責依照目前的勾選框狀態（不重新判斷關鍵字）更新分類預覽文字，
  // 使用者手動點勾選框時呼叫這個就好，不要整個 updateCategoryPreview()
  // 重跑一次，不然會把剛剛的手動勾選又蓋過去。
  function updateCategoryPreviewLabel() {
    const text = itemInput.value.trim();
    const isReimb = entryType === "income" && reimburseCheck.checked;
    const guess = isReimb
      ? "代墊款收入"
      : (entryType === "income" ? categorizeIncome(text, { skip: ["代墊款收入"] }) : categorize(text));
    if (isReimb) {
      catDot.style.background = categoryColor("代墊款收入", "income");
      catLabel.textContent = "代墊款收入";
      catLabel.style.color = "var(--text-primary)";
    } else if (guess) {
      catDot.style.background = categoryColor(guess, entryType);
      catLabel.textContent = `自動分類為「${guess}」`;
      catLabel.style.color = "var(--text-primary)";
    } else {
      catDot.style.background = "var(--text-faint)";
      catLabel.textContent = "輸入後將自動判斷分類";
      catLabel.style.color = "var(--text-secondary)";
    }
  }

  function updateCategoryPreview() {
    const text = itemInput.value.trim();
    // 代墊款收入只有收入才有意義。這個勾選框本身永遠讓使用者自己勾，
    // 不是只有偵測到關鍵字才讓你選——打字只是「幫忙預先勾好」，使用者
    // 一旦自己手動點過，就不再被打字蓋過去（見 reimburseManuallySet）。
    // 偵測邏輯直接沿用 categorizeIncome() 本身的關鍵字比對（含排除
    // 關鍵字），不另外維護第二套關鍵字清單。
    reimburseField.style.display = entryType === "income" ? "" : "none";
    if (entryType === "income" && !reimburseManuallySet) {
      const detected = categorizeIncome(text) === "代墊款收入";
      reimburseCheck.checked = detected;
      reimburseCategoryField.style.display = detected ? "" : "none";
    }
    updateCategoryPreviewLabel();
  }

  itemInput.addEventListener("input", updateCategoryPreview);
  renderReimburseCategoryOptions();

  addBtn.addEventListener("click", () => {
    const item = itemInput.value.trim();
    const amount = parseFloat(amountInput.value);
    const paymentId = paymentSelect.value;

    if (!item) { showHint(entryType === "income" ? "請輸入收入項目" : "請輸入花費項目"); return; }
    if (!amount || amount <= 0) { showHint("請輸入有效金額"); return; }

    const isReimbursement = entryType === "income" && reimburseCheck.checked;
    const category = isReimbursement ? "代墊款收入" : (entryType === "income" ? categorizeIncome(item, { skip: ["代墊款收入"] }) : categorize(item));
    const reimburseFor = isReimbursement ? (reimburseCategorySelect.value || null) : null;

    if (batchMode) {
      // 多筆模式：只加進本機的待確認清單，完全不動 state、也完全不
      // 發布——這樣連續記好幾筆的過程中，不會有任何一次發布/平台同步
      // 跑出來打斷正在輸入的下一筆。等使用者在確認視窗全部看過、按下
      // 「確認新增全部」才真的一次記進去、只發布這一次。
      batchQueue.push({ _qid: uid(), type: entryType, item, amount, category, paymentId, reimburseFor });
      renderBatchQueue();
      showHint(`已加入待確認清單「${item}」，目前共 ${batchQueue.length} 筆`);
    } else {
      const tx = {
        id: uid(),
        type: entryType,
        date: new Date().toISOString().slice(0, 10),
        item, amount, category, paymentId,
        reimburseFor
      };
      state.transactions.unshift(tx);
      // 支出：sign +1（帳戶減少／卡片未出帳增加）。收入：sign -1，剛好是同一個
      // 函式反過來的效果（帳戶增加），現金則兩種情況都不影響任何帳戶。
      applyPaymentDelta(paymentId, amount, entryType === "expense" ? +1 : -1);

      renderHome();
      renderChart();
      renderAccounts();
      renderCards();
      saveState(state);

      showHint(isReimbursement
        ? `已記錄「${item}」為代墊款收入${reimburseFor ? `，抵減「${reimburseFor}」` : "（尚未指定抵減分類）"} ✓`
        : `已記錄「${item}」，歸類於${category} ✓`);
    }

    itemInput.value = "";
    amountInput.value = "";
    catDot.style.background = "var(--text-faint)";
    catLabel.textContent = "輸入後將自動判斷分類";
    reimburseCheck.checked = false;
    reimburseCategoryField.style.display = "none";
    reimburseCategorySelect.value = "";
    reimburseManuallySet = false;
    // 新增完主動收起鍵盤：不然如果原本是從「金額」欄位按下鍵盤上的
    // 送出鍵觸發，欄位清空後 focus 還留在原地、鍵盤沒關，之後畫面
    // 重新排版（例如鍵盤自己決定要不要收起來）時機不固定，會有種
    // 「畫面自己跳走」的感覺。這裡直接、確定地收起鍵盤。
    itemInput.blur();
    amountInput.blur();
  });

  batchConfirmBtn.addEventListener("click", openBatchConfirmModal);

  function showHint(msg) {
    formHint.textContent = msg;
    clearTimeout(showHint._t);
    showHint._t = setTimeout(() => (formHint.textContent = ""), 2600);
  }

  function applyPaymentDelta(paymentId, amount, sign) {
    // sign +1 = 支出效果（帳戶／現金減少、卡片未出帳增加）；sign -1 =
    // 收入效果（帳戶／現金增加）或刪除一筆支出時的還原。
    if (paymentId === "cash") { state.cashBalance -= amount * sign; return; }
    const acc = state.accounts.find(a => a.id === paymentId);
    if (acc) { acc.balance -= amount * sign; return; }
    const card = state.cards.find(c => c.id === paymentId);
    if (card) { card.unbilled += amount * sign; }
  }

  // sign +1 = 執行轉帳（from 帳戶減少、to 帳戶增加）；sign -1 = 刪除轉帳紀錄時還原
  function applyTransfer(fromId, toId, amount, sign) {
    const fromAcc = state.accounts.find(a => a.id === fromId);
    const toAcc = state.accounts.find(a => a.id === toId);
    if (fromAcc) fromAcc.balance -= amount * sign;
    if (toAcc) toAcc.balance += amount * sign;
  }

  // 信用卡繳款：sign +1 = 執行繳款（付款帳戶／現金減少、該卡本期應繳金額
  // statementAmount 減少）；sign -1 = 刪除這筆繳款紀錄時還原。只還
  // 「本期應繳」，不動已刷卡未出帳（unbilled）的部分。
  function payCardBill(cardId, paymentId, amount, sign) {
    const card = state.cards.find(c => c.id === cardId);
    if (card) card.statementAmount -= amount * sign;
    if (paymentId === "cash") { state.cashBalance -= amount * sign; return; }
    const acc = state.accounts.find(a => a.id === paymentId);
    if (acc) acc.balance -= amount * sign;
  }

  function deleteTransaction(id) {
    const idx = state.transactions.findIndex(t => t.id === id);
    if (idx === -1) return;
    const tx = state.transactions[idx];
    if (tx.type === "transfer") {
      applyTransfer(tx.fromAccountId, tx.toAccountId, tx.amount, -1);
    } else if (tx.type === "cardpayment") {
      payCardBill(tx.cardId, tx.paymentId, tx.amount, -1);
    } else {
      applyPaymentDelta(tx.paymentId, tx.amount, tx.type === "income" ? +1 : -1);
    }
    // 如果這筆是從「週期性繳費清單」勾選繳款自動記下來的，刪掉它也要
    // 把那個待辦項目取消勾選，不然會變成錢已經還回來了、清單上卻還
    // 顯示「已繳」的不一致狀態。
    if (tx.recurringId) {
      const rec = state.recurring.find(r => r.id === tx.recurringId);
      if (rec) { rec.done = false; rec.lastTxId = null; }
      renderRecurring();
    }
    // 定期定額同理：從最近紀錄直接刪掉那筆自動記的交易，也要把定期
    // 定額項目的「已確認」狀態解除，不然會變成錢已經還回來、清單上
    // 卻還顯示「已確認」的不一致狀態。
    if (tx.dcaId) {
      const d = state.dca.find(x => x.id === tx.dcaId);
      if (d) { d.done = false; d.lastTxId = null; }
      renderDca();
    }
    // 應收款項同理：從最近紀錄直接刪掉那筆還款交易，也要把「別人欠我
    // 的錢」清單上對應項目的已收款狀態解除——一筆還款交易可能一次結清
    // 同一個人好幾筆應收款項（receivableIds 是陣列），舊版本只結清
    // 一筆時用的是單數的 receivableId，兩種都要認得。
    const receivableIds = tx.receivableIds || (tx.receivableId ? [tx.receivableId] : []);
    if (receivableIds.length) {
      receivableIds.forEach(id => {
        const rec = state.receivables.find(x => x.id === id);
        if (rec) { rec.done = false; rec.lastTxId = null; }
      });
      renderReceivables();
    }
    state.transactions.splice(idx, 1);
    renderHome(); renderChart(); renderAccounts(); renderCards(); renderWaterLevel();
    saveState(state);
  }

  // 所有刪除動作的防呆確認視窗：傳入要顯示的說明文字，以及按下「刪除」
  // 後真正執行的動作。取消或點背景都不會刪除任何東西。
  function confirmDelete(message, onConfirm) {
    modalBody.innerHTML = `
      <h3>確定要刪除嗎？</h3>
      <p class="confirm-message">${message}</p>
      <div class="modal-actions">
        <button class="btn-cancel" id="confirmCancelBtn">取消</button>
        <button class="btn-danger" id="confirmDeleteBtn">刪除</button>
      </div>`;
    modalOverlay.classList.add("open");
    modalBody.querySelector("#confirmCancelBtn").addEventListener("click", closeModal);
    modalBody.querySelector("#confirmDeleteBtn").addEventListener("click", () => {
      closeModal();
      onConfirm();
    });
  }

  // 編輯一筆既有的支出/收入紀錄：項目、金額、支付方式、日期，甚至
  // 類型（支出↔收入）都能直接改，不用刪掉重新輸入。轉帳跟信用卡繳款
  // 結構不一樣，不透過這裡編輯，維持原本只能刪除。
  // onAfterChange：存檔後要額外做的事——首頁自己的列表存檔時
  // renderHome() 已經會重畫，不用額外處理；歷史紀錄 modal 則是要
  // 整個重新開一次，列表才會跟著最新資料更新。
  function openTxEditModal(tx, onAfterChange) {
    let editType = tx.type;

    modalBody.innerHTML = `
      <h3>編輯紀錄</h3>
      <div class="type-toggle" id="txEditType">
        <button type="button" class="type-btn ${editType === "expense" ? "active" : ""}" data-type="expense">支出</button>
        <button type="button" class="type-btn ${editType === "income" ? "active" : ""}" data-type="income">收入</button>
      </div>
      <label class="field-label" id="txEditItemLabel">${editType === "income" ? "收入項目" : "花費項目"}</label>
      <input id="txEditItem" class="text-input" value="${escapeAttr(tx.item)}">
      <div class="row">
        <div class="field">
          <label class="field-label">金額</label>
          <input id="txEditAmount" class="text-input" type="number" min="0" value="${tx.amount}">
        </div>
        <div class="field">
          <label class="field-label" id="txEditPaymentLabel">${editType === "income" ? "存入帳戶" : "支付方式"}</label>
          <select id="txEditPayment" class="text-input"></select>
        </div>
      </div>
      <div id="txEditReimburseBlock" ${editType === "income" ? "" : 'style="display:none;"'}>
        <label class="checkbox-label">
          <input type="checkbox" id="txEditReimburseCheck" ${tx.category === "代墊款收入" ? "checked" : ""}>
          <span>這是代墊款收入</span>
        </label>
        <div id="txEditReimburseCategoryField" ${tx.category === "代墊款收入" ? "" : 'style="display:none;"'}>
          <label class="field-label">抵減哪個生活支出分類？</label>
          <select id="txEditReimburseCategory" class="text-input"></select>
        </div>
      </div>
      <label class="field-label">日期</label>
      <input id="txEditDate" class="text-input" type="date" value="${tx.date}">
      <p class="hint-text" id="txEditHint"></p>
      <div class="modal-actions">
        <button class="btn-cancel" id="txEditCancelBtn">取消</button>
        <button class="btn-save" id="txEditSaveBtn">儲存</button>
      </div>`;
    modalOverlay.classList.add("open");

    const paymentSelectEl = modalBody.querySelector("#txEditPayment");
    renderPaymentOptions(paymentSelectEl, { excludeCards: editType === "income" });
    paymentSelectEl.value = tx.paymentId;

    const reimburseBlock = modalBody.querySelector("#txEditReimburseBlock");
    const reimburseCheck = modalBody.querySelector("#txEditReimburseCheck");
    const reimburseCategoryField = modalBody.querySelector("#txEditReimburseCategoryField");
    const reimburseCategorySelectEl = modalBody.querySelector("#txEditReimburseCategory");
    reimburseCategorySelectEl.innerHTML = `<option value="">未指定</option>` +
      lifeExpenseCategories().map(c => `<option value="${escapeAttr(c.key)}">${escapeHtml(c.key)}</option>`).join("");
    reimburseCategorySelectEl.value = tx.reimburseFor || "";

    reimburseCheck.addEventListener("change", () => {
      reimburseCategoryField.style.display = reimburseCheck.checked ? "" : "none";
    });

    modalBody.querySelector("#txEditType").addEventListener("click", (e) => {
      const btn = e.target.closest(".type-btn");
      if (!btn) return;
      editType = btn.getAttribute("data-type");
      modalBody.querySelector("#txEditType").querySelectorAll(".type-btn").forEach(b => b.classList.toggle("active", b === btn));
      modalBody.querySelector("#txEditItemLabel").textContent = editType === "income" ? "收入項目" : "花費項目";
      modalBody.querySelector("#txEditPaymentLabel").textContent = editType === "income" ? "存入帳戶" : "支付方式";
      renderPaymentOptions(paymentSelectEl, { excludeCards: editType === "income" });
      reimburseBlock.style.display = editType === "income" ? "" : "none";
    });

    modalBody.querySelector("#txEditCancelBtn").addEventListener("click", closeModal);
    modalBody.querySelector("#txEditSaveBtn").addEventListener("click", () => {
      const item = modalBody.querySelector("#txEditItem").value.trim();
      const amount = parseFloat(modalBody.querySelector("#txEditAmount").value);
      const paymentId = paymentSelectEl.value;
      const date = modalBody.querySelector("#txEditDate").value;
      const hint = modalBody.querySelector("#txEditHint");
      if (!item) { hint.textContent = editType === "income" ? "請輸入收入項目" : "請輸入花費項目"; return; }
      if (!amount || amount <= 0) { hint.textContent = "請輸入有效金額"; return; }
      if (!date) { hint.textContent = "請選擇日期"; return; }

      // 先把這筆紀錄原本對帳戶/現金造成的影響還原，再用改好的內容
      // 重新套用一次——效果等於刪除後重新記一筆，只是不用使用者
      // 自己動手刪了重打。
      applyPaymentDelta(tx.paymentId, tx.amount, tx.type === "income" ? +1 : -1);

      const isReimbursement = editType === "income" && reimburseCheck.checked;
      const reimburseFor = isReimbursement ? (reimburseCategorySelectEl.value || null) : null;

      tx.type = editType;
      tx.item = item;
      tx.amount = amount;
      tx.paymentId = paymentId;
      tx.date = date;
      tx.reimburseFor = reimburseFor;
      tx.category = isReimbursement ? "代墊款收入" : (editType === "income" ? categorizeIncome(item, { skip: ["代墊款收入"] }) : categorize(item));

      applyPaymentDelta(paymentId, amount, editType === "expense" ? +1 : -1);

      closeModal();
      renderHome(); renderChart(); renderAccounts(); renderCards(); renderWaterLevel();
      saveState(state);
      if (onAfterChange) onAfterChange();
    });
  }

  // 完整歷史記帳紀錄：首頁「最近紀錄」只列出最新 8 筆，這裡列出全部，
  // 一樣可以直接編輯／刪除，不用為了修正打錯的一筆資料去翻匯出文字。
  function openHistoryModal() {
    modalBody.innerHTML = `
      <h3>歷史記帳紀錄</h3>
      <p class="hint-text" style="margin:0 0 8px;">共 ${state.transactions.length} 筆，點 ✎ 可以直接修改內容，不用刪掉重新輸入。</p>
      <ul class="plain-list modal-scroll-list" id="historyList">${state.transactions.map(txRowHtml).join("") || `<li class="empty-hint" style="display:block;">還沒有任何紀錄</li>`}</ul>
      <div class="modal-actions">
        <button class="btn-save" id="historyCloseBtn" style="flex:1;">關閉</button>
      </div>`;
    modalOverlay.classList.add("open");
    wireTxRowButtons(modalBody, openHistoryModal);
    modalBody.querySelector("#historyCloseBtn").addEventListener("click", closeModal);
  }

  /* ================= 既有「其他收入」裡可能的代墊款收入：確認/批次重新分類 =================
     「代墊款收入」分類是這次新增的。既有資料裡如果已經透過更早一版的
     關鍵字判斷標記過 isReimbursement（見 migrateState），上面已經直接
     接上新分類了；但也可能有一些舊的「其他收入」紀錄從來沒被標記過，
     文字卻看起來像代墊款（例如使用者當初就只是打「其他收入」，什麼都
     沒勾）。這裡絕不自動改這些舊資料，只找出來讓使用者自己確認、或
     一次全部套用／忽略——避免真正的其他收入被誤改。 */
  // 只用語意明確的關鍵字去找候選紀錄（不用「還款」「給款」這種模糊
  // 關鍵字，模糊字串誤判機率較高，留給使用者自己判斷就好，不主動列出）。
  const REIMBURSE_REVIEW_CANDIDATE_KEYWORDS = ["朋友還款", "同事還款", "家人還款", "代墊還款", "代墊款回收", "代墊款收入", "還我", "還錢"];
  function findReimburseReviewCandidates() {
    const dismissed = state.reimburseReviewDismissedIds || [];
    return state.transactions.filter(t =>
      t.type === "income" &&
      t.category !== "代墊款收入" &&
      !dismissed.includes(t.id) &&
      REIMBURSE_REVIEW_CANDIDATE_KEYWORDS.some(k => t.item.toLowerCase().includes(k.toLowerCase()))
    );
  }

  function openReimburseReviewModal() {
    const candidates = findReimburseReviewCandidates();
    modalBody.innerHTML = `
      <h3>可能的代墊款收入</h3>
      <p class="hint-text" style="margin:0 0 8px;">以下既有收入紀錄的項目文字包含代墊款常見關鍵字，但目前分類不是「代墊款收入」。套用只會改分類，不會動金額、日期或帳戶；忽略的紀錄之後不會再被列出來。</p>
      <ul class="plain-list modal-scroll-list" id="reimburseReviewList">${
        candidates.map(t => `
          <li class="list-item">
            <div class="item-main">
              <div class="item-title">${escapeHtml(t.item)}</div>
              <div class="item-sub">${t.date} · 目前分類：${escapeHtml(t.category)} · +${money(t.amount)}</div>
            </div>
            <button class="add-mini" data-apply-reimburse="${t.id}">改為代墊款收入</button>
            <button class="add-mini secondary" data-dismiss-reimburse="${t.id}">忽略</button>
          </li>`).join("") || `<li class="empty-hint" style="display:block;">目前沒有需要確認的紀錄</li>`
      }</ul>
      <div class="modal-actions">
        ${candidates.length ? `<button class="btn-save" id="reimburseReviewApplyAllBtn">全部改為代墊款收入</button>` : ""}
        <button class="btn-cancel" id="reimburseReviewCloseBtn" style="flex:1;">關閉</button>
      </div>`;
    modalOverlay.classList.add("open");

    modalBody.querySelectorAll("[data-apply-reimburse]").forEach(btn => {
      btn.addEventListener("click", () => {
        const t = state.transactions.find(x => x.id === btn.getAttribute("data-apply-reimburse"));
        if (t) t.category = "代墊款收入";
        renderHome(); renderChart();
        saveState(state);
        openReimburseReviewModal();
      });
    });
    modalBody.querySelectorAll("[data-dismiss-reimburse]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-dismiss-reimburse");
        if (!state.reimburseReviewDismissedIds.includes(id)) state.reimburseReviewDismissedIds.push(id);
        saveState(state);
        openReimburseReviewModal();
      });
    });
    if (candidates.length) {
      modalBody.querySelector("#reimburseReviewApplyAllBtn").addEventListener("click", () => {
        candidates.forEach(t => { t.category = "代墊款收入"; });
        renderHome(); renderChart();
        saveState(state);
        openReimburseReviewModal();
      });
    }
    modalBody.querySelector("#reimburseReviewCloseBtn").addEventListener("click", closeModal);
  }

  /* ================= 生活收支／投資收支／代墊款收入 統計邏輯 =================
     三種資金流動分開統計，彼此不重疊：
     - 生活收支：一般花費跟收入，排除「投資」「調整」「代墊款收入」
       分類（代墊款收入不是真正賺到的錢，是拿回自己先墊出去的）。
     - 投資收支：只看「投資」分類，流出＝投資支出、流入＝投資收入，
       只算資金進出金額，不追蹤持有部位或市值。
     - 「調整」維持原本的規則：影響帳戶餘額、出現在交易紀錄，但不計入
       任何一種收支統計、也不出現在圖表裡。
     三者都還是會正常影響帳戶餘額／現金流，只是不列入這些統計數字。 */
  function monthAllTxs(offset) {
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const y = target.getFullYear(), m = target.getMonth();
    return state.transactions.filter(t => {
      const d = new Date(t.date);
      return d.getFullYear() === y && d.getMonth() === m;
    });
  }

  // 一般生活支出的「原始」交易（未扣代墊款收入），不含投資／調整，
  // 其他分類也尊重使用者在「管理分類」裡對 countsTowardPL 的覆寫。
  function lifeExpenseTxs(offset) {
    return monthAllTxs(offset).filter(t =>
      (t.type || "expense") === "expense" &&
      !LIFE_EXCLUDED_CATEGORIES.includes(t.category) &&
      countsTowardPL(t.category, "expense")
    );
  }

  // 一般生活收入：不含投資／調整／代墊款收入（代墊款收入是拿回自己的
  // 錢，不是賺到的錢，不能讓收入報表虛增）。
  function lifeIncomeTxs(offset) {
    return monthAllTxs(offset).filter(t =>
      t.type === "income" &&
      !LIFE_EXCLUDED_CATEGORIES.includes(t.category) &&
      countsTowardPL(t.category, "income")
    );
  }

  // 代墊款收入交易（一定是收入，分類固定是「代墊款收入」）
  function reimbursementTxs(offset) {
    return monthAllTxs(offset).filter(t => t.type === "income" && t.category === "代墊款收入");
  }

  function investmentExpenseTxs(offset) {
    return monthAllTxs(offset).filter(t => (t.type || "expense") === "expense" && t.category === "投資");
  }
  function investmentIncomeTxs(offset) {
    return monthAllTxs(offset).filter(t => t.type === "income" && t.category === "投資");
  }

  // 本月生活收支的完整統計：原始支出／代墊款收入／扣除代墊款收入後
  // 的「個人實際」支出（總額用簡單減法，分類別圖表金額另外逐類別
  // 相減、最低顯示 0，細節見下面 renderChart 的註解）。
  function computeLifeStats(offset) {
    const expenseTxs = lifeExpenseTxs(offset);
    const incomeTxs = lifeIncomeTxs(offset);
    const reimbTxs = reimbursementTxs(offset);

    const rawByCategory = categoryTotals(expenseTxs);
    const rawTotal = expenseTxs.reduce((s, t) => s + t.amount, 0);

    const reimburseByCategory = {};
    let reimburseUnassigned = 0;
    reimbTxs.forEach(t => {
      if (t.reimburseFor) {
        reimburseByCategory[t.reimburseFor] = (reimburseByCategory[t.reimburseFor] || 0) + t.amount;
      } else {
        reimburseUnassigned += t.amount;
      }
    });
    const reimburseTotal = reimbTxs.reduce((s, t) => s + t.amount, 0);

    // 每個分類的「實際支出」= 原始支出 - 指定抵減這個分類的代墊款收入，
    // 最低顯示 0（不在圖表裡出現負數支出）；如果某個分類被扣到低於 0，
    // 或代墊款收入指定的分類這個月根本沒有原始支出，都記下來，渲染時
    // 另外標示「資料可能有未配對或錯誤的代墊款紀錄」，不要默默吃掉。
    const netByCategory = {};
    const mismatchedCategories = [];
    Object.keys(rawByCategory).forEach(cat => {
      const net = rawByCategory[cat] - (reimburseByCategory[cat] || 0);
      if (net < 0) mismatchedCategories.push(cat);
      netByCategory[cat] = Math.max(0, net);
    });
    Object.keys(reimburseByCategory).forEach(cat => {
      if (!(cat in netByCategory)) {
        netByCategory[cat] = 0;
        mismatchedCategories.push(cat);
      }
    });

    const incomeTotal = incomeTxs.reduce((s, t) => s + t.amount, 0);
    // 本月生活收支摘要用的「個人實際生活支出」：原始生活支出總額 - 代墊
    // 款回收總額（含未指定分類的），單純一條減法，對應使用者描述的
    // 「生活結餘只減少 500」這種整體層級的計算。
    const netExpenseTotal = Math.max(0, rawTotal - reimburseTotal);

    return {
      incomeTotal,
      rawByCategory, rawTotal,
      reimburseByCategory, reimburseUnassigned, reimburseTotal,
      netByCategory, netExpenseTotal,
      mismatchedCategories,
      balance: incomeTotal - netExpenseTotal
    };
  }

  function computeInvestmentStats(offset) {
    const outflow = investmentExpenseTxs(offset).reduce((s, t) => s + t.amount, 0);
    const inflow = investmentIncomeTxs(offset).reduce((s, t) => s + t.amount, 0);
    return { outflow, inflow, net: inflow - outflow };
  }

  function renderHome() {
    const life = computeLifeStats(0);
    document.getElementById("monthTotal").textContent = money(life.netExpenseTotal);
    document.getElementById("monthIncome").textContent = money(life.incomeTotal);
    document.getElementById("lifeBalance").textContent = money(life.balance);

    const breakdownHint = document.getElementById("lifeExpenseBreakdownHint");
    if (life.reimburseTotal > 0) {
      breakdownHint.textContent = `原始生活支出 ${money(life.rawTotal)} · 代墊款收入 ${money(life.reimburseTotal)}${life.reimburseUnassigned > 0 ? `（其中 ${money(life.reimburseUnassigned)} 尚未指定抵減分類，可到「歷史記帳紀錄」補選）` : ""}`;
    } else {
      breakdownHint.textContent = "";
    }

    // 投資流出/流入/淨流量只在「圖表」分頁的「本月投資資金流向」卡片
    // 顯示（chartInvestOutflow/chartInvestInflow/chartInvestNet，見
    // renderChart()），首頁不重複顯示同一組數字。

    const accTotal = state.accounts.reduce((s, a) => s + a.balance, 0) + state.cashBalance;
    document.getElementById("totalBalance").textContent = money(accTotal);

    renderPaymentOptions(paymentSelect, { excludeCards: entryType === "income" });

    const list = document.getElementById("recentList");
    const empty = document.getElementById("recentEmpty");
    const recent = state.transactions.slice(0, 8);
    empty.style.display = recent.length ? "none" : "block";
    list.innerHTML = recent.map(txRowHtml).join("");
    wireTxRowButtons(list);
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
  }

  // 一筆交易紀錄的列表項目 HTML，首頁「最近紀錄」跟「歷史記帳紀錄」
  // 共用同一份，不用維護兩份幾乎一樣的樣板。轉帳／信用卡繳款結構跟
  // 一般支出/收入不一樣，只能刪除；一般支出/收入多一個「編輯」按鈕，
  // 不用刪掉重新輸入就能直接修改金額、項目、支付方式，甚至改成
  // 支出/收入互相修正打錯的類型。
  function txRowHtml(t) {
    if (t.type === "transfer") {
      return `
        <li class="list-item">
          <span class="item-dot" style="background:var(--c-adjust)"></span>
          <div class="item-main">
            <div class="item-title">${escapeHtml(t.item)}</div>
            <div class="item-sub">${t.date} · 從 ${paymentLabel(t.fromAccountId)} 轉到 ${paymentLabel(t.toAccountId)}</div>
          </div>
          <div class="item-amount">⇄ ${money(t.amount)}</div>
          <button class="item-delete" data-del="${t.id}" aria-label="刪除">✕</button>
        </li>`;
    }
    if (t.type === "cardpayment") {
      const card = state.cards.find(c => c.id === t.cardId);
      const cardName = card ? card.name : "未知信用卡";
      return `
        <li class="list-item">
          <span class="item-dot" style="background:var(--c-adjust)"></span>
          <div class="item-main">
            <div class="item-title">${escapeHtml(cardName)} 繳款</div>
            <div class="item-sub">${t.date} · 用 ${paymentLabel(t.paymentId)} 支付</div>
          </div>
          <div class="item-amount">💳 ${money(t.amount)}</div>
          <button class="item-delete" data-del="${t.id}" aria-label="刪除">✕</button>
        </li>`;
    }
    const color = categoryColor(t.category, t.type);
    const isIncome = t.type === "income";
    // 代墊款收入不是真正的收入，子標題多標示抵減到哪個分類，不要讓它
    // 看起來跟一般收入一樣，才不會被誤會成賺到的錢。
    const isReimb = t.type === "income" && t.category === "代墊款收入";
    const subLine = isReimb
      ? `${t.date} · 代墊款收入${t.reimburseFor ? `→ 抵減「${t.reimburseFor}」` : "（未指定抵減分類）"} · ${paymentLabel(t.paymentId)}`
      : `${t.date} · ${t.category} · ${paymentLabel(t.paymentId)}`;
    return `
      <li class="list-item">
        <span class="item-dot" style="background:${color}"></span>
        <div class="item-main">
          <div class="item-title">${escapeHtml(t.item)}</div>
          <div class="item-sub">${subLine}</div>
        </div>
        <div class="item-amount${isIncome ? " income" : ""}">${isIncome ? "+" : "-"}${money(t.amount)}</div>
        <button class="item-edit" data-edit="${t.id}" aria-label="編輯">✎</button>
        <button class="item-delete" data-del="${t.id}" aria-label="刪除">✕</button>
      </li>`;
  }

  // 幫傳進來的容器（首頁最近紀錄的 <ul>，或歷史紀錄 modal 裡的 <ul>）
  // 裡所有 txRowHtml() 產生出來的編輯／刪除按鈕掛上事件。onAfterChange
  // 讓呼叫端決定存檔後要怎麼重新整理畫面（首頁是重畫自己，歷史紀錄
  // modal 則是整個重新開一次，列表才會跟著最新資料更新）。
  function wireTxRowButtons(container, onAfterChange) {
    container.querySelectorAll("[data-del]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-del");
        const tx = state.transactions.find(t => t.id === id);
        if (!tx) return;
        const desc = tx.type === "transfer"
          ? `「${escapeHtml(tx.item)}」⇄ ${money(tx.amount)} 這筆轉帳紀錄刪除後無法復原，兩個帳戶的餘額會各自還原。`
          : tx.type === "cardpayment"
          ? `這筆信用卡繳款紀錄（💳 ${money(tx.amount)}）刪除後無法復原，支付帳戶的餘額跟信用卡的本期應繳金額都會還原。`
          : `「${escapeHtml(tx.item)}」${tx.type === "income" ? "+" : "-"}${money(tx.amount)} 這筆紀錄刪除後無法復原。`;
        confirmDelete(desc, () => {
          deleteTransaction(id);
          if (onAfterChange) onAfterChange();
        });
      });
    });
    container.querySelectorAll("[data-edit]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-edit");
        const tx = state.transactions.find(t => t.id === id);
        if (tx) openTxEditModal(tx, onAfterChange);
      });
    });
  }

  /* ================= 圖表（支出／收入各一個圓餅圖，共用同一個月份） ================= */
  let chartMonthOffset = 0;

  document.getElementById("prevMonth").addEventListener("click", () => { chartMonthOffset--; renderChart(); });
  document.getElementById("nextMonth").addEventListener("click", () => {
    if (chartMonthOffset < 0) chartMonthOffset++;
    renderChart();
  });

  // 共用的甜甜圈圖繪製邏輯：傳入要更新的 DOM id 跟資料，支出／收入圖表都靠它畫
  function renderDonutChart({ svgId, totalId, legendId, emptyId, entries, type }) {
    const svg = document.getElementById(svgId);
    const legend = document.getElementById(legendId);
    const emptyEl = document.getElementById(emptyId);
    const total = entries.reduce((s, e) => s + e.value, 0);
    document.getElementById(totalId).textContent = money(total);

    if (!total) {
      svg.innerHTML = `<circle cx="100" cy="100" r="80" fill="none" stroke="#E2D9CC" stroke-width="26"/>`;
      legend.innerHTML = "";
      emptyEl.style.display = "block";
      return;
    }
    emptyEl.style.display = "none";

    const r = 80, cx = 100, cy = 100, circumference = 2 * Math.PI * r;
    let offset = 0;
    const rootStyles = getComputedStyle(document.documentElement);
    const resolveColor = (c) => c.startsWith("var(") ? rootStyles.getPropertyValue(c.slice(4, -1)).trim() : c;

    const sorted = entries.filter(e => e.value > 0).sort((a, b) => b.value - a.value);

    svg.innerHTML = sorted.map(e => {
      const frac = e.value / total;
      const len = frac * circumference;
      const circle = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none"
        stroke="${resolveColor(e.color)}" stroke-width="26"
        stroke-dasharray="${len} ${circumference - len}"
        stroke-dashoffset="${-offset}" />`;
      offset += len;
      return circle;
    }).join("");

    // 每一列都可以點進去看這個分類這個月的明細（哪一天花在什麼上面），
    // 用 data-cat/data-type 記住是圖表哪一格被點的，交給
    // openCategoryDetailModal 依照目前月份份重新查一次交易。
    legend.innerHTML = sorted.map(e => `
      <li class="legend-clickable" data-cat="${escapeAttr(e.key)}" data-type="${type}">
        <span class="item-dot" style="background:${e.color}"></span>
        <span class="legend-name">${e.key}</span>
        <span class="legend-percent">${Math.round((e.value / total) * 100)}%</span>
        <span class="legend-amount">${money(e.value)}</span>
        <span class="legend-arrow">›</span>
      </li>`).join("");

    legend.querySelectorAll("[data-cat]").forEach(li => {
      li.addEventListener("click", () => {
        openCategoryDetailModal(li.getAttribute("data-cat"), li.getAttribute("data-type"));
      });
    });
  }

  // 點圓餅圖圖例某一格分類，彈出這個月（圖表目前翻到的那個月）這個
  // 分類底下所有紀錄的明細，例如點「吃飯」就能看到 8/23 吃了什麼、
  // 8/24 又吃了什麼，純瀏覽用，不能在這裡編輯或刪除。
  function openCategoryDetailModal(key, type) {
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth() + chartMonthOffset, 1);
    const monthLabel = `${target.getFullYear()} 年 ${target.getMonth() + 1} 月`;
    const isIncome = type === "income";

    // 圖表只會顯示生活分類（投資／調整／代墊款收入已經分開統計、不會
    // 出現在這份圖例裡），所以這裡固定從生活支出/生活收入的交易裡找，
    // 不用額外再判斷排除。
    const txs = (isIncome ? lifeIncomeTxs(chartMonthOffset) : lifeExpenseTxs(chartMonthOffset))
      .filter(t => t.category === key)
      .slice()
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const total = txs.reduce((s, t) => s + t.amount, 0);

    // 支出分類如果剛好有代墊款收入指定抵減它，在清單上方多顯示一行
    // 「原始支出／代墊款收入／實際支出」的對照，原始交易本身完全不動。
    let breakdownHtml = "";
    if (!isIncome) {
      const life = computeLifeStats(chartMonthOffset);
      const reimb = life.reimburseByCategory[key] || 0;
      if (reimb > 0) {
        const net = life.netByCategory[key] || 0;
        breakdownHtml = `<p class="hint-text" style="margin:0 0 8px;">原始支出 ${money(total)} － 代墊款收入 ${money(reimb)} ＝ 實際支出 ${money(net)}${life.mismatchedCategories.includes(key) ? "（代墊款收入金額超過原始支出，可能有紀錄沒配對好）" : ""}</p>`;
      }
    }

    const rows = txs.map(t => `
      <li class="list-item">
        <div class="item-main">
          <div class="item-title">${escapeHtml(t.item)}</div>
          <div class="item-sub">${t.date} · ${paymentLabel(t.paymentId)}</div>
        </div>
        <div class="item-amount${isIncome ? " income" : ""}">${isIncome ? "+" : "-"}${money(t.amount)}</div>
      </li>`).join("");

    modalBody.innerHTML = `
      <h3>${monthLabel} · ${escapeHtml(key)}</h3>
      ${breakdownHtml}
      <p class="hint-text" style="margin:0 0 8px;">共 ${txs.length} 筆，合計 ${money(total)}</p>
      <ul class="plain-list modal-scroll-list">${rows || `<li class="empty-hint" style="display:block;">這個月「${escapeHtml(key)}」還沒有紀錄</li>`}</ul>
      <div class="modal-actions">
        <button class="btn-save" id="catDetailCloseBtn" style="flex:1;">關閉</button>
      </div>`;
    modalOverlay.classList.add("open");
    modalBody.querySelector("#catDetailCloseBtn").addEventListener("click", closeModal);
  }

  function categoryTotals(transactions) {
    const totals = {};
    transactions.forEach(t => { totals[t.category] = (totals[t.category] || 0) + t.amount; });
    return totals;
  }

  function renderChart() {
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth() + chartMonthOffset, 1);
    document.getElementById("chartMonthLabel").textContent =
      `${target.getFullYear()} 年 ${target.getMonth() + 1} 月`;

    // 「這個月花去哪了」只看一般生活支出：投資／調整本來就不在
    // lifeExpenseTxs() 裡，這裡再用 netByCategory（扣掉代墊款收入、
    // 最低 0）取代原始金額，圖表顯示的才是個人實際負擔。
    const life = computeLifeStats(chartMonthOffset);
    renderDonutChart({
      svgId: "donutChart", totalId: "donutTotal", legendId: "chartLegend", emptyId: "chartEmpty", type: "expense",
      entries: lifeExpenseCategories().map(c => ({ key: c.key, color: c.color, value: life.netByCategory[c.key] || 0 }))
    });

    const reimburseWarning = document.getElementById("reimburseWarningChart");
    if (life.reimburseUnassigned > 0 || life.mismatchedCategories.length) {
      const parts = [];
      if (life.reimburseUnassigned > 0) parts.push(`有 ${money(life.reimburseUnassigned)} 代墊款收入尚未指定抵減分類，已從生活支出總額扣除，但不會動到任何一個分類的圖表金額，記得到「歷史記帳紀錄」補選`);
      if (life.mismatchedCategories.length) parts.push(`「${life.mismatchedCategories.join("、")}」的代墊款收入金額超過原始支出，圖表金額已顯示為 0，可能有紀錄沒配對好，建議檢查`);
      reimburseWarning.textContent = "⚠ " + parts.join("；");
      reimburseWarning.style.display = "";
    } else {
      reimburseWarning.style.display = "none";
    }

    const investChart = computeInvestmentStats(chartMonthOffset);
    document.getElementById("chartInvestOutflow").textContent = money(investChart.outflow);
    document.getElementById("chartInvestInflow").textContent = money(investChart.inflow);
    document.getElementById("chartInvestNet").textContent = money(investChart.net);

    // 收入圖也排除投資／調整／代墊款收入——投資賣出/贖回算進上面獨立
    // 的「本月投資資金流向」，代墊款收入不是真正的收入，兩者都不該
    // 出現在這張「這個月收入從哪來」的圖裡，跟生活支出那張的排除邏輯
    // 一致。
    const incomeCategories = allIncomeCategories().filter(c => !LIFE_EXCLUDED_CATEGORIES.includes(c.key));
    const incomeTotals = categoryTotals(lifeIncomeTxs(chartMonthOffset));
    renderDonutChart({
      svgId: "donutChartIncome", totalId: "donutTotalIncome", legendId: "chartLegendIncome", emptyId: "chartEmptyIncome", type: "income",
      entries: incomeCategories.map(c => ({ key: c.key, color: c.color, value: incomeTotals[c.key] || 0 }))
    });
  }

  /* ================= 帳戶 ================= */
  function renderAccounts() {
    const list = document.getElementById("accountList");
    // 現金固定釘在最上面，且不能刪除（不是「新增」出來的帳戶，是內建
    // 的一個付款方式，只是現在多了可以查看／調整的餘額）；只給編輯按鈕。
    const cashRow = `
      <li class="list-item">
        <span class="item-dot" style="background:var(--c-fuel)"></span>
        <div class="item-main">
          <div class="item-title">現金</div>
          <div class="item-sub">隨身現金</div>
        </div>
        <div class="item-amount">${money(state.cashBalance)}</div>
        <button class="item-edit" id="editCashBtn" aria-label="調整餘額">✎</button>
      </li>`;

    list.innerHTML = cashRow + state.accounts.map(a => `
      <li class="list-item">
        <span class="item-dot" style="background:var(--c-fun)"></span>
        <div class="item-main">
          <div class="item-title">${escapeHtml(a.name)}</div>
          <div class="item-sub">銀行帳戶</div>
        </div>
        <div class="item-amount">${money(a.balance)}</div>
        <button class="item-edit" data-edit-acc="${a.id}" aria-label="調整餘額">✎</button>
        <button class="item-delete" data-del-acc="${a.id}" aria-label="刪除">✕</button>
      </li>`).join("");

    document.getElementById("editCashBtn").addEventListener("click", () => {
      openBalanceAdjustModal("cash", "現金", state.cashBalance);
    });

    list.querySelectorAll("[data-edit-acc]").forEach(btn => {
      btn.addEventListener("click", () => {
        const acc = state.accounts.find(a => a.id === btn.getAttribute("data-edit-acc"));
        if (acc) openBalanceAdjustModal(acc.id, acc.name, acc.balance);
      });
    });

    list.querySelectorAll("[data-del-acc]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-del-acc");
        const acc = state.accounts.find(a => a.id === id);
        if (!acc) return;
        confirmDelete(`帳戶「${escapeHtml(acc.name)}」（餘額 ${money(acc.balance)}）刪除後無法復原，過去用這個帳戶記的紀錄不會被刪除，但會顯示為未知帳戶。`, () => {
          state.accounts = state.accounts.filter(a => a.id !== id);
          renderAccounts(); renderHome(); renderWaterLevel();
          saveState(state);
        });
      });
    });

    document.getElementById("accountsTotal").textContent =
      money(state.accounts.reduce((s, a) => s + a.balance, 0) + state.cashBalance);
  }

  // 帳戶餘額手動校正（現金／銀行帳戶共用）：使用者直接輸入「新的餘額」，
  // 系統自動算出差額，用既有的「調整」分類記一筆支出或收入——跟使用者
  // 自己在首頁手動打「調整」文字記的是同一個分類、同一套資料結構
  // （countsTowardPL 本來就是 false，不會列入收支統計/損益，不需要額外
  // 處理），不另外建立新的交易類型。
  function openBalanceAdjustModal(paymentId, label, currentBalance) {
    modalBody.innerHTML = `
      <h3>調整餘額</h3>
      <p class="hint-text" style="margin:0 0 8px;">${escapeHtml(label)}目前餘額 ${money(currentBalance)}</p>
      <label class="field-label">新的餘額</label>
      <input id="balanceAdjustInput" class="text-input" type="number" value="${currentBalance}">
      <p class="hint-text" id="balanceAdjustHint"></p>
      <div class="modal-actions">
        <button class="btn-cancel" id="balanceAdjustCancelBtn">取消</button>
        <button class="btn-save" id="balanceAdjustBtn">調整餘額</button>
      </div>`;
    modalOverlay.classList.add("open");

    modalBody.querySelector("#balanceAdjustCancelBtn").addEventListener("click", closeModal);
    modalBody.querySelector("#balanceAdjustBtn").addEventListener("click", () => {
      const input = modalBody.querySelector("#balanceAdjustInput");
      const hint = modalBody.querySelector("#balanceAdjustHint");
      const newBalance = parseFloat(input.value);
      if (isNaN(newBalance)) { hint.textContent = "請輸入有效金額"; return; }

      const diff = Math.round((newBalance - currentBalance) * 100) / 100;
      if (diff === 0) { hint.textContent = "餘額未變更"; return; }

      openBalanceAdjustConfirm(paymentId, label, currentBalance, newBalance, diff);
    });
  }

  // 調整前再跳一次確認視窗，列出目前餘額／調整後餘額／調整金額，
  // 確認後才真的記那筆「調整」紀錄，取消就直接關掉、什麼都不會發生。
  function openBalanceAdjustConfirm(paymentId, label, currentBalance, newBalance, diff) {
    const sign = diff > 0 ? "+" : "-";
    modalBody.innerHTML = `
      <h3>確認調整餘額</h3>
      <p class="confirm-message">
        ${escapeHtml(label)}<br>
        目前餘額：${money(currentBalance)}<br>
        調整後餘額：${money(newBalance)}<br>
        調整金額：${sign}${money(Math.abs(diff))}
      </p>
      <div class="modal-actions">
        <button class="btn-cancel" id="balanceAdjustConfirmCancelBtn">取消</button>
        <button class="btn-save" id="balanceAdjustConfirmBtn">確認</button>
      </div>`;
    modalOverlay.classList.add("open");

    modalBody.querySelector("#balanceAdjustConfirmCancelBtn").addEventListener("click", closeModal);
    modalBody.querySelector("#balanceAdjustConfirmBtn").addEventListener("click", () => {
      const amount = Math.abs(diff);
      const type = diff > 0 ? "income" : "expense";
      const tx = {
        id: uid(),
        type,
        date: new Date().toISOString().slice(0, 10),
        item: "帳戶餘額調整",
        amount,
        category: "調整",
        paymentId
      };
      state.transactions.unshift(tx);
      applyPaymentDelta(paymentId, amount, type === "expense" ? +1 : -1);

      closeModal();
      renderHome(); renderChart(); renderAccounts(); renderWaterLevel();
      saveState(state);
    });
  }

  document.getElementById("addAccountBtn").addEventListener("click", () => {
    openModal({
      title: "新增銀行帳戶",
      fields: [
        { key: "name", label: "帳戶名稱", type: "text", placeholder: "" },
        { key: "balance", label: "目前餘額", type: "number", placeholder: "" }
      ],
      onSave: (v) => {
        if (!v.name) return;
        state.accounts.push({ id: uid(), name: v.name, balance: parseFloat(v.balance) || 0 });
        renderAccounts(); renderHome();
      }
    });
  });

  /* ================= 帳戶互轉 =================
     只在自己的銀行帳戶之間搬錢，不算支出也不算收入，所以不會影響
     本月支出/收入統計或圓餅圖；有紀錄在「最近紀錄」裡方便回頭查。 */
  document.getElementById("transferBtn").addEventListener("click", openTransferModal);

  function openTransferModal() {
    if (state.accounts.length < 2) {
      modalBody.innerHTML = `
        <h3>帳戶互轉</h3>
        <p class="confirm-message">要先有兩個以上的銀行帳戶才能互轉，先去新增一個帳戶吧。</p>
        <div class="modal-actions">
          <button class="btn-save" id="transferOkBtn" style="flex:1;">好</button>
        </div>`;
      modalOverlay.classList.add("open");
      modalBody.querySelector("#transferOkBtn").addEventListener("click", closeModal);
      return;
    }

    const accountOptions = state.accounts.map(a => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join("");
    modalBody.innerHTML = `
      <h3>帳戶互轉</h3>
      <label class="field-label">從</label>
      <select id="transferFrom" class="text-input">${accountOptions}</select>
      <label class="field-label">轉到</label>
      <select id="transferTo" class="text-input">${accountOptions}</select>
      <label class="field-label">金額</label>
      <input id="transferAmount" class="text-input" type="number" min="0" placeholder="">
      <label class="field-label">備註</label>
      <input id="transferNote" class="text-input" placeholder="">
      <p class="hint-text" id="transferHint"></p>
      <div class="modal-actions">
        <button class="btn-cancel" id="transferCancelBtn">取消</button>
        <button class="btn-save" id="transferSaveBtn">轉帳</button>
      </div>`;
    modalOverlay.classList.add("open");

    const fromSel = modalBody.querySelector("#transferFrom");
    const toSel = modalBody.querySelector("#transferTo");
    toSel.selectedIndex = 1; // 預設「到」跟「從」不是同一個帳戶

    modalBody.querySelector("#transferCancelBtn").addEventListener("click", closeModal);
    modalBody.querySelector("#transferSaveBtn").addEventListener("click", () => {
      const fromId = fromSel.value;
      const toId = toSel.value;
      const amount = parseFloat(modalBody.querySelector("#transferAmount").value);
      const hint = modalBody.querySelector("#transferHint");

      if (fromId === toId) { hint.textContent = "「從」跟「轉到」不能是同一個帳戶"; return; }
      if (!amount || amount <= 0) { hint.textContent = "請輸入有效金額"; return; }

      const fromAcc = state.accounts.find(a => a.id === fromId);
      const toAcc = state.accounts.find(a => a.id === toId);
      const note = modalBody.querySelector("#transferNote").value.trim();

      state.transactions.unshift({
        id: uid(),
        type: "transfer",
        date: new Date().toISOString().slice(0, 10),
        item: note || `${fromAcc.name} → ${toAcc.name}`,
        amount,
        fromAccountId: fromId,
        toAccountId: toId
      });
      applyTransfer(fromId, toId, amount, +1);

      closeModal();
      renderAccounts(); renderHome();
      saveState(state);
    });
  }

  /* ================= 匯出記帳紀錄（純文字）／清理記帳項目 =================
     把支出/收入/信用卡繳款紀錄依月份整理成一段純文字（逐筆明細 + 月
     支出/收入分佈百分比，百分比的分類範圍跟算法都跟「圖表」頁一致，
     一樣只算計入損益的分類；信用卡繳款本身不是一個分類，不會列入
     百分比計算，但一樣會出現在逐筆明細裡），最後加上一段「目前帳戶
     總覽」的即時快照，給使用者自己複製貼到別的地方保存。
     「清理記帳項目」會把支出/收入/信用卡繳款這三種紀錄都清空——轉帳
     不算日常花費，繼續保留。帳戶/信用卡/現金餘額本來就是各自獨立
     累計的數字，不是即時從交易紀錄加總出來的，所以清掉這些舊紀錄
     完全不影響這些餘額、也不影響待辦清單跟分類設定。 */
  function categoryDistributionLine(txs) {
    if (!txs.length) return "";
    const totals = categoryTotals(txs);
    const total = txs.reduce((s, t) => s + t.amount, 0);
    return Object.keys(totals)
      .map(k => ({ key: k, value: totals[k] }))
      .sort((a, b) => b.value - a.value)
      .map(e => `${e.key}${Math.round((e.value / total) * 100)}%`)
      .join("、");
  }

  // 逐筆明細每一行的格式：日期 [分類：]項目：±金額元：付款方式。
  // 信用卡繳款沒有分類，中括號那段就省略；付款方式一律用
  // paymentLabel()，跟「最近紀錄」列表顯示的名稱一致。
  function formatExportLine(t) {
    const d = new Date(t.date);
    const sign = t.type === "income" ? "+" : "-";
    const categoryPart = t.category ? `${t.category}：` : "";
    return `${d.getMonth() + 1}/${d.getDate()} ${categoryPart}${t.item}：${sign}${fmt.format(Math.round(t.amount))}元：${paymentLabel(t.paymentId)}`;
  }

  function buildExportText() {
    // 依「年-月」把支出/收入/信用卡繳款紀錄分組；轉帳不算日常加減，
    // 不放進匯出的文字裡。
    const groups = {};
    state.transactions.forEach(t => {
      const type = t.type || "expense";
      if (type !== "expense" && type !== "income" && type !== "cardpayment") return;
      const d = new Date(t.date);
      const key = `${d.getFullYear()}-${d.getMonth() + 1}`;
      if (!groups[key]) groups[key] = { y: d.getFullYear(), m: d.getMonth() + 1, txs: [] };
      groups[key].txs.push(t);
    });

    const monthKeys = Object.keys(groups).sort((a, b) => {
      const ga = groups[a], gb = groups[b];
      return ga.y - gb.y || ga.m - gb.m;
    });

    const lines = [];
    monthKeys.forEach(key => {
      const g = groups[key];
      const txs = g.txs.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

      lines.push(`「${g.y}/${g.m}記帳明細」`);
      txs.forEach(t => lines.push(formatExportLine(t)));
      lines.push("");

      // 支出/收入分佈的百分比只看真正的支出/收入分類（信用卡繳款不是
      // 分類，不列入），算法、篩選跟「圖表」頁完全一致。
      const expenseTxs = txs.filter(t => (t.type || "expense") === "expense" && countsTowardPL(t.category, "expense"));
      lines.push(`「${g.m}月支出分佈」`);
      lines.push(categoryDistributionLine(expenseTxs) || "（本月無計入統計的支出）");
      lines.push("");

      const incomeTxs = txs.filter(t => t.type === "income" && countsTowardPL(t.category, "income"));
      lines.push(`「${g.m}月收入分佈」`);
      lines.push(categoryDistributionLine(incomeTxs) || "（本月無計入統計的收入）");
      lines.push("");
    });

    // 最後加一段「現在帳戶總覽」的即時快照，跟上面逐月的歷史明細不同，
    // 這段永遠是「匯出當下」的最新餘額，方便對照這份紀錄結算到哪裡。
    lines.push("「截至目前帳戶總覽」");
    const total = state.accounts.reduce((s, a) => s + a.balance, 0) + state.cashBalance;
    lines.push(`總餘額：${fmt.format(Math.round(total))}元`);
    const breakdown = [{ name: "現金", balance: state.cashBalance }]
      .concat(state.accounts.map(a => ({ name: a.name, balance: a.balance })))
      .map(a => `${a.name}：${fmt.format(Math.round(a.balance))}元`)
      .join("、");
    lines.push(breakdown);

    return lines.join("\n").trim() + "\n";
  }

  document.getElementById("historyBtn").addEventListener("click", openHistoryModal);
  document.getElementById("reimburseReviewBtn").addEventListener("click", openReimburseReviewModal);
  document.getElementById("exportBtn").addEventListener("click", openExportModal);

  function openExportModal() {
    const text = buildExportText();
    const hasHistory = state.transactions.some(t => {
      const type = t.type || "expense";
      return type === "expense" || type === "income" || type === "cardpayment";
    });

    modalBody.innerHTML = `
      <h3>匯出記帳紀錄</h3>
      <p class="hint-text" style="margin:0 0 8px;">依月份整理成文字，複製起來就能貼到別的地方自己保存，最後一段是目前帳戶餘額的即時快照。</p>
      <textarea id="exportTextArea" class="text-input export-textarea" rows="10" readonly>${escapeHtml(text)}</textarea>
      <p class="hint-text" id="exportHint"></p>
      <div class="modal-actions">
        <button class="btn-cancel" id="exportCloseBtn">關閉</button>
        <button class="btn-save" id="exportCopyBtn">📋 複製文字</button>
      </div>
      ${hasHistory ? `<button class="add-mini secondary" id="exportClearBtn" style="width:100%;margin-top:14px;">🗑 清理記帳項目（保留帳戶/卡片/待辦/分類設定）</button>` : ""}`;
    modalOverlay.classList.add("open");

    modalBody.querySelector("#exportCloseBtn").addEventListener("click", closeModal);

    const hint = modalBody.querySelector("#exportHint");
    modalBody.querySelector("#exportCopyBtn").addEventListener("click", async () => {
      const ta = modalBody.querySelector("#exportTextArea");
      ta.select();
      try {
        await navigator.clipboard.writeText(text);
        hint.textContent = "已複製到剪貼簿 ✓";
      } catch (e) {
        hint.textContent = "自動複製失敗，文字已幫你全選好，用 Ctrl/Cmd+C 手動複製吧";
      }
    });

    if (hasHistory) {
      modalBody.querySelector("#exportClearBtn").addEventListener("click", () => {
        confirmDelete(
          "確定要清理記帳項目嗎？這會把上面列出的所有支出/收入/信用卡繳款紀錄清空（轉帳紀錄會保留）——帳戶、信用卡、現金餘額、待辦清單、分類設定都不會被動到。請先確認上面的文字已經複製保存好，這個動作無法復原。",
          () => {
            state.transactions = state.transactions.filter(t => {
              const type = t.type || "expense";
              return type !== "expense" && type !== "income" && type !== "cardpayment";
            });
            // 待辦清單裡如果有項目正指著一筆剛好被清掉的交易，順便把
            // 「已繳」狀態解除，避免變成「顯示已繳、卻找不到那筆紀錄」
            // 的不一致狀態。
            state.recurring.forEach(r => {
              if (r.lastTxId && !state.transactions.some(t => t.id === r.lastTxId)) {
                r.lastTxId = null;
                r.done = false;
              }
            });
            state.dca.forEach(d => {
              if (d.lastTxId && !state.transactions.some(t => t.id === d.lastTxId)) {
                d.lastTxId = null;
                d.done = false;
              }
            });
            renderHome(); renderChart(); renderAccounts(); renderCards(); renderRecurring(); renderDca(); renderWaterLevel();
            saveState(state);
          }
        );
      });
    }
  }

  /* ================= 信用卡 ================= */
  const CARD_THEMES = ["", "theme-1", "theme-2", "theme-3"];

  function nextDueInfo(card) {
    const now = new Date();
    let due = new Date(now.getFullYear(), now.getMonth(), card.dueDay);
    if (due < now) due = new Date(now.getFullYear(), now.getMonth() + 1, card.dueDay);
    const daysLeft = Math.ceil((due - now) / 86400000);
    let cls = "";
    if (daysLeft <= 3) cls = "urgent";
    else if (daysLeft <= 7) cls = "warn";
    return { due, daysLeft, cls };
  }

  function renderCards() {
    const list = document.getElementById("cardList");
    const empty = document.getElementById("cardsEmpty");
    empty.style.display = state.cards.length ? "none" : "block";

    const totalUnbilled = state.cards.reduce((sum, c) => sum + (c.unbilled || 0), 0);
    document.getElementById("cardUnbilledTotal").textContent = money(totalUnbilled);
    const limitBlock = document.getElementById("cardUnbilledLimitBlock");
    const limit = state.cardUnbilledLimit || 0;
    if (limit > 0) {
      limitBlock.style.display = "";
      const pct = Math.min(100, Math.max(0, (totalUnbilled / limit) * 100));
      const fill = document.getElementById("cardUnbilledLimitFill");
      fill.style.width = pct + "%";
      fill.classList.toggle("high", totalUnbilled >= limit);
      document.getElementById("cardUnbilledLimitText").textContent =
        totalUnbilled >= limit
          ? `已超過水位上限 ${money(limit)}`
          : `水位上限 ${money(limit)}，還可以刷 ${money(limit - totalUnbilled)}`;
    } else {
      limitBlock.style.display = "none";
    }

    list.innerHTML = state.cards.map((c, i) => {
      const statementAmount = c.statementAmount || 0;
      const unbilled = c.unbilled || 0;
      // 到期badge只在「本期應繳」大於 0 時才顯示，避免明明沒有待繳金額
      // 卻還被一個逾期警示嚇到。
      const dueBlock = statementAmount > 0 ? (() => {
        const { daysLeft, cls } = nextDueInfo(c);
        const badgeText = daysLeft <= 0 ? "已逾期" : `${daysLeft} 天後到期`;
        return `<span class="due-badge ${cls}"><span class="due-dot"></span>${badgeText}</span>`;
      })() : `<span class="due-badge">目前無待繳</span>`;
      const limit = c.limit || 0;
      const totalOwed = statementAmount + unbilled; // 額度看的是這張卡總共欠多少，不分本期/下期
      const limitBlock = limit > 0 ? `
          <div class="credit-card-limit">
            <div class="limit-bar"><div class="limit-fill${totalOwed / limit >= 0.8 ? " high" : ""}" style="width:${Math.min(100, Math.max(0, (totalOwed / limit) * 100))}%"></div></div>
            <div class="limit-text">可用額度 ${money(Math.max(0, limit - totalOwed))} ／ 額度 ${money(limit)}</div>
          </div>` : "";
      const unbilledNote = unbilled > 0
        ? `<div class="credit-card-unbilled-note">未出帳金額 ${money(unbilled)}</div>`
        : "";
      return `
        <li class="credit-card ${CARD_THEMES[i % CARD_THEMES.length]}">
          <div class="credit-card-top">
            <span class="credit-card-name">${escapeHtml(c.name)}</span>
            <div class="credit-card-actions">
              <button class="credit-card-edit" data-edit-card="${c.id}" aria-label="編輯">✎</button>
              <button class="credit-card-delete" data-del-card="${c.id}" aria-label="刪除">✕</button>
            </div>
          </div>
          <div class="credit-card-amount">
            <small>本期應繳金額</small>
            ${money(statementAmount)}
          </div>${unbilledNote}${limitBlock}
          <div class="credit-card-bottom">
            <span>每月 ${c.billingDay} 號結帳 · ${c.dueDay} 號前繳款</span>
            ${dueBlock}
          </div>
          ${statementAmount > 0 ? `<button class="credit-card-pay-btn" data-pay-card="${c.id}">✓ 已繳款</button>` : ""}
        </li>`;
    }).join("");

    list.querySelectorAll("[data-pay-card]").forEach(btn => {
      btn.addEventListener("click", () => {
        const card = state.cards.find(c => c.id === btn.getAttribute("data-pay-card"));
        if (card) openCardPaymentModal(card);
      });
    });
    list.querySelectorAll("[data-del-card]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-del-card");
        const card = state.cards.find(c => c.id === id);
        if (!card) return;
        const owed = (card.statementAmount || 0) + (card.unbilled || 0);
        confirmDelete(`信用卡「${escapeHtml(card.name)}」（目前欠款 ${money(owed)}）刪除後無法復原。`, () => {
          state.cards = state.cards.filter(c => c.id !== id);
          renderCards(); renderHome();
          saveState(state);
        });
      });
    });
    list.querySelectorAll("[data-edit-card]").forEach(btn => {
      btn.addEventListener("click", () => {
        const card = state.cards.find(c => c.id === btn.getAttribute("data-edit-card"));
        if (card) openCardModal(card);
      });
    });
  }

  function openCardModal(existing) {
    openModal({
      title: existing ? "編輯信用卡" : "新增信用卡",
      fields: [
        { key: "name", label: "卡片名稱", type: "text", placeholder: "" },
        { key: "statementAmount", label: "本期應繳金額", type: "number", placeholder: "" },
        { key: "unbilled", label: "未出帳金額", type: "number", placeholder: "" },
        { key: "limit", label: "信用卡額度", type: "number", placeholder: "" },
        { key: "billingDay", label: "結帳日", type: "number", placeholder: "" },
        { key: "dueDay", label: "繳款截止日", type: "number", placeholder: "" }
      ],
      initial: existing ? {
        name: existing.name, statementAmount: existing.statementAmount, unbilled: existing.unbilled,
        limit: existing.limit || "", billingDay: existing.billingDay, dueDay: existing.dueDay
      } : null,
      onSave: (v) => {
        if (!v.name) return;
        const data = {
          name: v.name,
          statementAmount: parseFloat(v.statementAmount) || 0,
          unbilled: parseFloat(v.unbilled) || 0,
          limit: parseFloat(v.limit) || 0,
          billingDay: Math.min(28, Math.max(1, parseInt(v.billingDay) || 20)),
          dueDay: Math.min(28, Math.max(1, parseInt(v.dueDay) || 5))
        };
        if (existing) {
          Object.assign(existing, data);
        } else {
          // 新卡的 lastBilledMonth 設成這個月：避免剛輸入好「本期應繳」跟
          // 「已刷卡未出帳」兩個分開的金額，一存檔就被結帳邏輯誤判成
          // 「這個月的結帳日還沒處理過」而立刻合併在一起。
          state.cards.push({ id: uid(), lastBilledMonth: currentMonthKey(), ...data });
        }
        renderCards(); renderHome();
      }
    });
  }

  document.getElementById("cardLimitBtn").addEventListener("click", () => {
    openModal({
      title: "設定未出帳金額水位上限",
      fields: [
        { key: "limit", label: "水位上限", type: "number", placeholder: "" }
      ],
      initial: { limit: state.cardUnbilledLimit || "" },
      onSave: (v) => {
        state.cardUnbilledLimit = parseFloat(v.limit) || 0;
        renderCards();
      }
    });
  });

  /* ================= 信用卡繳款 =================
     記一筆「繳款」：從某個帳戶（或現金）付錢，把這張卡「本期應繳金額」
     （statementAmount）沖掉一部分或全部——只還本期已經出帳、快到期的
     錢，不會動到「已刷卡未出帳」（unbilled，屬於下一期帳單）的部分。
     這筆錢在買東西當下（applyPaymentDelta 把 unbilled 加上去的時候）
     就已經算過一次支出了，所以繳款本身不算新的支出，也不算收入 ——
     跟帳戶互轉一樣，只是單純的資金移動紀錄。 */
  function openCardPaymentModal(card) {
    if (card.statementAmount <= 0) {
      modalBody.innerHTML = `
        <h3>信用卡繳款</h3>
        <p class="confirm-message">「${escapeHtml(card.name)}」目前沒有應繳金額，不需要繳款。</p>
        <div class="modal-actions">
          <button class="btn-save" id="cardPayOkBtn" style="flex:1;">好</button>
        </div>`;
      modalOverlay.classList.add("open");
      modalBody.querySelector("#cardPayOkBtn").addEventListener("click", closeModal);
      return;
    }

    let amountMode = "full"; // 'full' | 'custom'
    const methodOptions = `<option value="cash">現金</option>` +
      state.accounts.map(a => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join("");

    modalBody.innerHTML = `
      <h3>信用卡繳款 · ${escapeHtml(card.name)}</h3>
      <p class="hint-text" style="margin:0 0 4px;">本期應繳金額 ${money(card.statementAmount)}</p>
      <label class="field-label">繳款金額</label>
      <div class="type-toggle" id="cardPayAmountToggle">
        <button type="button" class="type-btn active" data-mode="full">全部</button>
        <button type="button" class="type-btn" data-mode="custom">自訂金額</button>
      </div>
      <input id="cardPayAmount" class="text-input" type="number" min="0" max="${card.statementAmount}" value="${card.statementAmount}" readonly style="margin-top:8px;">
      <label class="field-label">用什麼方式繳款</label>
      <select id="cardPayMethod" class="text-input">${methodOptions}</select>
      <p class="hint-text" id="cardPayHint"></p>
      <div class="modal-actions">
        <button class="btn-cancel" id="cardPayCancelBtn">取消</button>
        <button class="btn-save" id="cardPaySaveBtn">確認繳款</button>
      </div>`;
    modalOverlay.classList.add("open");

    const amountToggle = modalBody.querySelector("#cardPayAmountToggle");
    const amountInput = modalBody.querySelector("#cardPayAmount");
    const hint = modalBody.querySelector("#cardPayHint");

    amountToggle.addEventListener("click", (e) => {
      const btn = e.target.closest(".type-btn");
      if (!btn) return;
      amountMode = btn.getAttribute("data-mode");
      amountToggle.querySelectorAll(".type-btn").forEach(b => b.classList.toggle("active", b === btn));
      if (amountMode === "full") {
        amountInput.value = card.statementAmount;
        amountInput.readOnly = true;
      } else {
        amountInput.readOnly = false;
        amountInput.value = "";
        amountInput.focus();
      }
    });

    modalBody.querySelector("#cardPayCancelBtn").addEventListener("click", closeModal);
    modalBody.querySelector("#cardPaySaveBtn").addEventListener("click", () => {
      const amount = parseFloat(amountInput.value);
      const paymentId = modalBody.querySelector("#cardPayMethod").value;
      if (!amount || amount <= 0) { hint.textContent = "請輸入有效金額"; return; }
      if (amount > card.statementAmount) { hint.textContent = `金額不能超過本期應繳金額 ${money(card.statementAmount)}`; return; }

      state.transactions.unshift({
        id: uid(),
        type: "cardpayment",
        date: new Date().toISOString().slice(0, 10),
        item: `${card.name} 繳款`,
        amount,
        cardId: card.id,
        paymentId
      });
      payCardBill(card.id, paymentId, amount, +1);

      closeModal();
      renderCards(); renderAccounts(); renderHome();
      saveState(state);
    });
  }

  document.getElementById("addCardBtn").addEventListener("click", () => openCardModal(null));

  /* ================= 週期性繳費（每筆各自設定重置日） ================= */
  function renderRecurring() {
    const list = document.getElementById("recurringList");
    const empty = document.getElementById("recurringEmpty");
    empty.style.display = state.recurring.length ? "none" : "block";

    list.innerHTML = state.recurring.map(r => {
      const autoNote = r.autoDeduct
        ? `<div class="recurring-sub recurring-auto">🔁 每月 ${r.resetDay} 號自動用「${escapeHtml(paymentLabel(r.autoPaymentId))}」扣款${r.autoUntil ? `，扣到 ${escapeHtml(r.autoUntil)} 為止` : ""}</div>`
        : `<div class="recurring-sub">每月 ${r.resetDay} 號重置為未繳納</div>`;
      return `
      <li class="recurring-item">
        <button class="checkbox ${r.done ? "checked" : ""}" data-toggle="${r.id}" aria-label="標記完成">${r.done ? "✓" : ""}</button>
        <div class="recurring-main">
          <div class="recurring-name ${r.done ? "done" : ""}">${escapeHtml(r.name)}</div>
          ${autoNote}
        </div>
        <div class="recurring-amount ${r.done ? "done" : ""}">${money(r.amount)}</div>
        <div class="recurring-actions">
          <button class="item-edit" data-edit-rec="${r.id}" aria-label="編輯">✎</button>
          <button class="item-delete" data-del-rec="${r.id}" aria-label="刪除">✕</button>
        </div>
      </li>`;
    }).join("");

    list.querySelectorAll("[data-toggle]").forEach(btn => {
      btn.addEventListener("click", () => {
        const r = state.recurring.find(x => x.id === btn.getAttribute("data-toggle"));
        if (!r) return;
        if (r.done) {
          // 取消勾選：把剛剛那筆繳款紀錄一併刪掉，付款帳戶/現金/信用卡
          // 未出帳金額都跟著還原，避免「打勾取消了、錢卻還是扣著」。
          if (r.lastTxId) {
            const idx = state.transactions.findIndex(t => t.id === r.lastTxId);
            if (idx !== -1) {
              const tx = state.transactions[idx];
              applyPaymentDelta(tx.paymentId, tx.amount, -1);
              state.transactions.splice(idx, 1);
            }
            r.lastTxId = null;
          }
          r.done = false;
          renderRecurring(); renderHome(); renderChart(); renderAccounts(); renderCards(); renderWaterLevel();
          saveState(state);
        } else {
          openRecurringPayModal(r);
        }
      });
    });
    list.querySelectorAll("[data-del-rec]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-del-rec");
        const r = state.recurring.find(x => x.id === id);
        if (!r) return;
        confirmDelete(`固定繳費項目「${escapeHtml(r.name)}」（${money(r.amount)}）刪除後無法復原。`, () => {
          state.recurring = state.recurring.filter(x => x.id !== id);
          renderRecurring(); renderWaterLevel();
          saveState(state);
        });
      });
    });
    list.querySelectorAll("[data-edit-rec]").forEach(btn => {
      btn.addEventListener("click", () => {
        const r = state.recurring.find(x => x.id === btn.getAttribute("data-edit-rec"));
        if (r) openRecurringModal(r);
      });
    });
  }

  /* ================= 固定繳費：勾選繳款 =================
     點下待辦項目的勾選框時，先問「用什麼方式繳的」，選好之後才真的
     記一筆支出（帳戶/現金/信用卡未出帳跟著連動），並記住這筆交易的
     id（lastTxId），這樣取消勾選、或之後在「最近紀錄」直接刪掉這筆
     交易時，待辦清單才能同步把勾選狀態還原、不會兜不起來。 */
  function openRecurringPayModal(r) {
    const methodOptions = `<option value="cash">現金</option>` +
      (state.accounts.length ? `<optgroup label="銀行帳戶">` + state.accounts.map(a => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join("") + `</optgroup>` : "") +
      (state.cards.length ? `<optgroup label="信用卡">` + state.cards.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("") + `</optgroup>` : "");

    modalBody.innerHTML = `
      <h3>${escapeHtml(r.name)} 已繳款</h3>
      <label class="field-label">金額</label>
      <input id="recPayAmount" class="text-input" type="number" min="0" value="${r.amount}">
      <label class="field-label">用什麼方式繳的</label>
      <select id="recPayMethod" class="text-input">${methodOptions}</select>
      <p class="hint-text" id="recPayHint"></p>
      <div class="modal-actions">
        <button class="btn-cancel" id="recPayCancelBtn">取消</button>
        <button class="btn-save" id="recPaySaveBtn">確認</button>
      </div>`;
    modalOverlay.classList.add("open");

    modalBody.querySelector("#recPayCancelBtn").addEventListener("click", closeModal);
    modalBody.querySelector("#recPaySaveBtn").addEventListener("click", () => {
      const amount = parseFloat(modalBody.querySelector("#recPayAmount").value);
      const paymentId = modalBody.querySelector("#recPayMethod").value;
      const hint = modalBody.querySelector("#recPayHint");
      if (!amount || amount <= 0) { hint.textContent = "請輸入有效金額"; return; }

      const tx = {
        id: uid(),
        type: "expense",
        date: new Date().toISOString().slice(0, 10),
        item: r.name,
        amount,
        category: categorize(r.name),
        paymentId,
        recurringId: r.id
      };
      state.transactions.unshift(tx);
      applyPaymentDelta(paymentId, amount, +1);

      r.done = true;
      r.lastTxId = tx.id;

      closeModal();
      renderRecurring(); renderHome(); renderChart(); renderAccounts(); renderCards(); renderWaterLevel();
      saveState(state);
    });
  }

  // 固定繳費項目要在「手動勾選」跟「自動扣款」之間切換、自動扣款還要
  // 再多選「用什麼方式扣」跟「扣到什麼時候」，欄位會動態顯示/隱藏，
  // 超出通用 openModal() 能處理的範圍，所以這裡跟信用卡繳款一樣自己刻
  // modal 內容。
  function openRecurringModal(existing) {
    let autoDeduct = existing ? !!existing.autoDeduct : false;
    const methodOptions = () => `<option value="cash">現金</option>` +
      (state.accounts.length ? `<optgroup label="銀行帳戶">` + state.accounts.map(a => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join("") + `</optgroup>` : "") +
      (state.cards.length ? `<optgroup label="信用卡">` + state.cards.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("") + `</optgroup>` : "");

    modalBody.innerHTML = `
      <h3>${existing ? "編輯固定繳費項目" : "新增固定繳費項目"}</h3>
      <label class="field-label">項目名稱</label>
      <input id="recName" class="text-input" placeholder="" value="${existing ? escapeAttr(existing.name) : ""}">
      <div class="row">
        <div class="field">
          <label class="field-label">金額</label>
          <input id="recAmount" class="text-input" type="number" min="0" placeholder="" value="${existing ? existing.amount : ""}">
        </div>
        <div class="field">
          <label class="field-label">每月幾號</label>
          <input id="recResetDay" class="text-input" type="number" min="1" max="28" placeholder="" value="${existing ? existing.resetDay : ""}">
        </div>
      </div>
      <label class="field-label">繳費方式</label>
      <div class="type-toggle" id="recAutoToggle">
        <button type="button" class="type-btn ${!autoDeduct ? "active" : ""}" data-auto="0">手動勾選繳款</button>
        <button type="button" class="type-btn ${autoDeduct ? "active" : ""}" data-auto="1">自動扣款</button>
      </div>
      <div id="recAutoFields" ${autoDeduct ? "" : 'style="display:none;"'}>
        <label class="field-label">用什麼方式自動扣款</label>
        <select id="recAutoMethod" class="text-input">${methodOptions()}</select>
        <label class="field-label">自動扣款到什麼時候</label>
        <input id="recAutoUntil" class="text-input" type="month" value="${existing && existing.autoUntil ? existing.autoUntil : ""}">
        <p class="hint-text" style="margin-top:2px;">到期後這個項目不會被刪除，只是改回「每月自己勾選繳款」。</p>
      </div>
      <p class="hint-text" id="recHint"></p>
      <div class="modal-actions">
        <button class="btn-cancel" id="recCancelBtn">取消</button>
        <button class="btn-save" id="recSaveBtn">儲存</button>
      </div>`;
    modalOverlay.classList.add("open");

    if (existing && existing.autoPaymentId) {
      modalBody.querySelector("#recAutoMethod").value = existing.autoPaymentId;
    }

    modalBody.querySelector("#recAutoToggle").addEventListener("click", (e) => {
      const btn = e.target.closest(".type-btn");
      if (!btn) return;
      autoDeduct = btn.getAttribute("data-auto") === "1";
      modalBody.querySelector("#recAutoToggle").querySelectorAll(".type-btn").forEach(b => b.classList.toggle("active", b === btn));
      modalBody.querySelector("#recAutoFields").style.display = autoDeduct ? "" : "none";
    });

    modalBody.querySelector("#recCancelBtn").addEventListener("click", closeModal);
    modalBody.querySelector("#recSaveBtn").addEventListener("click", () => {
      const name = modalBody.querySelector("#recName").value.trim();
      const amount = parseFloat(modalBody.querySelector("#recAmount").value);
      const resetDay = Math.min(28, Math.max(1, parseInt(modalBody.querySelector("#recResetDay").value) || 1));
      const hint = modalBody.querySelector("#recHint");
      if (!name) { hint.textContent = "請輸入項目名稱"; return; }
      if (!amount || amount <= 0) { hint.textContent = "請輸入有效金額"; return; }

      const autoPaymentId = autoDeduct ? modalBody.querySelector("#recAutoMethod").value : null;
      const autoUntil = autoDeduct ? (modalBody.querySelector("#recAutoUntil").value || null) : null;

      if (existing) {
        existing.name = name;
        existing.amount = amount;
        existing.resetDay = resetDay;
        existing.autoDeduct = autoDeduct;
        existing.autoPaymentId = autoPaymentId;
        existing.autoUntil = autoUntil;
      } else {
        state.recurring.push({
          id: uid(),
          name, amount,
          done: false,
          resetDay,
          lastResetMonth: currentMonthKey(),
          autoDeduct, autoPaymentId, autoUntil,
          lastTxId: null
        });
      }
      closeModal();
      renderRecurring(); renderWaterLevel();
      saveState(state);
    });
  }

  document.getElementById("addRecurringBtn").addEventListener("click", () => openRecurringModal(null));

  /* ================= 每月定期定額 =================
     跟週期性繳費清單分開的獨立清單，專門給「投資型」的每月扣款用
     （例如券商定期定額買 0052）。跟固定繳費最大的不同：這裡永遠要
     使用者自己確認實際扣款金額，不會整個自動幫你記——因為定期定額
     的成交金額常常會因為零股/單位淨值而跟預設金額有零頭差異，用
     預設金額直接記帳反而容易記錯。 */
  function renderDca() {
    const list = document.getElementById("dcaList");
    const empty = document.getElementById("dcaEmpty");
    empty.style.display = state.dca.length ? "none" : "block";

    list.innerHTML = state.dca.map(d => `
      <li class="recurring-item">
        <button class="checkbox ${d.done ? "checked" : ""}" data-toggle-dca="${d.id}" aria-label="標記已確認">${d.done ? "✓" : ""}</button>
        <div class="recurring-main">
          <div class="recurring-name ${d.done ? "done" : ""}">${escapeHtml(d.name)}</div>
          <div class="recurring-sub">每月約 ${d.resetDay} 號扣款・從「${escapeHtml(paymentLabel(d.paymentId))}」扣</div>
        </div>
        <div class="recurring-amount ${d.done ? "done" : ""}">${money(d.amount)}</div>
        <div class="recurring-actions">
          <button class="item-edit" data-edit-dca="${d.id}" aria-label="編輯">✎</button>
          <button class="item-delete" data-del-dca="${d.id}" aria-label="刪除">✕</button>
        </div>
      </li>`).join("");

    list.querySelectorAll("[data-toggle-dca]").forEach(btn => {
      btn.addEventListener("click", () => {
        const d = state.dca.find(x => x.id === btn.getAttribute("data-toggle-dca"));
        if (!d) return;
        if (d.done) {
          // 取消確認：把剛剛那筆自動記的交易一併刪掉、付款帳戶餘額還原，
          // 避免「取消了、錢卻還是扣著」的不一致狀態。
          if (d.lastTxId) {
            const idx = state.transactions.findIndex(t => t.id === d.lastTxId);
            if (idx !== -1) {
              const tx = state.transactions[idx];
              applyPaymentDelta(tx.paymentId, tx.amount, -1);
              state.transactions.splice(idx, 1);
            }
            d.lastTxId = null;
          }
          d.done = false;
          renderDca(); renderHome(); renderChart(); renderAccounts(); renderCards(); renderWaterLevel();
          saveState(state);
        } else {
          openDcaPayModal(d);
        }
      });
    });
    list.querySelectorAll("[data-del-dca]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-del-dca");
        const d = state.dca.find(x => x.id === id);
        if (!d) return;
        confirmDelete(`定期定額項目「${escapeHtml(d.name)}」刪除後無法復原（不會動到已經記錄的歷史交易）。`, () => {
          state.dca = state.dca.filter(x => x.id !== id);
          renderDca(); renderWaterLevel();
          saveState(state);
        });
      });
    });
    list.querySelectorAll("[data-edit-dca]").forEach(btn => {
      btn.addEventListener("click", () => {
        const d = state.dca.find(x => x.id === btn.getAttribute("data-edit-dca"));
        if (d) openDcaModal(d);
      });
    });
  }

  // 確認實際扣款：預設帶入設定好的金額，但一定要讓使用者自己改成
  // 實際扣了多少（常常會有零頭差異），確認後記一筆支出，分類固定是
  // 「投資」，項目名稱自動加上月份，例如「9月0052定期定額」。
  function openDcaPayModal(d) {
    const accountOptions = state.accounts.map(a => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join("");

    modalBody.innerHTML = `
      <h3>${escapeHtml(d.name)} 實際扣款</h3>
      <p class="hint-text" style="margin:0 0 8px;">預設金額 ${money(d.amount)}，實際扣款常會有零頭差異，請填實際扣了多少。</p>
      <label class="field-label">實際扣款金額</label>
      <input id="dcaPayAmount" class="text-input" type="number" min="0" value="${d.amount}">
      <label class="field-label">用哪個帳戶扣的</label>
      <select id="dcaPayMethod" class="text-input">${accountOptions}</select>
      <p class="hint-text" id="dcaPayHint"></p>
      <div class="modal-actions">
        <button class="btn-cancel" id="dcaPayCancelBtn">取消</button>
        <button class="btn-save" id="dcaPaySaveBtn">確認</button>
      </div>`;
    modalOverlay.classList.add("open");
    modalBody.querySelector("#dcaPayMethod").value = d.paymentId;

    modalBody.querySelector("#dcaPayCancelBtn").addEventListener("click", closeModal);
    modalBody.querySelector("#dcaPaySaveBtn").addEventListener("click", () => {
      const amount = parseFloat(modalBody.querySelector("#dcaPayAmount").value);
      const paymentId = modalBody.querySelector("#dcaPayMethod").value;
      const hint = modalBody.querySelector("#dcaPayHint");
      if (!amount || amount <= 0) { hint.textContent = "請輸入有效金額"; return; }

      const now = new Date();
      const tx = {
        id: uid(),
        type: "expense",
        date: now.toISOString().slice(0, 10),
        item: `${now.getMonth() + 1}月${d.name}定期定額`,
        amount,
        category: "投資",
        paymentId,
        dcaId: d.id
      };
      state.transactions.unshift(tx);
      applyPaymentDelta(paymentId, amount, +1);

      d.done = true;
      d.lastTxId = tx.id;

      closeModal();
      renderDca(); renderHome(); renderChart(); renderAccounts(); renderCards(); renderWaterLevel();
      saveState(state);
    });
  }

  function openDcaModal(existing) {
    if (!state.accounts.length) {
      modalBody.innerHTML = `
        <h3>新增定期定額</h3>
        <p class="confirm-message">要先有銀行帳戶才能設定定期定額，先去「帳戶」分頁新增一個帳戶吧。</p>
        <div class="modal-actions">
          <button class="btn-save" id="dcaNoAccountOkBtn" style="flex:1;">好</button>
        </div>`;
      modalOverlay.classList.add("open");
      modalBody.querySelector("#dcaNoAccountOkBtn").addEventListener("click", closeModal);
      return;
    }

    const accountOptions = state.accounts.map(a => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join("");

    modalBody.innerHTML = `
      <h3>${existing ? "編輯定期定額" : "新增定期定額"}</h3>
      <label class="field-label">股票代號／名稱</label>
      <input id="dcaName" class="text-input" placeholder="" value="${existing ? escapeAttr(existing.name) : ""}">
      <div class="row">
        <div class="field">
          <label class="field-label">每月定期定額金額</label>
          <input id="dcaAmount" class="text-input" type="number" min="0" placeholder="" value="${existing ? existing.amount : ""}">
        </div>
        <div class="field">
          <label class="field-label">每月約幾號扣款</label>
          <input id="dcaResetDay" class="text-input" type="number" min="1" max="28" placeholder="" value="${existing ? existing.resetDay : ""}">
        </div>
      </div>
      <label class="field-label">用哪個帳戶扣款</label>
      <select id="dcaAccount" class="text-input">${accountOptions}</select>
      <p class="hint-text" id="dcaHint"></p>
      <div class="modal-actions">
        <button class="btn-cancel" id="dcaCancelBtn">取消</button>
        <button class="btn-save" id="dcaSaveBtn">儲存</button>
      </div>`;
    modalOverlay.classList.add("open");

    if (existing) modalBody.querySelector("#dcaAccount").value = existing.paymentId;

    modalBody.querySelector("#dcaCancelBtn").addEventListener("click", closeModal);
    modalBody.querySelector("#dcaSaveBtn").addEventListener("click", () => {
      const name = modalBody.querySelector("#dcaName").value.trim();
      const amount = parseFloat(modalBody.querySelector("#dcaAmount").value);
      const resetDay = Math.min(28, Math.max(1, parseInt(modalBody.querySelector("#dcaResetDay").value) || 5));
      const paymentId = modalBody.querySelector("#dcaAccount").value;
      const hint = modalBody.querySelector("#dcaHint");
      if (!name) { hint.textContent = "請輸入股票代號／名稱"; return; }
      if (!amount || amount <= 0) { hint.textContent = "請輸入有效金額"; return; }

      if (existing) {
        existing.name = name;
        existing.amount = amount;
        existing.resetDay = resetDay;
        existing.paymentId = paymentId;
      } else {
        state.dca.push({
          id: uid(),
          name, amount, paymentId, resetDay,
          done: false,
          lastResetMonth: currentMonthKey(),
          lastTxId: null
        });
      }
      closeModal();
      renderDca(); renderWaterLevel();
      saveState(state);
    });
  }

  document.getElementById("addDcaBtn").addEventListener("click", () => openDcaModal(null));

  /* ================= 代墊款（雙向：別人欠我／我欠別人） =================
     同一個人可能分好幾次欠錢，也可能兩個方向都有（他欠我飯錢、我欠他
     車票錢），每一筆都用「一筆一筆記」的方式各自存成一筆 receivable
     （debtor／note／amount／date／direction），direction 是
     "owed_to_me"（他欠我）或 "i_owe"（我欠他）。畫面上依照 debtor
     這個欄位的文字完全相同，把還沒結清的紀錄自動分組、兩個方向互相
     抵銷後顯示「淨額」（groupPendingReceivables()）——欠得比較多的
     一方要還淨額給另一方，不用使用者自己心算。
     結清時依淨額方向記一筆交易：淨額為正（他欠我比較多）記一筆分類
     「代墊款收入」的收入，不計入一般收入，可選要抵減哪個生活支出
     分類，沿用既有邏輯；淨額為負（我欠他比較多）記一筆分類「代墊款
     支出」的支出，一樣不計入一般生活支出統計，因為這筆錢在記錄當下
     沒有先被記成一筆生活支出（是對方先代墊的），結清當下才是真正的
     金流，但仍視為債務償還、不是新的消費，所以排除在統計之外。淨額
     剛好等於 0（兩邊互相抵銷）則不記任何交易，直接把這些項目標記
     結清。結清後可以匯出一份文字明細給對方看，也可以隨時在清單上
     直接匯出、不用等到結清。
     結清後的紀錄不會留在這張卡片裡（已經變成一筆正常的交易了）；如果
     勾錯想復原，跟其他交易一樣去「歷史記帳紀錄」把那筆還款/付款交易
     刪掉即可——deleteTransaction() 看到 tx.receivableIds 會自動把這些
     項目的已結清狀態解除，不需要在這裡另外做一套復原 UI（淨額為 0、
     沒有建立交易的結清則沒有這條復原路徑，是刻意不處理的邊角情況）。 */

  // 選對象時可以直接選過去用過的名字，不用每次都重新打一次——依
  // receivables 陣列目前的順序取不重複的 debtor（新增是 unshift 到
  // 最前面，所以最近用過的名字會排在前面）。
  function knownDebtors() {
    const seen = new Set();
    const list = [];
    state.receivables.forEach(r => {
      if (!seen.has(r.debtor)) { seen.add(r.debtor); list.push(r.debtor); }
    });
    return list;
  }

  function openReceivableModal(existing) {
    let direction = existing ? existing.direction : "owed_to_me";
    const debtors = knownDebtors();
    const existingDebtorKnown = existing && debtors.includes(existing.debtor);

    modalBody.innerHTML = `
      <h3>${existing ? "編輯代墊款項目" : "新增代墊款項目"}</h3>
      <div class="type-toggle" id="recvDirToggle">
        <button type="button" class="type-btn ${direction === "owed_to_me" ? "active" : ""}" data-dir="owed_to_me">他欠我</button>
        <button type="button" class="type-btn ${direction === "i_owe" ? "active" : ""}" data-dir="i_owe">我欠他</button>
      </div>
      <label class="field-label">對象是誰</label>
      ${debtors.length ? `
      <select id="recvDebtorSelect" class="text-input">
        ${debtors.map(d => `<option value="${escapeAttr(d)}" ${existing && existing.debtor === d ? "selected" : ""}>${escapeHtml(d)}</option>`).join("")}
        <option value="__new__" ${existing && !existingDebtorKnown ? "selected" : ""}>+ 新增對象</option>
      </select>` : ""}
      <input id="recvDebtorNew" class="text-input" placeholder="輸入對象名稱" style="margin-top:8px;${debtors.length && (!existing || existingDebtorKnown) ? "display:none;" : ""}" value="${existing && !existingDebtorKnown ? escapeAttr(existing.debtor) : ""}">
      <label class="field-label">因為什麼事</label>
      <input id="recvNote" class="text-input" value="${existing ? escapeAttr(existing.note || "") : ""}">
      <label class="field-label">金額</label>
      <input id="recvAmount" class="text-input" type="number" min="0" value="${existing ? existing.amount : ""}">
      <p class="hint-text" id="recvHint"></p>
      <div class="modal-actions">
        <button class="btn-cancel" id="recvCancelBtn">取消</button>
        <button class="btn-save" id="recvSaveBtn">儲存</button>
      </div>`;
    modalOverlay.classList.add("open");

    modalBody.querySelector("#recvDirToggle").addEventListener("click", (e) => {
      const btn = e.target.closest(".type-btn");
      if (!btn) return;
      direction = btn.getAttribute("data-dir");
      modalBody.querySelector("#recvDirToggle").querySelectorAll(".type-btn").forEach(b => b.classList.toggle("active", b === btn));
    });

    const selectEl = modalBody.querySelector("#recvDebtorSelect");
    const newInput = modalBody.querySelector("#recvDebtorNew");
    if (selectEl) {
      selectEl.addEventListener("change", () => {
        newInput.style.display = selectEl.value === "__new__" ? "" : "none";
        if (selectEl.value === "__new__") newInput.focus();
      });
    }

    modalBody.querySelector("#recvCancelBtn").addEventListener("click", closeModal);
    modalBody.querySelector("#recvSaveBtn").addEventListener("click", () => {
      const hint = modalBody.querySelector("#recvHint");
      const debtor = (selectEl && selectEl.value !== "__new__") ? selectEl.value : newInput.value.trim();
      if (!debtor) { hint.textContent = "請選擇或輸入對象"; return; }
      const note = modalBody.querySelector("#recvNote").value.trim();
      const amount = parseFloat(modalBody.querySelector("#recvAmount").value);
      if (!amount || amount <= 0) { hint.textContent = "請輸入有效金額"; return; }

      if (existing) {
        existing.debtor = debtor;
        existing.note = note;
        existing.amount = amount;
        existing.direction = direction;
      } else {
        state.receivables.unshift({
          id: uid(),
          debtor, note, amount, direction,
          date: new Date().toISOString().slice(0, 10),
          done: false,
          lastTxId: null
        });
      }
      closeModal();
      renderReceivables();
      saveState(state);
    });
  }

  document.getElementById("addReceivableBtn").addEventListener("click", () => openReceivableModal(null));

  // 把還沒結清的代墊款項，依「對象是誰」這個欄位的文字完全相同分組，
  // 兩個方向互相抵銷算出淨額（他欠我的算加、我欠他的算減）——同一個人
  // 欠來欠去，不用使用者自己心算,這裡自動幫他算好淨額。依陣列目前的
  // 順序分組（新增是 unshift 到最前面，所以最近新增過款項的對象會排
  // 在最前面）。
  function groupPendingReceivables() {
    const order = [];
    const byDebtor = {};
    state.receivables.forEach(r => {
      if (r.done) return;
      if (!byDebtor[r.debtor]) { byDebtor[r.debtor] = []; order.push(r.debtor); }
      byDebtor[r.debtor].push(r);
    });
    return order.map(debtor => {
      const entries = byDebtor[debtor];
      const net = entries.reduce((s, r) => s + (r.direction === "i_owe" ? -r.amount : r.amount), 0);
      return { debtor, entries, net };
    });
  }

  // 結清一個對象名下「目前」所有未結清的項目（entries，可能兩個方向
  // 都有），依淨額方向決定是收款還是付款：淨額為正（他欠我比較多）
  // 走收款流程（可選收款方式／抵減哪個生活支出分類，沿用既有代墊款
  // 收入邏輯）；淨額為負（我欠他比較多）走付款流程（選付款方式，
  // 信用卡也可以付，記一筆「代墊款支出」）；淨額剛好 0 就不用選金流，
  // 直接標記結清。不管哪種情況都提供「📋 匯出明細」，可以在結清前
  // 先匯出，也可以結清完再匯出——結清後會自動開啟明細視窗。
  function openReceivableSettleModal(debtor, entries) {
    const net = entries.reduce((s, r) => s + (r.direction === "i_owe" ? -r.amount : r.amount), 0);

    if (net === 0) {
      modalBody.innerHTML = `
        <h3>${escapeHtml(debtor)} 結清</h3>
        <p class="confirm-message">這幾筆兩個方向互相抵銷後淨額剛好是 $0，不需要任何金流，按下「確定結清」就會把這 ${entries.length} 筆都標記為已結清。</p>
        <div class="modal-actions">
          <button class="btn-cancel" id="recvSettleCancelBtn">取消</button>
          <button class="btn-save" id="recvSettleExportBtn">📋 匯出明細</button>
          <button class="btn-save" id="recvSettleConfirmBtn">確定結清</button>
        </div>`;
      modalOverlay.classList.add("open");
      modalBody.querySelector("#recvSettleCancelBtn").addEventListener("click", closeModal);
      modalBody.querySelector("#recvSettleExportBtn").addEventListener("click", () => {
        openReceivableExportModal(debtor, entries, net, () => openReceivableSettleModal(debtor, entries));
      });
      modalBody.querySelector("#recvSettleConfirmBtn").addEventListener("click", () => {
        entries.forEach(r => { r.done = true; });
        closeModal();
        renderReceivables();
        saveState(state);
        openReceivableExportModal(debtor, entries, net, null);
      });
      return;
    }

    const isIncome = net > 0;
    const amount = Math.abs(net);

    const guesses = [...new Set(entries.filter(r => r.direction !== "i_owe").map(r => (r.note ? categorize(r.note) : null)).filter(Boolean))];
    const guessedCategory = guesses.length === 1 ? guesses[0] : null;
    const reimburseOptions = `<option value="">未指定</option>` +
      lifeExpenseCategories().map(c => `<option value="${escapeAttr(c.key)}" ${c.key === guessedCategory ? "selected" : ""}>${escapeHtml(c.key)}</option>`).join("");

    const entryRows = entries.map(r => `
      <li class="list-item">
        <div class="item-main">
          <div class="item-title">${r.direction === "i_owe" ? "我欠" : "欠我"}・${r.note ? escapeHtml(r.note) : "（無備註）"}</div>
          <div class="item-sub">${escapeHtml(r.date)}</div>
        </div>
        <div class="item-amount${r.direction === "i_owe" ? "" : " income"}">${r.direction === "i_owe" ? "-" : "+"}${money(r.amount)}</div>
      </li>`).join("");

    modalBody.innerHTML = `
      <h3>${escapeHtml(debtor)} ${isIncome ? "已還款" : "付款給他"}</h3>
      <p class="hint-text" style="margin:0 0 8px;">共 ${entries.length} 筆，淨額 ${isIncome ? `${escapeHtml(debtor)} 要還你` : `你要還 ${escapeHtml(debtor)}`} ${money(amount)}</p>
      <ul class="plain-list modal-scroll-list">${entryRows}</ul>
      <label class="field-label">${isIncome ? "收款方式" : "付款方式"}</label>
      <select id="receivablePayMethod" class="text-input"></select>
      ${isIncome ? `
      <label class="field-label">抵減哪個生活支出分類？</label>
      <select id="receivablePayCategory" class="text-input">${reimburseOptions}</select>` : ""}
      <p class="hint-text" id="receivablePayHint"></p>
      <div class="modal-actions">
        <button class="btn-cancel" id="receivablePayCancelBtn">取消</button>
        <button class="btn-save" id="receivablePayExportBtn">📋 匯出明細</button>
        <button class="btn-save" id="receivablePaySaveBtn">${isIncome ? "確認收款" : "確認付款"}</button>
      </div>`;
    modalOverlay.classList.add("open");

    renderPaymentOptions(modalBody.querySelector("#receivablePayMethod"), { excludeCards: isIncome });

    modalBody.querySelector("#receivablePayCancelBtn").addEventListener("click", closeModal);
    modalBody.querySelector("#receivablePayExportBtn").addEventListener("click", () => {
      openReceivableExportModal(debtor, entries, net, () => openReceivableSettleModal(debtor, entries));
    });
    modalBody.querySelector("#receivablePaySaveBtn").addEventListener("click", () => {
      const paymentId = modalBody.querySelector("#receivablePayMethod").value;
      const reimburseFor = isIncome ? (modalBody.querySelector("#receivablePayCategory").value || null) : null;

      const tx = {
        id: uid(),
        type: isIncome ? "income" : "expense",
        date: new Date().toISOString().slice(0, 10),
        item: isIncome ? `${debtor}還款` : `還${debtor}`,
        amount,
        category: isIncome ? "代墊款收入" : "代墊款支出",
        paymentId,
        reimburseFor,
        receivableIds: entries.map(r => r.id)
      };
      state.transactions.unshift(tx);
      applyPaymentDelta(paymentId, amount, isIncome ? -1 : 1);

      entries.forEach(r => { r.done = true; r.lastTxId = tx.id; });

      closeModal();
      renderReceivables(); renderHome(); renderChart(); renderAccounts(); renderCards(); renderWaterLevel();
      saveState(state);
      openReceivableExportModal(debtor, entries, net, null);
    });
  }

  // 把這個對象目前這批代墊款項目（不管結清前或結清後）整理成一段純
  // 文字，方便複製貼給對方看對帳——逐筆列出日期、方向、備註、金額，
  // 最後一行是淨額結論。
  function buildReceivableStatementText(debtor, entries, net) {
    const lines = [];
    lines.push(`「${debtor} 代墊款明細」`);
    entries.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).forEach(r => {
      const sign = r.direction === "i_owe" ? "-" : "+";
      const who = r.direction === "i_owe" ? "我欠他" : "他欠我";
      lines.push(`${r.date} ${who}${r.note ? `・${r.note}` : ""}：${sign}${fmt.format(Math.round(r.amount))}元`);
    });
    lines.push("");
    if (net > 0) lines.push(`淨額：${debtor} 要還我 ${fmt.format(Math.round(net))}元`);
    else if (net < 0) lines.push(`淨額：我要還 ${debtor} ${fmt.format(Math.round(-net))}元`);
    else lines.push(`淨額：互相抵銷，兩不相欠`);
    return lines.join("\n") + "\n";
  }

  function openReceivableExportModal(debtor, entries, net, onBack) {
    const text = buildReceivableStatementText(debtor, entries, net);
    modalBody.innerHTML = `
      <h3>${escapeHtml(debtor)} 代墊款明細</h3>
      <textarea id="recvExportTextArea" class="text-input export-textarea" rows="8" readonly>${escapeHtml(text)}</textarea>
      <p class="hint-text" id="recvExportHint"></p>
      <div class="modal-actions">
        <button class="btn-cancel" id="recvExportBackBtn">${onBack ? "返回" : "關閉"}</button>
        <button class="btn-save" id="recvExportCopyBtn">📋 複製文字</button>
      </div>`;
    modalOverlay.classList.add("open");

    const hint = modalBody.querySelector("#recvExportHint");
    modalBody.querySelector("#recvExportBackBtn").addEventListener("click", () => {
      if (onBack) onBack(); else closeModal();
    });
    modalBody.querySelector("#recvExportCopyBtn").addEventListener("click", async () => {
      const ta = modalBody.querySelector("#recvExportTextArea");
      ta.select();
      try {
        await navigator.clipboard.writeText(text);
        hint.textContent = "已複製到剪貼簿 ✓";
      } catch (e) {
        hint.textContent = "自動複製失敗，文字已幫你全選好，用 Ctrl/Cmd+C 手動複製吧";
      }
    });
  }

  function renderReceivables() {
    const list = document.getElementById("receivableList");
    const empty = document.getElementById("receivableEmpty");
    if (!list || !empty) return;

    const groups = groupPendingReceivables();
    empty.style.display = groups.length ? "none" : "block";

    list.innerHTML = groups.map(g => {
      const netColor = g.net > 0 ? "var(--safe)" : g.net < 0 ? "var(--danger)" : "var(--text-faint)";
      const netLabel = g.net > 0 ? "要還你" : g.net < 0 ? "你要還他" : "已互相抵銷";
      return `
      <li class="receivable-group">
        <div class="recurring-item receivable-group-head">
          <button class="checkbox" data-toggle-group="${escapeAttr(g.debtor)}" aria-label="結清"></button>
          <div class="recurring-main">
            <div class="recurring-name">${escapeHtml(g.debtor)}</div>
            <div class="recurring-sub">${netLabel}・共 ${g.entries.length} 筆</div>
          </div>
          <div class="recurring-amount" style="color:${netColor};">${money(Math.abs(g.net))}</div>
          <div class="recurring-actions">
            <button class="item-edit" data-export-group="${escapeAttr(g.debtor)}" aria-label="匯出明細">📋</button>
          </div>
        </div>
        <ul class="receivable-entries">
          ${g.entries.map(r => `
            <li class="receivable-entry">
              <span class="receivable-entry-note">${r.direction === "i_owe" ? "我欠" : "欠我"}・${r.note ? escapeHtml(r.note) : "（無備註）"} · ${escapeHtml(r.date)}</span>
              <span class="receivable-entry-amount" style="color:${r.direction === "i_owe" ? "var(--danger)" : "var(--text-primary)"};">${r.direction === "i_owe" ? "-" : "+"}${money(r.amount)}</span>
              <button class="item-edit" data-edit-receivable="${r.id}" aria-label="編輯">✎</button>
              <button class="item-delete" data-del-receivable="${r.id}" aria-label="刪除">✕</button>
            </li>`).join("")}
        </ul>
      </li>`;
    }).join("");

    const totalNet = groups.reduce((s, g) => s + g.net, 0);
    const totalEl = document.getElementById("receivableTotal");
    totalEl.textContent = (totalNet === 0 ? "" : totalNet > 0 ? "+" : "-") + money(Math.abs(totalNet));
    totalEl.style.color = totalNet > 0 ? "var(--safe)" : totalNet < 0 ? "var(--danger)" : "var(--text-primary)";

    list.querySelectorAll("[data-toggle-group]").forEach(btn => {
      btn.addEventListener("click", () => {
        const debtor = btn.getAttribute("data-toggle-group");
        const entries = state.receivables.filter(r => r.debtor === debtor && !r.done);
        if (entries.length) openReceivableSettleModal(debtor, entries);
      });
    });
    list.querySelectorAll("[data-export-group]").forEach(btn => {
      btn.addEventListener("click", () => {
        const debtor = btn.getAttribute("data-export-group");
        const entries = state.receivables.filter(r => r.debtor === debtor && !r.done);
        if (!entries.length) return;
        const net = entries.reduce((s, r) => s + (r.direction === "i_owe" ? -r.amount : r.amount), 0);
        openReceivableExportModal(debtor, entries, net, null);
      });
    });
    list.querySelectorAll("[data-del-receivable]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-del-receivable");
        const r = state.receivables.find(x => x.id === id);
        if (!r) return;
        confirmDelete(`「${escapeHtml(r.debtor)}${r.note ? `・${escapeHtml(r.note)}` : ""}」（${money(r.amount)}）這筆代墊款項目刪除後無法復原。`, () => {
          state.receivables = state.receivables.filter(x => x.id !== id);
          renderReceivables();
          saveState(state);
        });
      });
    });
    list.querySelectorAll("[data-edit-receivable]").forEach(btn => {
      btn.addEventListener("click", () => {
        const r = state.receivables.find(x => x.id === btn.getAttribute("data-edit-receivable"));
        if (r) openReceivableModal(r);
      });
    });
  }

  /* ================= 本月帳戶水位提醒 =================
     這個月會自動扣款的固定繳費、加上定期定額的預設金額，依帳戶加總，
     提醒使用者這個月每個帳戶至少要留多少錢，扣款才不會失敗。只看
     「自動扣款」的固定繳費——手動勾選的項目是使用者自己主動去繳，
     繳款當下自然會注意夠不夠錢，不需要提前提醒。 */
  function computeAccountWaterLevels() {
    const totals = {};
    state.recurring.forEach(r => {
      if (r.autoDeduct && r.autoPaymentId) {
        totals[r.autoPaymentId] = (totals[r.autoPaymentId] || 0) + r.amount;
      }
    });
    state.dca.forEach(d => {
      if (d.paymentId) {
        totals[d.paymentId] = (totals[d.paymentId] || 0) + d.amount;
      }
    });
    return totals;
  }

  function renderWaterLevel() {
    const list = document.getElementById("waterLevelList");
    const empty = document.getElementById("waterLevelEmpty");
    if (!list || !empty) return;
    const totals = computeAccountWaterLevels();
    const rows = state.accounts
      .map(a => ({ account: a, total: totals[a.id] || 0 }))
      .filter(r => r.total > 0);
    empty.style.display = rows.length ? "none" : "block";
    list.innerHTML = rows.map(r => `
      <li class="list-item">
        <span class="item-dot" style="background:var(--c-fun)"></span>
        <div class="item-main">
          <div class="item-title">${escapeHtml(r.account.name)}</div>
          <div class="item-sub">這個月自動扣款＋定期定額合計</div>
        </div>
        <div class="item-amount">至少 ${money(r.total)}</div>
      </li>`).join("");
  }

  /* ================= 通用 Modal =================
     儲存動作統一放在「關閉 Modal 之後」才執行，確保發布出去的
     文件快照裡，Modal 已經是關閉狀態（不會下次打開就看到彈窗）。 */
  const modalOverlay = document.getElementById("modalOverlay");
  const modalBody = document.getElementById("modalBody");

  function openModal({ title, fields, onSave, initial }) {
    modalBody.innerHTML = `
      <h3>${title}</h3>
      ${fields.map(f => `
        <label class="field-label">${f.label}</label>
        <input class="text-input" type="${f.type}" placeholder="${f.placeholder || ""}" data-field="${f.key}" value="${initial && initial[f.key] !== undefined ? escapeAttr(String(initial[f.key])) : ""}">
      `).join("")}
      <div class="modal-actions">
        <button class="btn-cancel" id="modalCancel">取消</button>
        <button class="btn-save" id="modalSave">儲存</button>
      </div>`;
    modalOverlay.classList.add("open");

    modalBody.querySelector("#modalCancel").addEventListener("click", closeModal);
    modalBody.querySelector("#modalSave").addEventListener("click", () => {
      const values = {};
      fields.forEach(f => {
        values[f.key] = modalBody.querySelector(`[data-field="${f.key}"]`).value.trim();
      });
      onSave(values);
      closeModal();
      saveState(state);
    });
  }

  function escapeAttr(s) {
    return s.replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
  }

  function closeModal() {
    modalOverlay.classList.remove("open");
    modalBody.innerHTML = "";
  }

  modalOverlay.addEventListener("click", (e) => {
    if (e.target === modalOverlay) closeModal();
  });

  /* ================= 分類關鍵字管理 =================
     系統預設關鍵字（CATEGORIES / INCOME_CATEGORIES 裡寫死的）只顯示、
     不能刪；使用者可以另外新增自己的關鍵字，存在 state 裡、會跟著
     雲端同步，之後遇到判斷不準的情況自己就能修正，不用再等改程式碼。 */
  document.getElementById("manageCategoriesBtn").addEventListener("click", openCategoryManager);

  function openCategoryManager() {
    let kwType = "expense";
    let newCategoryColor = CUSTOM_CATEGORY_PALETTE[0];

    modalBody.innerHTML = `
      <h3>管理分類</h3>
      <div class="type-toggle" id="kwType">
        <button type="button" class="type-btn active" data-type="expense">支出分類</button>
        <button type="button" class="type-btn" data-type="income">收入分類</button>
      </div>
      <label class="field-label">選擇分類</label>
      <select id="kwCategorySelect" class="text-input"></select>
      <div id="kwCategorySettings"></div>
      <div class="field-label" style="margin-top:14px;">系統預設關鍵字</div>
      <div class="chip-list" id="kwDefaultChips"></div>
      <div class="field-label" style="margin-top:14px;">我新增的關鍵字</div>
      <div class="chip-list" id="kwCustomChips"></div>
      <div class="row" style="margin-top:10px;">
        <input id="kwNewInput" class="text-input" placeholder="">
        <button class="add-mini" id="kwAddBtn" style="white-space:nowrap;">新增</button>
      </div>
      <div class="field-label" style="margin-top:18px;">新增一個屬於自己的分類</div>
      <div class="row">
        <input id="kwNewCategoryInput" class="text-input" placeholder="">
        <button class="add-mini" id="kwAddCategoryBtn" style="white-space:nowrap;">新增分類</button>
      </div>
      <label class="field-label">分類顏色</label>
      <div class="color-picker-row">
        <div class="swatch-list" id="kwSwatchList"></div>
        <input type="color" id="kwColorPicker" class="color-well" value="${newCategoryColor}" title="用滑動式調色盤自訂顏色">
        <input type="text" id="kwColorHex" class="text-input color-hex-input" placeholder="" maxlength="7" value="${newCategoryColor}">
      </div>
      <label class="checkbox-label">
        <input type="checkbox" id="kwNewCategoryPL" checked>
        <span>計入本月支出/收入統計</span>
      </label>
      <p class="hint-text" id="kwNewCategoryHint"></p>
      <div class="modal-actions">
        <button class="btn-save" id="kwDone" style="flex:1;">完成</button>
      </div>`;
    modalOverlay.classList.add("open");

    const kwTypeToggle = modalBody.querySelector("#kwType");
    const categorySelect = modalBody.querySelector("#kwCategorySelect");
    const settingsEl = modalBody.querySelector("#kwCategorySettings");
    const defaultChipsEl = modalBody.querySelector("#kwDefaultChips");
    const customChipsEl = modalBody.querySelector("#kwCustomChips");
    const newInput = modalBody.querySelector("#kwNewInput");
    const newCategoryInput = modalBody.querySelector("#kwNewCategoryInput");
    const newCategoryHint = modalBody.querySelector("#kwNewCategoryHint");
    const swatchListEl = modalBody.querySelector("#kwSwatchList");
    const colorPicker = modalBody.querySelector("#kwColorPicker");
    const colorHex = modalBody.querySelector("#kwColorHex");
    const newCategoryPLCheckbox = modalBody.querySelector("#kwNewCategoryPL");

    function categoryList() {
      return kwType === "income" ? allIncomeCategories() : allCategories();
    }
    function customCategoryList() {
      return kwType === "income" ? state.customIncomeCategories : state.customCategories;
    }
    function customStore() {
      return kwType === "income" ? state.incomeCategoryKeywords : state.categoryKeywords;
    }

    function renderCategorySelect() {
      categorySelect.innerHTML = categoryList().map(c => `<option value="${c.key}">${c.key}</option>`).join("");
    }

    // 新增分類要選色的色盤：一排固定的莫蘭迪色票，點一下就選定，選中的
    // 那個會有外框標示；跟旁邊的滑動式調色盤（<input type="color">）跟
    // 手動輸入色號的文字框三個互相同步，不管用哪一種方式選，另外兩個
    // 都會跟著更新。
    function renderSwatches() {
      swatchListEl.innerHTML = CUSTOM_CATEGORY_PALETTE.map(c => `
        <button type="button" class="swatch ${c.toLowerCase() === newCategoryColor.toLowerCase() ? "selected" : ""}" data-color="${c}" style="background:${c};" aria-label="選擇顏色 ${c}"></button>
      `).join("");
      swatchListEl.querySelectorAll("[data-color]").forEach(btn => {
        btn.addEventListener("click", () => {
          newCategoryColor = btn.getAttribute("data-color");
          colorPicker.value = newCategoryColor;
          colorHex.value = newCategoryColor;
          renderSwatches();
        });
      });
    }

    colorPicker.addEventListener("input", () => {
      newCategoryColor = colorPicker.value;
      colorHex.value = newCategoryColor;
      renderSwatches();
    });
    colorHex.addEventListener("input", () => {
      const v = colorHex.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(v)) {
        newCategoryColor = v;
        colorPicker.value = v;
        renderSwatches();
      }
    });

    // 選好的分類（不管內建還是自訂）都可以在這裡調整「計入損益」；
    // 自訂分類另外多了改顏色跟刪除分類的功能——內建分類的顏色是寫死
    // 在 CSS 色票裡的莫蘭迪主色，維持整體配色一致，不開放更改。
    function renderCategorySettings() {
      const key = categorySelect.value;
      const cat = categoryList().find(c => c.key === key);
      if (!cat) { settingsEl.innerHTML = ""; return; }
      const isCustom = customCategoryList().some(c => c.key === key);
      const pl = countsTowardPL(key, kwType);

      let html = `
        <label class="checkbox-label" style="margin-top:10px;">
          <input type="checkbox" id="kwPLToggle" ${pl ? "checked" : ""}>
          <span>計入本月支出/收入統計</span>
        </label>`;
      if (isCustom) {
        html += `
          <label class="field-label">分類顏色</label>
          <div class="color-picker-row">
            <input type="color" id="kwEditColorPicker" class="color-well" value="${cat.color}">
            <input type="text" id="kwEditColorHex" class="text-input color-hex-input" maxlength="7" value="${cat.color}">
          </div>
          <button class="add-mini secondary" id="kwDeleteCategoryBtn" style="margin-top:10px;">🗑 刪除「${escapeHtml(key)}」這個自訂分類</button>`;
      }
      settingsEl.innerHTML = html;

      settingsEl.querySelector("#kwPLToggle").addEventListener("change", (e) => {
        if (!state.categoryPLOverrides) state.categoryPLOverrides = {};
        state.categoryPLOverrides[categoryPLKey(key, kwType)] = e.target.checked;
        saveState(state);
        renderChart();
        renderHome();
      });

      if (isCustom) {
        const editPicker = settingsEl.querySelector("#kwEditColorPicker");
        const editHex = settingsEl.querySelector("#kwEditColorHex");
        editPicker.addEventListener("input", () => {
          cat.color = editPicker.value;
          editHex.value = editPicker.value;
          saveState(state);
          renderChart();
        });
        editHex.addEventListener("input", () => {
          const v = editHex.value.trim();
          if (/^#[0-9a-fA-F]{6}$/.test(v)) {
            cat.color = v;
            editPicker.value = v;
            saveState(state);
            renderChart();
          }
        });
        settingsEl.querySelector("#kwDeleteCategoryBtn").addEventListener("click", () => {
          const list = customCategoryList();
          const idx = list.findIndex(c => c.key === key);
          if (idx !== -1) list.splice(idx, 1);
          renderCategorySelect();
          renderCategorySettings();
          renderChips();
          saveState(state);
          renderChart();
          renderHome();
        });
      }
    }

    function renderChips() {
      const key = categorySelect.value;
      const cat = categoryList().find(c => c.key === key);
      defaultChipsEl.innerHTML = (cat ? cat.keywords : [])
        .map(k => `<span class="chip default">${escapeHtml(k)}</span>`).join("")
        || `<span class="chip-empty">（無）</span>`;

      const custom = (customStore()[key] || []);
      customChipsEl.innerHTML = custom.length
        ? custom.map(k => `<span class="chip">${escapeHtml(k)}<button data-remove-kw="${escapeAttr(k)}">✕</button></span>`).join("")
        : `<span class="chip-empty">還沒有新增自訂關鍵字</span>`;

      customChipsEl.querySelectorAll("[data-remove-kw]").forEach(btn => {
        btn.addEventListener("click", () => {
          const kw = btn.getAttribute("data-remove-kw");
          customStore()[key] = (customStore()[key] || []).filter(k => k !== kw);
          renderChips();
          saveState(state);
        });
      });
    }

    kwTypeToggle.addEventListener("click", (e) => {
      const btn = e.target.closest(".type-btn");
      if (!btn) return;
      kwType = btn.getAttribute("data-type");
      kwTypeToggle.querySelectorAll(".type-btn").forEach(b => b.classList.toggle("active", b === btn));
      renderCategorySelect();
      renderCategorySettings();
      renderChips();
    });

    categorySelect.addEventListener("change", () => {
      renderCategorySettings();
      renderChips();
    });

    modalBody.querySelector("#kwAddBtn").addEventListener("click", () => {
      const kw = newInput.value.trim();
      if (!kw) return;
      const key = categorySelect.value;
      const store = customStore();
      if (!store[key]) store[key] = [];
      if (!store[key].includes(kw)) store[key].push(kw);
      newInput.value = "";
      renderChips();
      saveState(state);
    });

    newInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); modalBody.querySelector("#kwAddBtn").click(); }
    });

    // 新增一整個分類（不是關鍵字）：給名稱、用色盤/調色盤/色號選好的
    // 顏色、要不要計入損益，加進去之後直接選到它，方便馬上接著幫它加
    // 關鍵字。
    modalBody.querySelector("#kwAddCategoryBtn").addEventListener("click", () => {
      const name = newCategoryInput.value.trim();
      if (!name) return;
      if (categoryList().some(c => c.key === name)) {
        newCategoryHint.textContent = `「${name}」已經是一個分類了`;
        return;
      }
      const list = customCategoryList();
      const pl = newCategoryPLCheckbox.checked;
      list.push({ key: name, color: newCategoryColor, keywords: [], countsTowardPL: pl });
      customStore()[name] = [];
      newCategoryInput.value = "";
      newCategoryHint.textContent = "";
      // 下一個新分類預設顏色換下一個色票，選過的顏色不會一直重複。
      newCategoryColor = CUSTOM_CATEGORY_PALETTE[list.length % CUSTOM_CATEGORY_PALETTE.length];
      colorPicker.value = newCategoryColor;
      colorHex.value = newCategoryColor;
      newCategoryPLCheckbox.checked = true;
      renderSwatches();
      renderCategorySelect();
      categorySelect.value = name;
      renderCategorySettings();
      renderChips();
      saveState(state);
      renderChart();
    });

    newCategoryInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); modalBody.querySelector("#kwAddCategoryBtn").click(); }
    });

    modalBody.querySelector("#kwDone").addEventListener("click", closeModal);

    renderCategorySelect();
    renderSwatches();
    renderCategorySettings();
    renderChips();
  }

  /* ================= 使用說明 =================
     左上角「拾光記帳」旁邊的 ⓘ 按鈕，點開是一份純瀏覽用的說明文件，
     照分頁順序把每個功能講一遍，之後新增功能記得回來這裡補一段。 */
  document.getElementById("guideBtn").addEventListener("click", openGuideModal);

  // 最後一段「有沒有雲端同步」看 cloudApi 有沒有初始化成功來決定內容：
  // 在 Claude Artifact 裡打開，cloudApi 是真的有東西，講同步；單獨存成
  // 檔案或部署成一般網頁打開，cloudApi 是 null，改成純粹的備份提醒。
  // 這樣同一份程式碼不管部署在哪裡，這段文字都會自動對，不用手動維護
  // 兩個版本。
  function guideSyncSection() {
    if (cloudApi) {
      return `
        <h4>☁ 同步與備份</h4>
        <ul>
          <li>右上角顯示「☁ 雲端同步中」代表資料會自動同步，同一個連結在不同裝置打開都會看到最新資料</li>
          <li>還是建議定期用「資料管理」的匯出功能備份一份文字，多一層保障</li>
        </ul>`;
    }
    return `
      <h4>💾 備份提醒</h4>
      <ul>
        <li>建議每隔一段時間（例如每 3 個月）就用「資料管理」裡的匯出功能備份一次文字紀錄</li>
        <li>資料是存在這個瀏覽器裡的，請不要清除瀏覽器的快取／瀏覽資料，清掉的話記帳資料會一起消失、無法復原</li>
      </ul>`;
  }

  function openGuideModal() {
    modalBody.innerHTML = `
      <h3>使用說明</h3>
      <div class="guide-content">
        <h4>🏠 首頁：快速記一筆</h4>
        <ul>
          <li>上方切換「支出」／「收入」</li>
          <li>打「花費項目」文字，系統會自動判斷分類（看得懂關鍵字），判斷不準或想加新分類，去「⚙ 管理分類」自己調整</li>
          <li>選擇支付方式：現金、銀行帳戶、信用卡（收入不能存進信用卡，所以收入只會看到現金跟銀行帳戶）</li>
          <li>用信用卡付的支出，會先算進那張卡「已刷卡未出帳」，等結帳日到了才會轉成「本期應繳」</li>
          <li>「本月生活支出/生活收入/生活結餘」只統計一般生活開銷，不含投資、調整、代墊款收入；投資的資金流出入另外在「圖表」分頁的「本月投資資金流向」看，兩者分開算，不會互相影響</li>
          <li>切到「收入」會看到「這是代墊款收入」勾選框，隨時可以自己手動勾，不是只有偵測到「還款」「朋友還款」「代墊還款」之類的關鍵字才會出現；勾選後可以選要抵減哪個生活支出分類（選填），沒選的話之後能在「歷史記帳紀錄」補選。代墊款收入不是真正的收入，不會讓一般收入虛增</li>
          <li>「信用卡還款」「房貸還款」之類的文字不會被誤判成代墊款收入——這類排除關鍵字的優先級比「還款」更高</li>
          <li>勾選「一次新增多筆」：每筆只會先加進下面的待確認清單，完全不會發布出去，所以連續記一長串不會被中途的雲端同步打斷；全部記完按「確認新增全部」，開一個視窗整批看一次，打錯的點 ✎ 修改、不要的點 ✕ 移除，都沒問題再按視窗裡的「確認新增全部」，才會一次記進去、只發布這一次</li>
        </ul>

        <h4>📊 圖表</h4>
        <ul>
          <li>支出、收入分開各一個圓餅圖，用左右箭頭切換月份，兩張圖都只看一般生活收支，不含投資、調整、代墊款收入</li>
          <li>如果有代墊款收入指定抵減某個分類，那個分類的圖表金額會自動扣掉代墊款收入（例如餐飲花 1000、朋友還 500，圖表上餐飲只會顯示 500）</li>
          <li>點圖例裡任一分類，可以看那個月這個分類底下的逐筆明細，有代墊款收入的話上面會列出原始支出／代墊款收入／實際支出的對照</li>
          <li>「本月投資資金流向」只看投資的資金流入/流出總額，不追蹤持有哪些股票或目前市值（部位變動快，不適合在這裡追蹤）</li>
          <li>「調整」這種只是校正餘額用的分類，不算進任何統計，也不會出現在圖表裡</li>
        </ul>

        <h4>🏦 帳戶</h4>
        <ul>
          <li>「現金」固定釘在最上面、不能刪除</li>
          <li>每個帳戶（含現金）都可以點 ✎「調整餘額」：輸入實際餘額後，系統自動算出差額，用「調整」分類記一筆支出/收入校正帳面（不列入支出/收入統計），新舊餘額相同不會重複記錄</li>
          <li>可以新增多個銀行帳戶，帳戶之間可以互轉（不算支出也不算收入）</li>
          <li>「資料管理」：把記帳紀錄整理成文字複製保存，也可以在保存好之後清空舊紀錄（帳戶、卡片、待辦、分類設定都不會被清掉）；建議每 3 個月備份一次，也別清瀏覽器快取</li>
          <li>「📜 歷史記帳紀錄」列出全部紀錄，點 ✎ 可以直接修改項目、金額、支付方式、日期，甚至把不小心記錯的支出/收入互改，不用刪掉重新輸入</li>
          <li>「🔍 檢查可能的代墊款收入」會列出既有「其他收入」裡文字看起來像代墊款、但還沒被改成「代墊款收入」分類的舊紀錄，可以逐筆或一次全部改過去，也可以忽略（忽略後不會再被列出來）；不會自動改任何舊資料</li>
        </ul>

        <h4>💳 信用卡</h4>
        <ul>
          <li>新增卡片時分別填「本期應繳」跟「已刷卡未出帳」，結帳日一到系統會自動把未出帳金額併入應繳金額</li>
          <li>按「✓ 已繳款」記一筆繳款，可以選「全部」或「自訂金額」，再選用什麼方式繳</li>
        </ul>

        <h4>📝 待辦（週期性繳費）</h4>
        <ul>
          <li>「代墊款」：可以記「他欠我」也可以記「我欠他」，對象從選單選過去用過的名字就好，不用每次重打；同一個人欠來欠去，系統會自動兩個方向互相抵銷算出淨額。點名字旁的勾選框結清：淨額他欠你比較多就走收款流程（選收款方式、可選抵減哪個生活支出分類，記一筆代墊款收入），淨額你欠他比較多就走付款流程（選付款方式，記一筆代墊款支出），剛好抵銷則不用選金流，兩者都不計入一般生活收支統計；結清時可以按「📋 匯出明細」把這筆帳整理成文字複製給對方看，清單上也隨時能單獨匯出某個對象的明細；勾錯了，跟其他交易一樣到「歷史記帳紀錄」把那筆還款/付款紀錄刪掉，代墊款項目會自動還原</li>
          <li>新增固定要繳的項目，設定每月幾號重置為未繳納</li>
          <li>可以選「手動勾選」（自己按已繳、選付款方式）或「自動扣款」（先設定好扣款方式跟要扣到哪個月，時間一到系統自動記一筆，不用自己按）</li>
          <li>「本月帳戶水位提醒」會自動加總這個月每個帳戶會被自動扣款/定期定額扣走多少錢，提醒你那個帳戶至少要留多少</li>
          <li>「每月定期定額」是另外一份清單，專門給投資用：設定股票代號、預設金額、扣款帳戶，扣款後按一下、自己填實際扣了多少（常會有零頭差異），會自動記一筆分類為「投資」的支出</li>
        </ul>

        <h4>⚙ 管理分類</h4>
        <ul>
          <li>可以幫既有分類新增自訂關鍵字，讓自動判斷更準；「投資」分類的關鍵字（含「期貨」）優先判斷，不會被其他分類的關鍵字搶走</li>
          <li>也可以整個新增自己的分類，用色票、滑動調色盤或直接輸入色號自訂顏色</li>
          <li>每個分類（內建、自訂都可以）都能設定「是否計入本月支出/收入統計」；「投資」「調整」「代墊款收入」「代墊款支出」一律獨立統計、不會出現在生活收支或圖表裡，這裡的開關對這四個沒有作用</li>
        </ul>

        ${guideSyncSection()}
      </div>
      <div class="modal-actions">
        <button class="btn-save" id="guideCloseBtn" style="flex:1;">知道了</button>
      </div>`;
    modalOverlay.classList.add("open");
    modalBody.querySelector("#guideCloseBtn").addEventListener("click", closeModal);
  }

  /* ================= 分頁切換 ================= */
  document.querySelectorAll(".nav-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const tab = btn.getAttribute("data-tab");
      document.querySelectorAll(".nav-btn").forEach(b => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".tab-panel").forEach(p => p.classList.toggle("active", p.id === `tab-${tab}`));
      // 切分頁時捲回最上面，避免停在上個分頁的捲動位置：手機版捲動是在
      // .content 內部（見 style.css 的手機 media query），桌機預覽版
      // 捲動的是整個視窗，兩個都重置才能涵蓋兩種情況。
      const contentEl = document.querySelector(".content");
      if (contentEl) contentEl.scrollTop = 0;
      window.scrollTo({ top: 0, behavior: "instant" });

      const titles = {
        home: "今天想記點什麼？",
        chart: "看看這個月花去哪了",
        accounts: "帳戶總覽",
        cards: "信用卡管理",
        checklist: "本月固定支出"
      };
      document.getElementById("pageTitle").textContent = titles[tab] || "拾光記帳";
    });
  });

  /* ================= 初始化 ================= */
  function initDate() {
    const now = new Date();
    const days = ["日","一","二","三","四","五","六"];
    document.getElementById("todayDate").textContent =
      `${now.getMonth() + 1}/${now.getDate()} 週${days[now.getDay()]}`;
  }

  initDate();
  renderPaymentOptions(paymentSelect, { excludeCards: entryType === "income" });
  renderHome();
  renderChart();
  renderAccounts();
  renderCards();
  renderRecurring();
  renderDca();
  renderReceivables();
  renderWaterLevel();
  embedStateInDom(state);

  initCloud();

  /* ---------------- PWA：註冊 Service Worker（離線快取） ----------------
     只有一般網頁環境（例如 GitHub Pages）才有意義；Claude Artifact
     環境沒有 sw.js 這個檔案可以註冊，失敗會被下面的 catch 靜默吸收。 */
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").catch(() => {
        /* 開發環境或不支援時靜默略過，不影響一般網頁使用 */
      });
    });
  }

})();
