export function allocate(benches) {
  const ready = benches.filter(bench => bench.open && !bench.isolated);
  return ready.length ? ready[0] : null;
}
