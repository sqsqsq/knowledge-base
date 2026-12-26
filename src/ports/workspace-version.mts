export const workspaceApiVersion = 1;

export const workspaceCompatibility = Object.freeze({ workspaceFormat: 1, migration: 'single-writer/1' });

export type WorkspaceVersions = {
  apiVersion?: number;
  workspaceFormat?: number;
  migration?: string;
};
