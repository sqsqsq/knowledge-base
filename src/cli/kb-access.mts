import { serveInstalled } from '../api/access.mjs';

if (process.argv.length !== 2) process.exitCode = 2;
else serveInstalled(import.meta.url);
