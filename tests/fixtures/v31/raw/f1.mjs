export function connect(registry) {
  return (service, operation, body) => registry.find([service, operation])?.(body) ?? 'UNMATCHED';
}
