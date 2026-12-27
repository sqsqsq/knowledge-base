import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { boundSource, framework } from './production-source.mjs';

const { root, args, operation, parameters = [], profile = {} } = JSON.parse(readFileSync(0, 'utf8'));
const api = name => import(pathToFileURL(join(root, 'kit', 'api', name + '.mjs')));
const { assemble } = await api('workspace');
const { assembleWorkspaceConventions } = await api('convention-workspace');
const { assembleConventionCollaboration } = await api('convention-collaboration');
const ports = profile.managed || profile.local ? { version: profile.version ?? 'test-source-observations',
  ...(profile.managed ? { sourceProvider: boundSource(profile, []) } : {}), ...framework(profile, []) } : undefined;

const host = {
  conventionWorkspaceV: 1,
  grant(pin, purpose) {
    if (profile.deny || profile.noExport && purpose === 'export') return;
    return { actor: 'test-author', scope: 'test-domain' };
  },
  disclose({ proposal }) {
    if (profile.noShare) return;
    return Object.fromEntries(proposal.evidence.map(({ reference }) => [reference,
      'review:' + createHash('sha256').update('synthetic-review' + reference).digest('hex')]));
  },
  ...(profile.project ? { projection: {
    version: profile.project,
    observe(material) {
      const sourceProof = material.evidence.find(row => row.id === material.site.evidence && 'origin' in row);
      if (!sourceProof) return;
      const raw = material.read(sourceProof.id);
      const data = raw && JSON.parse(raw);
      if (!data || data.format !== 'synthetic-registry') return;
      const known = value => ({ state: 'known', value, evidence: [sourceProof.id] });
      const support = [sourceProof.id];
      return {
        unit: data.unit,
        dimensions: data.dimensions,
        context: Object.fromEntries(Object.entries(data.conditions).map(([name, value]) => [name, known(value)])),
        fields: { key: known(data.key) },
        tables: { registry: {
          rows: data.registrations.map(row => ({ ...row, evidence: support })),
          closure: data.search === 'complete-ordered-key' && data.dynamic === false ?
            { sources: [sourceProof.at.source], enumeration: support, selection: support, exceptions: support } : undefined,
        } },
      };
    },
  } } : {}),
  use(pin, frame) {
    if (!profile.released) return { status: 'raw', reason: 'inactive' };
    const proof = frame.evidence.find(row => row.route === 'managed' && 'parents' in row);
    return { status: 'usable', pin: 'test-release', guidance: [],
      binding: { conventionV: 1, installation: 'test-release', processing: pin.processing,
        rules: [{ rule: profile.released, reference: 'test-reviewed-reference', evidence: proof ? [proof.id] : [] }] } };
  },
};

try {
  if (args) {
    const run = ports ? assemble(root, ports) : (await api('workspace')).bindLauncher(root, args[0]).run;
    console.log(JSON.stringify({ result: ports ? run(...args) : run(args[1]) }));
  } else {
    const workspace = assembleWorkspaceConventions(root, ports, host);
    if (operation === 'collaborate') {
      const collaboration = assembleConventionCollaboration({
        collaborationV: 1, localProposal: workspace.localProposal,
        accept({ id, topic, proposal }) { return { id, topic, received: proposal }; },
      });
      console.log(JSON.stringify({ result: await collaboration.submit(...parameters) }));
    } else {
      console.log(JSON.stringify({ result: await workspace[operation](...parameters) }));
    }
  }
} catch (error) {
  console.log(JSON.stringify({ error: error.result ?? 'unavailable', message: error.message }));
}
