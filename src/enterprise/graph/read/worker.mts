import { serveGraph } from '../shared/worker.mjs';

serveGraph({
  health: { method: 'GET', path: '/api/health' },
  query: { method: 'POST', path: '/api/query' },
});
