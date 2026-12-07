// Apply the device appearance before first paint. Keep the keys and bar colors in sync with themePackLogic.ts.
(function () {
  var theme;
  var pack;
  var colors = {
    classic: { light: '#F2F2F7', dark: '#000000' },
    pug: { light: '#F8EFE5', dark: '#201613' },
    shiba: { light: '#FFF0F3', dark: '#24151D' },
    chen: { light: '#EDF4EF', dark: '#101E1C' },
  };
  try {
    theme = localStorage.getItem('finance_theme');
    pack = localStorage.getItem('finance_theme_pack');
  } catch (e) {
    /* blocked storage: use the defaults */
  }
  if (!Object.prototype.hasOwnProperty.call(colors, pack)) pack = 'classic';
  var root = document.documentElement;
  root.setAttribute('data-theme-pack', pack);
  var fixed = theme === 'light' || theme === 'dark';
  if (fixed) root.setAttribute('data-theme', theme);
  var metas = document.querySelectorAll('meta[name="theme-color"]');
  for (var i = 0; i < metas.length; i++) {
    var mode = (metas[i].getAttribute('media') || '').includes('dark') ? 'dark' : 'light';
    metas[i].setAttribute('content', colors[pack][fixed ? theme : mode]);
  }
})();
