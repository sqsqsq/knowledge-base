export class Portal {
  constructor(request, journal) {
    this.request = request;
    this.journal = journal;
  }

  save(link) {
    return this.request('cards', 'bind', { link });
  }

  open(link, caseId, channel) {
    const send = this.request;
    const saved = send('cards', 'bind', { link });
    this.journal.request('pay', 'enroll');
    return send('pay', 'enroll', { linkId: saved.id, caseId, channel });
  }
}
