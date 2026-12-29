import { assembleEnterpriseAccess } from '../../api/enterprise-access.mjs';
import { serveJson } from '../../transport/stdio.mjs';
import { localReadingInstallation, readingRootVariable } from './installation.mjs';

if (process.argv.length !== 2) process.exitCode = 2;
else serveJson(assembleEnterpriseAccess(localReadingInstallation(process.env[readingRootVariable]).ports));
