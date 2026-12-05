type Loader<T> = {
  load(): Promise<T>;
  current(): T | undefined;
};

let onLoadError = () => {};
export function bindDeferredUiRecovery(showRecovery: () => void): void {
  onLoadError = showRecovery;
  window.addEventListener('vite:preloadError', showRecovery);
}

export function lazyModule<T>(importModule: () => Promise<T>): Loader<T> {
  let loaded: T | undefined;
  let pending: Promise<T> | undefined;
  return {
    current: () => loaded,
    load() {
      pending ??= importModule().then((module) => {
        loaded = module;
        return module;
      }).catch((error: unknown) => {
        pending = undefined;
        onLoadError();
        throw error;
      });
      return pending;
    },
  };
}

function placeholder(): HTMLDivElement {
  const element = document.createElement('div');
  element.className = 'deferred-ui-placeholder';
  element.setAttribute('role', 'status');
  element.textContent = '載入中…';
  return element;
}

let modalLoads = 0;
export async function openDeferred<T>(loader: Loader<T>, open: (module: T) => void): Promise<void> {
  const loaded = loader.current();
  if (loaded) {
    open(loaded);
    return;
  }
  let indicator = document.getElementById('deferredUiStatus');
  if (!indicator) {
    indicator = placeholder();
    indicator.id = 'deferredUiStatus';
    document.body.appendChild(indicator);
  }
  modalLoads++;
  const module = await loader.load().catch(() => undefined);
  if (--modalLoads === 0) indicator.remove();
  if (module) open(module);
}

const latestRegionRender = new WeakMap<HTMLElement, symbol>();
export function renderDeferred<T>(
  region: HTMLElement,
  loader: Loader<T>,
  isActive: () => boolean,
  render: (module: T) => void,
): void {
  const loaded = loader.current();
  let indicator = region.querySelector(':scope > .deferred-ui-placeholder');
  if (loaded) {
    region.removeAttribute('data-deferred-loading');
    indicator?.remove();
    render(loaded);
    region.dispatchEvent(new Event('deferred-ui-ready'));
    return;
  }

  const task = Symbol();
  latestRegionRender.set(region, task);
  region.dataset.deferredLoading = '';
  if (!indicator) {
    indicator = placeholder();
    region.appendChild(indicator);
  }
  const status = indicator;
  status.textContent = '載入中…';
  void loader.load().then((module) => {
    if (latestRegionRender.get(region) !== task) return;
    region.removeAttribute('data-deferred-loading');
    status.remove();
    if (isActive()) render(module);
    region.dispatchEvent(new Event('deferred-ui-ready'));
  }, () => {
    if (latestRegionRender.get(region) === task) status.textContent = '載入失敗，請重新整理。';
  });
}

export function whenRegionReady(region: HTMLElement, callback: () => void): void {
  if (!region.hasAttribute('data-deferred-loading')) callback();
  else region.addEventListener('deferred-ui-ready', callback, { once: true });
}
