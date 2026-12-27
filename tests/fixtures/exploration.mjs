// These sources are scanned as data. Importing the first one as code is a test failure.
export const sender = `throw new Error('Fixture source is data');
export function replay(lane, record, repo) {
  if (lane === 'archive') return 'QUEUED';
  record.flag = 'staged'; repo.save(record);
  return 'QUEUED';
}

export function deliver(bus, binTag) {
  const label = binTag;
  bus.post({type: 'crate.move.v1', binTag: label});
  return 'MOVED';
}

export function deliverReservation(bus, reservationTag) {
  bus.post({type: 'crate.move.v1', binTag: reservationTag});
  return 'MOVED';
}
`;

export const receiver = `Attachment crate.move.v1
Keep the incoming binTag as receipt tag.
The literal 'QUEUED' in the audit trail is only a recorded label.
`;

export const excluded = 'crate.move.v1 with PRIVATE-HEADER';
