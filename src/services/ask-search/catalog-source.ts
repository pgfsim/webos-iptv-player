import type { PlaylistEntry, SeriesItem, VodItem } from '../../types';
import {
  loadAllSeries,
  loadAllVodStreams,
  loadSeriesCategories,
  loadVodCategories,
} from '../xtream-catalog';
import { hiddenAsArabic } from '../../utils/arabic-script';
import {
  isSeriesConcealed,
  isVodConcealed,
  ParentalControlService,
} from '../parental-control';

// Whatever the session, a locked category's name never leaves the device.
function categoryLocked(account: PlaylistEntry, kind: 'vod-category' | 'series-category', categoryId: string): boolean {
  return ParentalControlService.enabled
    && ParentalControlService.parentsLocked([{ kind, accountId: account.id, categoryId }]);
}

/** Category ids by name, for each catalog; a name can cover several ids. */
export interface AskCatalogCategories {
  names: string[];
  movies: Map<string, string[]>;
  series: Map<string, string[]>;
}

function byName(
  account: PlaylistEntry,
  kind: 'vod-category' | 'series-category',
  categories: Array<{ id: string; name: string }>,
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const category of categories) {
    const name = category.name.trim();
    if (!name) continue;
    if (categoryLocked(account, kind, category.id)) continue;
    // Fork: a category Hide Arabic hides is neither sent nor searched.
    if (hiddenAsArabic(name)) continue;
    const ids = map.get(name);
    if (ids) ids.push(category.id);
    else map.set(name, [category.id]);
  }
  return map;
}

/** The account's visible category names; a catalog that fails to load has none. */
export async function askCatalogCategories(
  account: PlaylistEntry,
  signal: AbortSignal,
): Promise<AskCatalogCategories> {
  const [vod, series] = await Promise.all([
    loadVodCategories(account, signal).catch(() => []),
    loadSeriesCategories(account, signal).catch(() => []),
  ]);
  const movies = byName(account, 'vod-category', vod);
  const shows = byName(account, 'series-category', series);
  const names: string[] = [];
  movies.forEach((_ids, name) => names.push(name));
  shows.forEach((_ids, name) => { if (!movies.has(name)) names.push(name); });
  return { names, movies, series: shows };
}

/** The categories still unlocked, as the rules stand now. */
export function unlockedCategories(account: PlaylistEntry, categories: AskCatalogCategories): AskCatalogCategories {
  const keep = (kind: 'vod-category' | 'series-category', map: Map<string, string[]>): Map<string, string[]> => {
    const kept = new Map<string, string[]>();
    map.forEach((ids, name) => {
      const open = ids.filter(id => !categoryLocked(account, kind, id));
      if (open.length) kept.set(name, open);
    });
    return kept;
  };
  const movies = keep('vod-category', categories.movies);
  const series = keep('series-category', categories.series);
  return { names: categories.names.filter(name => movies.has(name) || series.has(name)), movies, series };
}

/** The category ids the named categories cover. */
export function askCategoryIds(map: Map<string, string[]>, names: string[]): string[] {
  const ids: string[] = [];
  for (const name of names) ids.push(...(map.get(name) ?? []));
  return ids;
}

/**
 * The movies or series in the named categories: from the catalog Search
 * already holds, else from the whole cached catalog, without hidden items
 * either way.
 *
 * Fork: upstream loads each category instead, which on a large panel is
 * hundreds of requests; the fork never loads a catalog per category.
 */
async function itemsIn<T extends { categoryId: string; name: string }>(
  ids: string[],
  held: T[] | null,
  loadAll: () => Promise<T[]>,
  concealed: (item: T) => boolean,
): Promise<T[]> {
  const wanted = new Set(ids);
  if (!wanted.size) return [];
  const list = held ?? await loadAll().catch((): T[] => []);
  const concealing = ParentalControlService.concealing;
  return list.filter(item => wanted.has(item.categoryId)
    && !(concealing && concealed(item)) && !hiddenAsArabic(item.name));
}

export function askMovies(
  account: PlaylistEntry,
  categories: AskCatalogCategories,
  names: string[],
  held: VodItem[] | null,
  signal: AbortSignal,
): Promise<VodItem[]> {
  return itemsIn(
    askCategoryIds(categories.movies, names),
    held,
    () => loadAllVodStreams(account, signal),
    isVodConcealed,
  );
}

export function askSeries(
  account: PlaylistEntry,
  categories: AskCatalogCategories,
  names: string[],
  held: SeriesItem[] | null,
  signal: AbortSignal,
): Promise<SeriesItem[]> {
  return itemsIn(
    askCategoryIds(categories.series, names),
    held,
    () => loadAllSeries(account, signal),
    isSeriesConcealed,
  );
}
