export const workspaceApiVersion = 1;
export const useCheckV = 1 as const;
export const handoffCompareV = 1 as const;

export const workspaceCompatibility = Object.freeze({ workspaceFormat: 1, migration: 'single-writer/1', useCheckV, handoffCompareV });

export type WorkspaceVersions = {
  apiVersion?: number;
  workspaceFormat?: number;
  migration?: string;
  useCheckV?: number;
  handoffCompareV?: number;
};
