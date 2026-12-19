import { getStore } from '@netlify/blobs';
import { createBlobRepo } from '../../server/blob-repo.js';
import { createJobHandler } from '../../server/netlify-handlers.js';

export default createJobHandler({
  getRepo: () => createBlobRepo(getStore({ name: 'greencode', consistency: 'strong' })),
});

export const config = { background: true };
