import type { Scan } from '../../knowledge/reconstruction/inventory.mjs';
import type { UseCheckPosition } from '../../ports/use-check.mjs';
import type { Takes } from '../../knowledge/reconstruction/source-relations.mjs';
import { sourceProbes, type SourceAnchorHints } from '../../knowledge/reconstruction/source-discovery.mjs';

export type SourceDiscoveryInput = {
  goal: string;
  anchor?: UseCheckPosition;
  anchors?: readonly UseCheckPosition[];
  anchorHints?: SourceAnchorHints;
  excludeIds?: ReadonlySet<string>;
  relation?: string;
  scan?: Scan;
  excerpts: readonly { position: UseCheckPosition; content: string; ref?: string }[];
  limit: number;
  /** Whether the file of a call takes this name from the file that defines it. */
  takes?: Takes;
};

export function discoverSourceProbes(input: SourceDiscoveryInput) {
  return sourceProbes(input);
}
