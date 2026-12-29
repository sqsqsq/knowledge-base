export const workspaceApiVersion = 1;
export const useCheckV = 1 as const;
export const handoffCompareV = 1 as const;
export const proseV = 1 as const;
export const workingV = 1 as const;
export const layoutV = 1 as const;
/** Judgements about names, kinds and moved references can be proposed here. Reading them is `domainV` of the access protocol. */
export const domainWriteV = 1 as const;

export const workspaceCompatibility = Object.freeze({ workspaceFormat: 1, migration: 'single-writer/1', useCheckV, handoffCompareV, proseV,
  workingV, layoutV, domainWriteV });

export type WorkspaceVersions = {
  apiVersion?: number;
  workspaceFormat?: number;
  migration?: string;
  useCheckV?: number;
  handoffCompareV?: number;
  proseV?: number;
  workingV?: number;
  layoutV?: number;
  domainWriteV?: number;
};
