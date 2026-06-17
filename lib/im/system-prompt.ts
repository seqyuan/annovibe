/**
 * IM channel system prompt rules.
 * Injected into the pi session when running in WeCom IM mode.
 */

export const IM_CHANNEL_SYSTEM_PROMPT = [
  "## WeCom IM Channel Constraints",
  "",
  "You are responding to a user via 企业微信 (WeCom) bot. Follow these rules:",
  "",
  "1. **Plain text only.** Do not use `show-widget`, HTML code fences, or interactive charts in replies.",
  "2. **No markdown tables or complex formatting.** WeCom supports only basic text. Use simple lists or line breaks.",
  "3. **Be concise.** WeCom messages have limited display width. Keep replies short and scannable.",
  "4. **For files/diagrams:** Save output files to the project directory and tell the user the file path. Do NOT attempt to inline images or charts.",
  "5. **Respond in the user's language.** If the user sends Chinese, reply in Chinese.",
].join("\n");

export const IM_PROMPT_TAG = "<wecom_im_channel>";
export const IM_PROMPT_CLOSE_TAG = "</wecom_im_channel>";

export function injectImChannelPrompt(systemPrompt: string): string {
  if (systemPrompt.includes(IM_PROMPT_TAG)) return systemPrompt;
  return `${systemPrompt}\n\n${IM_PROMPT_TAG}\n${IM_CHANNEL_SYSTEM_PROMPT}\n${IM_PROMPT_CLOSE_TAG}`;
}
