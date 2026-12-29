import type { Scan } from '../../knowledge/reconstruction/inventory.mjs';
import type { UseCheckPosition } from '../../ports/use-check.mjs';
import type { Takes } from '../../knowledge/reconstruction/source-relations.mjs';
import { exitDependencies } from '../../knowledge/reconstruction/exploration.mjs';
import type { EvidenceLocation } from '../../knowledge/reconstruction/model.mjs';
import { canonicalDigest } from '../../shared/values.mjs';
import type { UseCheckProbeSite, UseCheckSourceProbe } from '../../ports/use-check.mjs';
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

export const exitDependency = 'exit-dependency';

/** The exact cited exit carries these places independently of exploration ranking. */
export function exitDependencyProbes(scan: Scan | undefined, at: UseCheckPosition): UseCheckSourceProbe[] {
  const pair = (ref: EvidenceLocation, role: string): UseCheckProbeSite => ({
    source: ref.source, path: ref.path, lines: ref.lines, version: ref.version, digest: ref.digest, snapshot: at.snapshot, role,
  });
  const exits = exitDependencies(scan, at, { includeUnparsed: true });
  const sameLine = Map.groupBy(exits, exit => exit.site.lines);
  return exits.flatMap(({ site, column, conditions, operations, unresolved, unresolvedSites, unparsedExit }) => {
    const points = [...conditions.flatMap(({ site, holds, column }) => site ?
      [{ site, column, role: holds ? '进入条件为真' : '进入条件为假' }] : []),
    ...operations.map(({ site, column }) => ({ site, column, role: '路径上的动作' })),
    ...unresolvedSites.map(site => ({ site, column: undefined, role: '同一入口内尚待核对的原位' }))];
    const samePointLine = Map.groupBy(points, point => point.site.lines);
    const columnRole = (role: string, column: number | undefined, grouped = 0) =>
      column && grouped > 1 ? `${role}（第 ${column} 列）` : role;
    const end = pair(site, columnRole(unparsedExit ? '所引原句，路径未解析' : '所引出口', column, sameLine.get(site.lines)?.length));
    const path = conditions.map(({ holds, site, column }) => [holds, site?.lines, site?.digest, column]);
    const limits = ['按固定源文件核对这条已解析路径。'];
    if (unparsedExit) limits.push('原件出现 return 或 raise。已列条件是扫描到的前提，实际到达、返回或异常传播仍待核。');
    else if (unresolved || unresolvedSites.length) limits.push('此入口仍有未解析的范围；待核位置是否影响该出口须读原件确定。');
    if (!points.length && unresolved) return [{
      id: canonicalDigest([exitDependency, site.source, site.path, site.lines, site.digest, column, 'unresolved']),
      probe: { reason: exitDependency, distinction: '所引原句的实际路径仍待核。', sites: [end],
        limitations: limits },
    }];
    return points.map(({ site: before, role, column: from }) => ({
      id: canonicalDigest([exitDependency, site.source, site.path, site.lines, site.digest, column, path,
        before.lines, before.digest, from, role]),
      probe: { reason: exitDependency, distinction: unparsedExit ? '随原句复读已知前提，实际路径仍待核。' : '这处进入条件或动作随所引出口复读。',
        sites: [pair(before, columnRole(role, from, samePointLine.get(before.lines)?.length)), end], limitations: limits },
    }));
  });
}
