import { bindLauncher } from '../api/workspace.mjs';
import { runWorkspaceCli } from './workspace-entry.mjs';

runWorkspaceCli(bindLauncher);
