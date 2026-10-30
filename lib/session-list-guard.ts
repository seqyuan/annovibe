import { lstatSync } from "fs";
import { isPathWithinRoots } from "./path-security.ts";
import { realpathForSecurity } from "./realpath.ts";

export function isSessionChildDirectory(sessionsRoot: string, childPath: string): boolean {
  try {
    const st = lstatSync(childPath);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
    return isPathWithinRoots(realpathForSecurity(childPath), [realpathForSecurity(sessionsRoot)]);
  } catch {
    return false;
  }
}

export function isSessionFileInsideRoot(sessionsRoot: string, filePath: string): boolean {
  try {
    const st = lstatSync(filePath);
    const real = realpathForSecurity(filePath);
    if (st.isSymbolicLink()) {
      const target = lstatSync(real);
      if (!target.isFile() || target.isSymbolicLink()) return false;
      return isPathWithinRoots(real, [realpathForSecurity(sessionsRoot)]);
    }
    if (!st.isFile()) return false;
    return isPathWithinRoots(real, [realpathForSecurity(sessionsRoot)]);
  } catch {
    return false;
  }
}
