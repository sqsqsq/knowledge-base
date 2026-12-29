import { requireThat } from './fs.mjs';

export function parseFlags(args, values, switches) {
  const result = Object.create(null);
  for (let index = 0; index < args.length; index++) {
    const token = args[index];
    const key = token.startsWith('--') ? token.slice(2) : null;
    requireThat(key && result[key] === undefined && (values.includes(key) || switches.includes(key)),
      'Unknown or repeated option: ' + token);
    if (switches.includes(key)) result[key] = true;
    else {
      const value = args[++index];
      requireThat(value && !value.startsWith('--'), 'Supply a value for ' + token);
      result[key] = value;
    }
  }
  return result;
}
