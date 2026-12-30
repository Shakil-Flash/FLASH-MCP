/**
 * Fast zero-dep approximate LLM token estimator (~4 chars/token heuristic adjusted
 * for whitespace/punctuation density).
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Slightly tighter estimate than length/4 for structured markup / compact trees
  const words = text.split(/\s+/).filter(Boolean).length;
  const charEst = Math.ceil(text.length / 4);
  return Math.max(1, Math.round((charEst + words * 1.15) / 2));
}

export function savingsPercent(baselineChars: number, actualChars: number): number {
  if (baselineChars <= 0) return 0;
  return Math.round(((baselineChars - actualChars) / baselineChars) * 1000) / 10;
}

export function normalizeWs(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}
