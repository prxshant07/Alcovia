import { initAdapter } from './src/db/sqliteAdapter';

beforeAll(async () => {
  await initAdapter();
});