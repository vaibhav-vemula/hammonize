import { encode } from "gpt-tokenizer";

/**
 * Approximate token count. We use a GPT tokenizer as a model-agnostic proxy —
 * exact counts differ per model but this is only used for chunk sizing.
 */
export function countTokens(text: string): number {
  try {
    return encode(text).length;
  } catch {
    // Fallback heuristic if the tokenizer chokes on unusual input.
    return Math.ceil(text.length / 4);
  }
}
