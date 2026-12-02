import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlaylistEntry, VodItem } from '../../types';

const { catalogMock } = vi.hoisted(() => ({
  catalogMock: {
    loadVodCategories: vi.fn(),
    loadSeriesCategories: vi.fn(),
    loadVodStreams: vi.fn(),
    loadSeries: vi.fn(),
    loadAllVodStreams: vi.fn(),
    loadAllSeries: vi.fn(),
  },
}));
vi.mock('../xtream-catalog', () => catalogMock);

import { ParentalControlService } from '../parental-control';
import { StorageService } from '../storage-service';
import { askCatalogCategories, askMovies } from './catalog-source';

const account: PlaylistEntry = {
  id: 'x1', name: 'X', url: 'http://host:8080', source: 'xtream', xtream: { username: 'u', password: 'p' },
};
const vod = (id: string, categoryId: string): VodItem => ({
  accountId: 'x1', streamId: id, name: `Movie ${id}`, poster: '', rating: '', categoryId, containerExtension: 'mp4',
});
const signal = new AbortController().signal;

describe('catalog-source', () => {
  afterEach(() => vi.restoreAllMocks());

  it('never names a locked category, whatever the session', async () => {
    catalogMock.loadVodCategories.mockResolvedValue([{ id: '1', name: 'Cat A' }, { id: '2', name: 'Cat B' }]);
    catalogMock.loadSeriesCategories.mockResolvedValue([]);
    vi.spyOn(ParentalControlService, 'enabled', 'get').mockReturnValue(true);
    vi.spyOn(ParentalControlService, 'concealing', 'get').mockReturnValue(false);
    vi.spyOn(ParentalControlService, 'parentsLocked').mockImplementation(parents => (
      parents.some(parent => parent.kind !== 'live-group' && parent.categoryId === '2')
    ));
    expect((await askCatalogCategories(account, signal)).names).toEqual(['Cat A']);
  });

  it('filters the catalog Search holds without loading it again', async () => {
    const categories = { names: ['Cat A'], movies: new Map([['Cat A', ['1']]]), series: new Map() };
    const movies = await askMovies(account, categories, ['Cat A'], [vod('10', '1'), vod('11', '2')], signal);
    expect(movies.map(item => item.streamId)).toEqual(['10']);
    expect(catalogMock.loadVodStreams).not.toHaveBeenCalled();
  });

  // Fork: never per category; one cached whole catalog instead.
  it('reads the whole catalog once instead of loading each category', async () => {
    catalogMock.loadAllVodStreams.mockResolvedValue([vod('10', '1'), vod('11', '2'), vod('12', '3')]);
    const categories = { names: ['Cat A'], movies: new Map([['Cat A', ['1', '3']]]), series: new Map() };
    const movies = await askMovies(account, categories, ['Cat A'], null, signal);
    expect(movies.map(item => item.streamId)).toEqual(['10', '12']);
    expect(catalogMock.loadAllVodStreams).toHaveBeenCalledTimes(1);
    expect(catalogMock.loadVodStreams).not.toHaveBeenCalled();
  });

  it('finds nothing when the whole catalog fails, with no request per category', async () => {
    catalogMock.loadAllVodStreams.mockRejectedValue(new Error('Network'));
    const categories = { names: ['Cat A'], movies: new Map([['Cat A', ['1', '2']]]), series: new Map() };
    expect(await askMovies(account, categories, ['Cat A'], null, signal)).toEqual([]);
    expect(catalogMock.loadVodStreams).not.toHaveBeenCalled();
  });

  it('neither names Arabic categories nor returns Arabic titles while Hide Arabic is on', async () => {
    vi.spyOn(StorageService, 'getHideArabic').mockReturnValue(true);
    vi.spyOn(ParentalControlService, 'enabled', 'get').mockReturnValue(false);
    catalogMock.loadVodCategories.mockResolvedValue([{ id: '1', name: 'Cat A' }, { id: '2', name: 'أفلام' }]);
    catalogMock.loadSeriesCategories.mockResolvedValue([]);
    const categories = await askCatalogCategories(account, signal);
    expect(categories.names).toEqual(['Cat A']);
    const arabic = { ...vod('11', '1'), name: 'فيلم' };
    const movies = await askMovies(account, categories, ['Cat A'], [vod('10', '1'), arabic], signal);
    expect(movies.map(item => item.streamId)).toEqual(['10']);
  });
});
