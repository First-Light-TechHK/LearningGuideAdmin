export const AI_CHAT = 'ai-chat';
const LEGACY_GROUNDED = 'legacy-grounded';
const PREVIOUS_DIALOGUE = 'dialogue-yong';
const PREVIOUS_GROUNDED = 'grounded-jack';

export const RUNNING_SOLUTIONS = [
  AI_CHAT,
  LEGACY_GROUNDED,
  PREVIOUS_DIALOGUE,
  PREVIOUS_GROUNDED,
] as const;

export type RunningSolutionInput = (typeof RUNNING_SOLUTIONS)[number];

export function isRunningSolution(
  value: unknown,
): value is RunningSolutionInput {
  return RUNNING_SOLUTIONS.some((solution) => solution === value);
}

export function historicalRunningSolution(value: RunningSolutionInput) {
  return value === PREVIOUS_GROUNDED || value === LEGACY_GROUNDED
    ? LEGACY_GROUNDED
    : AI_CHAT;
}
