// Apply the device appearance before first paint. Keep the keys and bar colors in sync with themePackLogic.ts,
// and the App icon keys and paths in sync with appIconLogic.ts.
(function () {
  var theme;
  var pack;
  var icon;
  var colors = {
    classic: { light: '#F2F2F7', dark: '#000000' },
    pug: { light: '#F8EFE5', dark: '#201613' },
    shiba: { light: '#FFF0F3', dark: '#24151D' },
    chen: { light: '#EDF4EF', dark: '#101E1C' },
  };
  var icons = {
    classic: { dir: '/icons', manifest: '/manifest.webmanifest' },
    pug: { dir: '/icons/app/pug', manifest: '/manifest-pug.webmanifest' },
    shiba: { dir: '/icons/app/shiba', manifest: '/manifest-shiba.webmanifest' },
    chen: { dir: '/icons/app/chen', manifest: '/manifest-chen.webmanifest' },
    'pug-paint': { dir: '/icons/app/pug-paint', manifest: '/manifest-pug-paint.webmanifest' },
    'shiba-paint': { dir: '/icons/app/shiba-paint', manifest: '/manifest-shiba-paint.webmanifest' },
    'chen-paint': { dir: '/icons/app/chen-paint', manifest: '/manifest-chen-paint.webmanifest' },
  };
  var has = function (obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); };
  try {
    theme = localStorage.getItem('finance_theme');
    pack = localStorage.getItem('finance_theme_pack');
    icon = localStorage.getItem('finance_app_icon');
  } catch (e) {
    /* blocked storage: use the defaults */
  }
  // ?app_icon=<id>: lets Safari pick the icon before "Add to Home Screen" (its storage is separate from the installed app)
  try {
    var params = new URLSearchParams(location.search);
    var wanted = params.get('app_icon');
    if (wanted !== null) {
      if (has(icons, wanted)) {
        icon = wanted;
        try { localStorage.setItem('finance_app_icon', wanted); } catch (e) { /* still apply for this page */ }
      }
      params.delete('app_icon');
      var query = params.toString();
      history.replaceState(history.state, '', location.pathname + (query ? '?' + query : '') + location.hash);
    }
  } catch (e) {
    /* no URL support: keep the stored icon */
  }
  if (!has(colors, pack)) pack = 'classic';
  if (!has(icons, icon)) icon = 'classic';
  var root = document.documentElement;
  root.setAttribute('data-theme-pack', pack);
  var fixed = theme === 'light' || theme === 'dark';
  if (fixed) root.setAttribute('data-theme', theme);
  var metas = document.querySelectorAll('meta[name="theme-color"]');
  for (var i = 0; i < metas.length; i++) {
    var mode = (metas[i].getAttribute('media') || '').includes('dark') ? 'dark' : 'light';
    metas[i].setAttribute('content', colors[pack][fixed ? theme : mode]);
  }
  if (icon !== 'classic') {
    root.setAttribute('data-app-icon', icon);
    var dir = icons[icon].dir;
    var set = function (id, attr, value) {
      var link = document.getElementById(id);
      if (link) link.setAttribute(attr, value);
    };
    set('appManifestLink', 'href', icons[icon].manifest);
    set('appleTouchIconLink', 'href', dir + '/apple-touch-icon.png');
    set('faviconPngLink', 'href', dir + '/icon-192.png');
    set('faviconSvgLink', 'href', dir + '/icon-192.png');
    set('faviconSvgLink', 'type', 'image/png');
  }
})();
