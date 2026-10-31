import React from "react";

type IconProps = { size?: number | string; style?: React.CSSProperties };
type IconComponent = React.ComponentType<{ size?: number | string; style?: React.CSSProperties }>;

function svgIcon(path: React.ReactNode, viewBox = "0 0 24 24"): React.ComponentType<IconProps> {
  const Icon = ({ size = 24, style }: IconProps) => (
    <svg width={size} height={size} viewBox={viewBox} fill="none" style={style}>
      {path}
    </svg>
  );
  Icon.displayName = "ProviderSvgIcon";
  return Icon;
}

// Simple geometric provider icons. Mono icons use currentColor; Color icons use their brand color.

export const AnthropicIcon = svgIcon(
  <path d="M17.5 3H6.5L3 21h4l1.2-6h7.6l1.2 6h4L17.5 3zm-2.3 9H8.8L12 5.5 15.2 12z" fill="currentColor" />
);
export const OpenAIIcon = svgIcon(
  <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
);
export const GoogleIcon = svgIcon(
  <><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></>
);
export const DeepSeekIcon = svgIcon(
  <><rect x="2" y="4" width="20" height="16" rx="3" fill="#4D6BFE"/><text x="12" y="16" textAnchor="middle" fill="white" fontSize="10" fontWeight="bold" fontFamily="sans-serif">DS</text></>
);
export const GroqIcon = svgIcon(
  <path d="M4 4h16v16H4z" fill="#F55036"/>, "0 0 24 24"
);
export const MistralIcon = svgIcon(
  <path d="M4 4h5v5H4zm5.5 0h5v5h-5zM15 4h5v5h-5zM4 9.5h5v5H4zm5.5 5.5h5v5h-5zM15 9.5h5v5h-5z" fill="#FA6F00"/>
);
export const MoonshotIcon = svgIcon(
  <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.5" fill="none"/>, "0 0 24 24"
);
export const MinimaxIcon = svgIcon(
  <><rect x="2" y="4" width="20" height="16" rx="3" fill="#00D4AA"/><text x="12" y="16" textAnchor="middle" fill="white" fontSize="9" fontWeight="bold" fontFamily="sans-serif">MM</text></>
);
export const FireworksIcon = svgIcon(
  <circle cx="12" cy="12" r="10" fill="#FF5722"/>, "0 0 24 24"
);
export const HuggingFaceIcon = svgIcon(
  <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 5h2v3h-2V7zm0 4h2v2h-2v-2zm3 5H7v-2h7v2z" fill="#FFD21E"/>
);
export const CerebrasIcon = svgIcon(
  <><rect x="2" y="4" width="20" height="16" rx="3" fill="#E84026"/><text x="12" y="16" textAnchor="middle" fill="white" fontSize="9" fontWeight="bold" fontFamily="sans-serif">CB</text></>
);
export const OpenRouterIcon = svgIcon(
  <path d="M12 2l9 5v10l-9 5-9-5V7l9-5z" stroke="currentColor" strokeWidth="1.5" fill="none"/>
);
export const XAIIcon = svgIcon(
  <path d="M4 4l8 8 8-8M4 20l8-8 8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
);
export const CloudflareIcon = svgIcon(
  <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 5l4 3-4 3V7z" fill="#F38020"/>
);
export const VercelIcon = svgIcon(
  <path d="M12 2L22 20H2L12 2z" fill="currentColor"/>
);
export const GithubCopilotIcon = svgIcon(
  <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.5" fill="none"/>, "0 0 24 24"
);
export const AwsIcon = svgIcon(
  <path d="M3 15h2l1-3h2l1 3h2V9H9v3L8 9H6l-1 3V9H3v6zm9 0h2v-2h2v-2h-2V9h-2v2h-2v2h2v2z" fill="#FF9900"/>
);
export const AzureIcon = svgIcon(
  <path d="M12 2L3 18h5l4-6 4 6h5L12 2z" fill="#0078D4"/>
);
export const KimiIcon = svgIcon(
  <><rect x="2" y="4" width="20" height="16" rx="3" fill="#6C5CE7"/><text x="12" y="16" textAnchor="middle" fill="white" fontSize="10" fontWeight="bold" fontFamily="sans-serif">Ki</text></>
);
export const QwenIcon = svgIcon(
  <><rect x="2" y="4" width="20" height="16" rx="3" fill="#615CED"/><text x="12" y="16" textAnchor="middle" fill="white" fontSize="9" fontWeight="bold" fontFamily="sans-serif">QW</text></>
);
export const ZhipuIcon = svgIcon(
  <><rect x="2" y="4" width="20" height="16" rx="3" fill="#3859FF"/><text x="12" y="16" textAnchor="middle" fill="white" fontSize="9" fontWeight="bold" fontFamily="sans-serif">ZP</text></>
);
export const CohereIcon = svgIcon(
  <path d="M4 8h16v2H4zm0 4h12v2H4zm0 4h8v2H4z" fill="#3059B1"/>
);
export const PerplexityIcon = svgIcon(
  <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" stroke="#1DB954" strokeWidth="1.5" fill="none" strokeLinejoin="round"/>
);
export const TogetherIcon = svgIcon(
  <circle cx="12" cy="12" r="10" fill="#0F6CBD"/>, "0 0 24 24"
);
export const GrokIcon = svgIcon(
  <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.5" fill="none"/>, "0 0 24 24"
);

// ── provider id → brand icon ────────────────────────────────────────────────
// Lives here (not in a second `ProviderIcon.tsx`) so there is exactly one module
// for "provider identity → icon"; a one-letter-different filename was a trap.

const PROVIDER_ICONS: Record<string, { Icon: IconComponent; hasColor: boolean }> = {
  "anthropic":              { Icon: AnthropicIcon,        hasColor: false },
  "openai":                 { Icon: OpenAIIcon,           hasColor: false },
  "openai-codex":           { Icon: OpenAIIcon,           hasColor: false },
  "google":                 { Icon: GoogleIcon,      hasColor: true },
  "google-vertex":          { Icon: GoogleIcon,      hasColor: true },
  "deepseek":               { Icon: DeepSeekIcon,    hasColor: true },
  "groq":                   { Icon: GroqIcon,             hasColor: false },
  "mistral":                { Icon: MistralIcon,     hasColor: true },
  "moonshotai":             { Icon: MoonshotIcon,         hasColor: false },
  "moonshotai-cn":          { Icon: MoonshotIcon,         hasColor: false },
  "moonshot":               { Icon: MoonshotIcon,         hasColor: false },
  "minimax":                { Icon: MinimaxIcon,     hasColor: true },
  "minimax-cn":             { Icon: MinimaxIcon,     hasColor: true },
  "fireworks":              { Icon: FireworksIcon,   hasColor: true },
  "huggingface":            { Icon: HuggingFaceIcon, hasColor: true },
  "cerebras":               { Icon: CerebrasIcon,    hasColor: true },
  "openrouter":             { Icon: OpenRouterIcon,       hasColor: false },
  "xai":                    { Icon: XAIIcon,              hasColor: false },
  "cloudflare-ai-gateway":  { Icon: CloudflareIcon,  hasColor: true },
  "cloudflare-workers-ai":  { Icon: CloudflareIcon,  hasColor: true },
  "vercel-ai-gateway":      { Icon: VercelIcon,           hasColor: false },
  "github-copilot":         { Icon: GithubCopilotIcon,    hasColor: false },
  "amazon-bedrock":         { Icon: AwsIcon,         hasColor: true },
  "azure-openai-responses": { Icon: AzureIcon,       hasColor: true },
  "kimi-coding":            { Icon: KimiIcon,        hasColor: true },
  "qwen":                   { Icon: QwenIcon,        hasColor: true },
  "zai":                    { Icon: ZhipuIcon,       hasColor: true },
  "cohere":                 { Icon: CohereIcon,      hasColor: true },
  "perplexity":             { Icon: PerplexityIcon,  hasColor: true },
  "together":               { Icon: TogetherIcon,    hasColor: true },
  "grok":                   { Icon: GrokIcon,             hasColor: false },
};

// ── Provider icon ─────────────────────────────────────────────────────────────

/**
 * provider id → 品牌图标。
 *
 * 从 `ModelsConfig.tsx` 原样搬出（`PROVIDER_ICONS` 注册表 + 本组件），因为左栏树现在是
 * 独立模块 `ModelsConfigTree.tsx` —— 让它去 import `ModelsConfig` 会形成循环依赖。
 * 两处（`ModelsConfig` 的明细头部、`ModelsConfigTree` 的行首）都用这一份。
 */
export function ProviderIcon({ id, size }: { id: string; size: number }) {
  const pi = PROVIDER_ICONS[id];
  if (!pi) return null;
  // Color icons: self-colored SVG, no wrapper needed
  if (pi.hasColor) return <pi.Icon size={size} />;
  // Mono icons: use currentColor so they adapt to light/dark theme
  return <pi.Icon size={size} style={{ color: "var(--text-muted)" }} />;
}
