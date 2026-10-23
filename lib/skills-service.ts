import { DefaultResourceLoader, getAgentDir } from "@earendil-works/pi-coding-agent";
import { annotateSkillsWithInstallInfo, type AnnotatedSkill, type SkillLike } from "./skill-lock";
import { projectTrustReloadOptions } from "./project-trust";

export interface LoadedSkills<T extends SkillLike = SkillLike> {
  skills: AnnotatedSkill<T>[];
  diagnostics: unknown[];
}

/**
 * Load skills exactly like session startup (settings paths, package skills,
 * `.pi/skills`, `.agents/skills`) and annotate the ones installed through the
 * `skills` CLI with their lock metadata.
 *
 * Project-local resources stay dormant until the project is trusted, matching
 * the session startup path.
 */
export async function loadSkillsWithInstallInfo(
  cwd: string,
  agentDir = getAgentDir(),
): Promise<LoadedSkills> {
  const loader = new DefaultResourceLoader({ cwd, agentDir });
  const trustReloadOptions = projectTrustReloadOptions(cwd, agentDir);
  await loader.reload(trustReloadOptions);
  const { skills, diagnostics } = loader.getSkills();
  return {
    skills: annotateSkillsWithInstallInfo(skills, { cwd, agentDir }),
    diagnostics,
  };
}
