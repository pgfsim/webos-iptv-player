// Fork: the app's large caches, kept as files by the bundled service, which
// has no browser storage quota. The app opens the store over Luna and then
// reads and writes it over loopback HTTP.

export const FILE_STORE_OPEN_METHOD = 'openFileStore';

// GET, PUT, and DELETE `<url><name>`; DELETE `<url>?prefix=<p>&keep=<k>`
// removes every file whose name starts with p and not with k.
export const FILE_STORE_ROUTE = '/f/';

export function isFileStoreName(name: unknown): name is string {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9.-]{0,199}$/.test(name);
}

export function isFileStorePrefix(prefix: unknown): prefix is string {
  return typeof prefix === 'string' && /^[a-z0-9.-]{0,200}$/.test(prefix);
}
