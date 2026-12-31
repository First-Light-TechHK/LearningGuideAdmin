import { addsRateMethod } from './application-guidance';
import { leadingQuestion } from './socratic-disclosure';

interface TeachingBoundary {
  question: string;
  known: string;
  target: string;
  prefix?: string;
  // Captured before changing goals. A later calculation can still be
  // protected when the reference contains only a result, not its method.
  unitStep?: boolean;
  disclosure?: unknown;
  level?: 'L0' | 'L1' | 'L2';
}

/** Check a proposed probe with any unverified lead-in. Already authorised
 * teaching belongs in known, never in the candidate under review. */
export function crossesBoundary({
  question,
  known,
  target,
  prefix = '',
  unitStep = false,
  disclosure,
  level,
}: TeachingBoundary): boolean {
  return (
    leadingQuestion(question, known, target, prefix, disclosure, level) ||
    (unitStep && addsRateMethod(prefix + '\n' + question, known))
  );
}
