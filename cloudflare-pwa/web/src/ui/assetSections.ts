const COLLAPSED_KEY = 'finance_assets_collapsed_v1';
const preferences = new Map<string, boolean>();
const openedByEntry = new Set<string>();

try {
  const saved: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '{}');
  if (saved && typeof saved === 'object') {
    for (const [id, value] of Object.entries(saved)) {
      if (typeof value === 'boolean') preferences.set(id, value);
    }
  }
} catch {
  // Fall back to the automatic defaults.
}

export function bindAssetSections(): void {
  document.querySelectorAll<HTMLDetailsElement>('#tab-assets > details.asset-section').forEach((section) => {
    section.querySelector('summary')?.addEventListener('click', () => {
      openedByEntry.delete(section.id);
      preferences.set(section.id, section.open);
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(Object.fromEntries(preferences)));
      } catch {
        // Keep this session's preference even when localStorage is unavailable.
      }
    });
  });
}

export function renderAssetSection(id: string, emptySummary = ''): void {
  const section = document.getElementById(id) as HTMLDetailsElement;
  const description = section.querySelector<HTMLElement>('.asset-section-description')!;
  description.textContent = emptySummary;
  section.open = openedByEntry.has(id) || !(preferences.get(id) ?? Boolean(emptySummary));
}

export function openAssetSection(target: HTMLElement): void {
  const section = target.closest<HTMLDetailsElement>('details.asset-section');
  if (!section) return;
  openedByEntry.add(section.id);
  section.open = true;
}
