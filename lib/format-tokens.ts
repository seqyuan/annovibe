/**
 * token 数量的显示格式，**唯一**来源。
 *
 * 规则（与状态栏 `components/TopBarSessionStats.tsx` 的既有输出逐字一致，
 * 菜单里的上下文窗口提示不要再用第二套格式）：
 * - `>= 1_000_000`：折成 `M`，固定一位小数（1_048_576 → `1.0M`，1_500_000 → `1.5M`）；
 * - `>= 1000`：折成 `k`，四舍五入到整数（200_000 → `200k`，32_000 → `32k`）；
 * - 其余：原值字符串（999 → `999`，0 → `0`）。
 *
 * `1.0M` 而不是 `1M`：调用方把它放进 `% / 200k` 这种定宽读数里，位数必须稳定，
 * 否则数字会在运行中跳动。
 *
 * 非有限数（NaN / Infinity）不参与上面两条比较，落到 `String(n)`，避免渲染出 `NaNM`。
 */
export function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(0)}k`;
  return String(n);
}
