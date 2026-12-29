/** Enterprise workspace only. The read-only package cannot invoke any graph mutation. */
export { createGraphWriter, graphPreflight, type GraphDifferences, type GraphIssue, type GraphRetentionEvidence, type GraphRetentionLine, type GraphTrialWriteScope,
  type GraphWriteOptions, type GraphWriteResult } from '../enterprise/graph/write/client.mjs';
export { graphWritingConfiguration, loadGraphTrialWriteConfig } from '../enterprise/graph/write/configuration.mjs';
export { assembleGraphPublication, type GraphPublicationInstallation } from '../enterprise/workspace/graph-publication.mjs';
export { bindEnterpriseWorkspace, type EnterpriseWorkspacePorts } from '../enterprise/workspace/assembly.mjs';
