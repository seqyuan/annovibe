/** Quick check: does text contain any ANSI escape sequences? */
const ANSI_RE = /\x1B\[[0-?]*[ -/]*[@-~]/;

export function hasAnsi(text: string): boolean {
  return ANSI_RE.test(text);
}
