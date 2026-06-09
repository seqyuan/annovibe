/**
 * Password complexity policy for remote access.
 *
 * Requires at least 3 of 4 character classes:
 *   - uppercase (A-Z)
 *   - lowercase (a-z)
 *   - digit (0-9)
 *   - special (!@#$%^&*-_=+)
 *
 * Minimum length: 8 characters.
 */

const UPPER = /[A-Z]/;
const LOWER = /[a-z]/;
const DIGIT = /[0-9]/;
const SPECIAL = /[!@#$%^&*\-_=+]/;

const MIN_LENGTH = 8;

export interface PasswordPolicyResult {
  valid: boolean;
  errors: string[];
}

export function validatePassword(password: string): PasswordPolicyResult {
  const errors: string[] = [];

  if (password.length < MIN_LENGTH) {
    errors.push(`Password must be at least ${MIN_LENGTH} characters`);
  }

  let classes = 0;
  if (UPPER.test(password)) classes++;
  if (LOWER.test(password)) classes++;
  if (DIGIT.test(password)) classes++;
  if (SPECIAL.test(password)) classes++;

  if (classes < 3) {
    errors.push("Password must contain at least 3 of: uppercase (A-Z), lowercase (a-z), digit (0-9), special (!@#$%^&*-_=+)");
  }

  return { valid: errors.length === 0, errors };
}
