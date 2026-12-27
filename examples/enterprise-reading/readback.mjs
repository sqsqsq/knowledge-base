import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export function preciseReadback({ file, project, open, assemble, fetch, catalog, available = () => true,
  commitment = 'independent', search, read = (request, query) => query(request) }) {
  const readers = new Map();
  const load = snapshot => JSON.parse(readFileSync(file(snapshot), 'utf8'));
  function prepareReadback(draft) {
    const projection = project(draft);
    const { snapshot } = projection.view;
    catalog.set(snapshot, projection);
    if (!available()) return;
    if (existsSync(file(snapshot))) assert.equal(load(snapshot).digest,projection.digest);
    else writeFileSync(file(snapshot),JSON.stringify(projection) + '\n',{ flag:'wx' });
    if (!readers.has(snapshot)) readers.set(snapshot, open([file(snapshot)]));
  }
  const expected = pin => {
    const file = catalog.get(pin.snapshot);
    if (file?.view.target === pin.target && file.view.audience === pin.audience) return file;
  };
  const readback = {
    commitment,
    projection: {
      expected,
      query(request) {
        const query = readers.get(request.snapshot);
        if (available() && query) return read(request, query);
      },
    },
    search,
    exact(request) {
      const snapshot = request.projectionSnapshot;
      const projection = expected({ ...request, snapshot });
      if (!available() || !projection || !readers.has(snapshot)) return;
      for (const page of request.members) {
        const identity = { object:page.object, version:page.revision, digest:page.digest, count:page.parts };
        const actual = assemble(identity, fetch(identity));
        if (actual.mismatch || actual.missing?.length) return;
      }
      return { ...request, proof:projection.digest, coverage:['body','clauses','evidence','forward','reverse','directory'] };
    },
  };
  return { prepareReadback, readback };
}
