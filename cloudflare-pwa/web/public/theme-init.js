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
  // Pkg LS1: launch splash palette (from theme.zip), off switch, and one-shot MutationObserver image loader
  var launchOff = false;
  try {
    launchOff = localStorage.getItem('finance_launch_splash') === '0';
  } catch (e) {
    /* blocked storage: default to enabled */
  }
  if (launchOff) {
    root.setAttribute('data-launch-splash', 'off');
  } else {
    root.setAttribute('data-launching', '');
  }
  var isDark = fixed
    ? theme === 'dark'
    : Boolean(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  var launchPalettes = {
    classic: isDark
      ? { bg: '#1F1E1C', ink: '#F3F1EA', sub: '#A29F96', seal: '#DE8565' }
      : { bg: '#F8F4E8', ink: '#282624', sub: '#76746D', seal: '#C6613F' },
    pug: isDark
      ? { bg: '#1E1813', ink: '#F5ECE2', sub: '#B8A695', seal: '#E5A24A', soft: '#B08458' }
      : { bg: '#F8EFE5', ink: '#3B2C20', sub: '#7B6654', seal: '#C9822B', soft: '#D8A878' },
    shiba: isDark
      ? { bg: '#1F1518', ink: '#FCECEF', sub: '#C4A2AA', seal: '#EE8A63', soft: '#BD7E76' }
      : { bg: '#FFF0F3', ink: '#3D2429', sub: '#825F67', seal: '#D96B43', soft: '#E8A298' },
    chen: { bg: '#080F17', ink: '#F3F1EA', sub: '#D5D0C3', seal: '#DE8565' },
  };
  var lp = launchPalettes[pack];
  if (root.style && typeof root.style.setProperty === 'function') {
    root.style.setProperty('--launch-bg', lp.bg);
    root.style.setProperty('--launch-ink', lp.ink);
    root.style.setProperty('--launch-sub', lp.sub);
    root.style.setProperty('--launch-seal', lp.seal);
    if (lp.soft) root.style.setProperty('--launch-soft', lp.soft);
  }

  if (!launchOff && pack !== 'classic' && typeof MutationObserver === 'function') {
    try {
      var fallbackIcon = '/icons/icon-192.png';
      var bindSplashImages = function () {
        var selector = '[data-splash-pack="' + pack + '"] img[data-splash-src]:not([data-splash-bound])';
        var imgs = document.querySelectorAll(selector);
        for (var j = 0; j < imgs.length; j++) {
          (function (img) {
            img.setAttribute('data-splash-bound', '1');
            var targetSrc = img.getAttribute('data-splash-src');
            if (!targetSrc) return;
            var useFallback = img.getAttribute('data-splash-fallback') === '1';
            img.addEventListener('error', function () {
              if (useFallback && img.getAttribute('src') !== fallbackIcon) {
                img.src = fallbackIcon;
              }
            }, { once: true });
            img.src = targetSrc;
          })(imgs[j]);
        }
      };
      var splashObserver = new MutationObserver(function () {
        bindSplashImages();
        var splash = document.getElementById('launchSplash');
        // Wait until #launchSplash finishes parsing (i.e. #themeBgLayer follows it) before disconnecting
        if (splash && splash.nextElementSibling) {
          splashObserver.disconnect();
        }
      });
      splashObserver.observe(root, { childList: true, subtree: true });
      bindSplashImages();
      document.addEventListener('DOMContentLoaded', function () {
        bindSplashImages();
        splashObserver.disconnect();
      }, { once: true });
    } catch (e) {
      /* splash still plays and obeys CSS cap without images */
    }
  }
  // Pkg LS2 (SDD_ios_startup_image.md §5.2): insert apple-touch-startup-image links on iOS only
  var iosStartupDevices = [
    [375, 667, 2],
    [414, 736, 3],
    [375, 812, 3],
    [414, 896, 2],
    [414, 896, 3],
    [390, 844, 3],
    [428, 926, 3],
    [393, 852, 3],
    [430, 932, 3],
    [402, 874, 3],
    [440, 956, 3],
    [420, 912, 3],
  ];
  try {
    var nav = typeof navigator !== 'undefined' ? navigator : null;
    var isIos = Boolean(nav && (typeof nav.standalone === 'boolean' || /iPhone/.test(nav.userAgent || '')));
    var iosStartupOff = false;
    try {
      iosStartupOff = localStorage.getItem('finance_ios_startup_image') === '0';
    } catch (e) {
      /* blocked storage: default to enabled */
    }
    if (isIos && !iosStartupOff && document.head && typeof document.createElement === 'function') {
      var iosStartupVariants = pack === 'chen'
        ? [{ name: 'chen', scheme: '' }]
        : fixed
          ? [{ name: pack + '-' + theme, scheme: '' }]
          : [
              { name: pack + '-light', scheme: ' and (prefers-color-scheme: light)' },
              { name: pack + '-dark', scheme: ' and (prefers-color-scheme: dark)' },
            ];
      for (var d = 0; d < iosStartupDevices.length; d++) {
        var dev = iosStartupDevices[d];
        var pxW = dev[0] * dev[2];
        var pxH = dev[1] * dev[2];
        for (var v = 0; v < iosStartupVariants.length; v++) {
          var iv = iosStartupVariants[v];
          var startupLink = document.createElement('link');
          startupLink.setAttribute('rel', 'apple-touch-startup-image');
          startupLink.setAttribute(
            'media',
            'screen and (device-width: ' + dev[0] + 'px) and (device-height: ' + dev[1] + 'px) and (-webkit-device-pixel-ratio: ' + dev[2] + ') and (orientation: portrait)' + iv.scheme
          );
          startupLink.setAttribute('href', '/ios-startup/' + iv.name + '-' + pxW + 'x' + pxH + '.jpg');
          document.head.appendChild(startupLink);
        }
      }
    }
  } catch (e) {
    /* failure only omits startup image links */
  }
})();
