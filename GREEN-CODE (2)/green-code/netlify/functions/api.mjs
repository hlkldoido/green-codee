import { getStore } from '@netlify/blobs';
import { createBlobRepo } from '../../server/blob-repo.js';
import { createApiHandler } from '../../server/netlify-handlers.js';

export default createApiHandler({
  getRepo: () => createBlobRepo(getStore({ name: 'greencode', consistency: 'strong' })),
});

export const config = { path: '/api/*' };
