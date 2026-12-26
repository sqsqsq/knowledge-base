import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export function preciseReadback({ file, project, open, assemble, fetch, catalog, available = () => true }) {
  const prepared = new Map();
  const load = snapshot => JSON.parse(readFileSync(file(snapshot), 'utf8'));
  function prepareReadback(draft) {
    const projection = project(draft);
    const { snapshot } = projection.view;
    prepared.set(snapshot, projection);
    if (!available()) return;
    if (existsSync(file(snapshot))) assert.equal(load(snapshot).digest,projection.digest);
    else writeFileSync(file(snapshot),JSON.stringify(projection) + '\n',{ flag:'wx' });
  }
  const readback = {
    commitment: 'independent',
    exact(request) {
      const snapshot = request.projectionSnapshot;
      const expected = prepared.get(snapshot);
      if (!available() || !expected || !existsSync(file(snapshot))) return;
      const query = open([file(snapshot)]);
      const pin = { target:request.target, audience:request.audience, snapshot };
      const access = { withdrawn:[] };
      if (!query({ ...pin, access, select:{ kind:'inspect' } })?.complete || load(snapshot).digest !== expected.digest) return;
      const members = query({ ...pin, access, select:{ kind:'member',
        refs:[...request.members.map(member => member.object), ...request.removed] } });
      if (!members?.complete || members.events.some(event => event.kind === 'member' && request.removed.includes(event.value.member.id))) return;
      for (const page of request.members) {
        const identity = { object:page.object, version:page.revision, digest:page.digest, count:page.parts };
        const actual = assemble(identity, fetch(identity));
        if (actual.mismatch || actual.missing?.length || !members.events.some(event => event.kind === 'member' &&
            event.value.member.id === page.object && event.value.origin.revision === page.revision)) return;
      }
      catalog.set(snapshot, expected);
      return { ...request, proof:expected.digest, coverage:['body','clauses','evidence','forward','reverse','directory'] };
    },
  };
  return { prepareReadback, readback };
}
