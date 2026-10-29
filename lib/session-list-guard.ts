import { lstatSync, realpathSync } from "fs";
import { isPathWithinRoots } from "./path-security.ts";

export function isSessionChildDirectory(sessionsRoot: string, childPath: string): boolean {
  try {
    const st = lstatSync(childPath);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
    return isPathWithinRoots(realpathSync(childPath), [realpathSync(sessionsRoot)]);
  } catch {
    return false;
  }
}

export function isSessionFileInsideRoot(sessionsRoot: string, filePath: string): boolean {
  try {
    const st = lstatSync(filePath);
    const real = realpathSync(filePath);
    if (st.isSymbolicLink()) {
      const target = lstatSync(real);
      if (!target.isFile() || target.isSymbolicLink()) return false;
      return isPathWithinRoots(real, [realpathSync(sessionsRoot)]);
    }
    if (!st.isFile()) return false;
    return isPathWithinRoots(real, [realpathSync(sessionsRoot)]);
  } catch {
    return false;
  }
}
