import { serveGraph } from '../shared/worker.mjs';

serveGraph({
  validate: { method: 'POST', path: '/api/validate' },
  load: { method: 'POST', path: '/api/load' },
  reconcile: { method: 'POST', path: '/api/reconcile' },
});
