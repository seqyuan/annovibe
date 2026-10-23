import {
  getAgentDir,
  hasTrustRequiringProjectResources,
  ProjectTrustStore,
} from "@earendil-works/pi-coding-agent";

/**
 * Project trust for project-local pi resources.
 *
 * pi loads `.pi/extensions`, project settings extension entries, and
 * `.agents/skills` from the session cwd. Their code runs in this server
 * process. Opening a repository in the web UI must therefore not be enough to
 * execute it — the user has to trust the project first.
 *
 * The store is shared with the `pi` CLI, so a project trusted in the terminal
 * is already trusted here (and vice versa).
 */

export interface ProjectTrustStatus {
  cwd: string;
  requiresTrust: boolean;
  trusted: boolean;
}

export function getProjectTrustStatus(cwd: string, agentDir = getAgentDir()): ProjectTrustStatus {
  if (!cwd) return { cwd, requiresTrust: false, trusted: true };

  const requiresTrust = hasTrustRequiringProjectResources(cwd);
  if (!requiresTrust) return { cwd, requiresTrust: false, trusted: true };

  const trustStore = new ProjectTrustStore(agentDir);
  return {
    cwd,
    requiresTrust: true,
    trusted: trustStore.get(cwd) === true,
  };
}

export function trustProject(cwd: string, agentDir = getAgentDir()): ProjectTrustStatus {
  const status = getProjectTrustStatus(cwd, agentDir);
  if (!status.requiresTrust) return status;

  new ProjectTrustStore(agentDir).set(cwd, true);
  return { ...status, trusted: true };
}

/**
 * Reload options passed to `createAgentSessionServices()`.
 *
 * Returning `undefined` leaves ordinary projects on their existing load path.
 * For projects with trust-requiring resources the SDK keeps them dormant until
 * `resolveProjectTrust` resolves true.
 */
export function projectTrustReloadOptions(
  cwd: string,
  agentDir = getAgentDir(),
): { resolveProjectTrust: () => Promise<boolean> } | undefined {
  if (!cwd || !hasTrustRequiringProjectResources(cwd)) return undefined;
  const trustStore = new ProjectTrustStore(agentDir);
  return { resolveProjectTrust: async () => trustStore.get(cwd) === true };
}
