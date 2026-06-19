/**
 * Safe JSON serialization utilities that avoid "Maximum call stack size exceeded"
 * errors on deeply nested objects (e.g., session trees with 2000+ levels).
 *
 * Standard JSON.stringify uses recursion and overflows at ~2100 levels deep
 * in Node.js v22. These functions use an explicit stack instead.
 */

// ── JSON escaping ──

function esc(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 0x22) out += '\\"';
    else if (ch === 0x5c) out += '\\\\';
    else if (ch === 0x08) out += '\\b';
    else if (ch === 0x0c) out += '\\f';
    else if (ch === 0x0a) out += '\\n';
    else if (ch === 0x0d) out += '\\r';
    else if (ch === 0x09) out += '\\t';
    else if (ch < 0x20) out += '\\u' + ch.toString(16).padStart(4, '0');
    else out += String.fromCharCode(ch);
  }
  return out + '"';
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Iterative JSON.stringify that can handle arbitrary nesting depth.
 * Uses an explicit stack of frames instead of the call stack.
 *
 * Supports: null, boolean, number, string, array, plain object.
 */
export function safeStringify(value: unknown): string {
  const out: string[] = [];

  // Each stack entry is a "task" that will emit some JSON into `out`.
  // The last entry on the stack is processed first (LIFO).
  type Task =
    | { t: 'val'; v: unknown }
    | { t: 'sep' }          // emit comma separator
    | { t: 'key'; k: string } // emit "key": (key + colon)
    | { t: 'close' };       // emit closing bracket/brace

  const stack: Task[] = [{ t: 'val', v: value }];

  while (stack.length > 0) {
    const task = stack.pop()!;

    switch (task.t) {
      case 'val': {
        const v = task.v;
        if (v === null || v === undefined) {
          out.push('null');
        } else if (typeof v === 'boolean') {
          out.push(v ? 'true' : 'false');
        } else if (typeof v === 'number') {
          out.push(Number.isFinite(v) ? String(v) : 'null');
        } else if (typeof v === 'string') {
          out.push(esc(v));
        } else if (Array.isArray(v)) {
          if (v.length === 0) {
            out.push('[]');
          } else {
            out.push('[');
            stack.push({ t: 'close' }); // will emit ']'
            for (let i = v.length - 1; i >= 0; i--) {
              if (i < v.length - 1) stack.push({ t: 'sep' });
              stack.push({ t: 'val', v: v[i] });
            }
          }
        } else if (isPlainObj(v)) {
          const keys = Object.keys(v);
          if (keys.length === 0) {
            out.push('{}');
          } else {
            out.push('{');
            stack.push({ t: 'close' });
            for (let i = keys.length - 1; i >= 0; i--) {
              if (i < keys.length - 1) stack.push({ t: 'sep' });
              stack.push({ t: 'val', v: v[keys[i]] });
              stack.push({ t: 'key', k: keys[i] });
            }
          }
        } else {
          // Unsupported type (Map, Set, etc.) — skip
          out.push('null');
        }
        break;
      }
      case 'sep':
        out.push(',');
        break;
      case 'key':
        out.push(esc(task.k) + ':');
        break;
      case 'close': {
        // Determine the last structural token to match brace/bracket
        let depth = 0;
        let matched = false;
        for (let i = out.length - 1; i >= 0; i--) {
          const tok = out[i];
          if (tok === ']' || tok === '}') depth++;
          else if (tok === '[' || tok === '{') {
            if (depth === 0) {
              out.push(tok === '[' ? ']' : '}');
              matched = true;
              break;
            }
            depth--;
          }
        }
        if (!matched) out.push('}');
        break;
      }
    }
  }

  return out.join('');
}

/**
 * Try JSON.stringify first; fall back to safeStringify on stack overflow.
 * Use this as a drop-in replacement for JSON.stringify.
 */
export function tryStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch (e) {
    if (e instanceof RangeError && e.message.includes('Maximum call stack size exceeded')) {
      return safeStringify(value);
    }
    throw e;
  }
}
