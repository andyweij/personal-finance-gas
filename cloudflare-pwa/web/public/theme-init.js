/*
 * v2.12.0 外觀：在頁面畫出來之前套用「淺色／深色」設定，避免開啟時閃一下另一種顏色。
 * CSP 不允許 inline script，所以放在獨立檔案。邏輯與 web/src/ui/themeLogic.ts 的 applyTheme 相同
 * （儲存鍵 finance_theme、顏色 #F2F2F7 / #000000），之後由 main.ts 接手。
 */
(function () {
  var theme = 'system';
  try {
    theme = localStorage.getItem('finance_theme') || 'system';
  } catch (e) {
    /* blocked storage: follow the system */
  }
  if (theme !== 'light' && theme !== 'dark') return;
  document.documentElement.setAttribute('data-theme', theme);
  var color = theme === 'dark' ? '#000000' : '#F2F2F7';
  var metas = document.querySelectorAll('meta[name="theme-color"]');
  for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', color);
})();
