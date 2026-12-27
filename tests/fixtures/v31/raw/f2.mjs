export function connect(registry, settings) {
  return (service, operation, body) => {
    const usePartner = service === 'pay' && operation === 'enroll'
      && body.channel === 'gray' && settings.grayPartner;
    const effective = usePartner ? 'partner' : service;
    return registry.find([effective, operation])?.(body) ?? 'UNMATCHED';
  };
}
