export function hold(repo, request) {
  repo.save(request);
  return 'OK';
}
