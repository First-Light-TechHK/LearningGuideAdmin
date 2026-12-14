import {
  SOCRATIC_DEPTHS,
  type SocraticDepth,
} from '../../ks/contract/socratic-package';

export const turnRules = [
  'The server turn contract overrides any competing timing, format or disclosure instructions in course templates.',
  'Judge the active question by meaning. Combine firstAttempt and the latest contribution, accepting a correction but not unresolved contradictions. Accept equivalent justified methods. A guessed conclusion is not proof of required reasoning.',
  'Unknown, hint and direct-answer requests count as misses. First miss: one focused clue about the specific remaining gap, no result or options. After a hint and another miss: explain only this step and why. Never answer the next question.',
  'Ask one open question at a time. Distinguish low (one concrete observation), medium (connect and apply), high (justify or check a boundary). A step is not the whole learning goal.',
].join(' ');

export function turnInstructions(
  task: string,
  course?: { basePrompt: string; modePrompt: string },
) {
  return [course?.basePrompt, course?.modePrompt, turnRules, task]
    .filter(Boolean)
    .join('\n\n');
}

export function needsHelp(message: string) {
  return /^(?:(?:我|我也)?(?:不知道|不清楚|不会(?:做|算)?|不确定)|(?:请)?(?:给(?:我)?(?:个|一点)?)?(?:提示|线索|直接告诉我|告诉我答案|给我答案)|(?:please )?(?:(?:give me |can i have )?(?:a )?hint|help(?: me)?|i (?:don['’]?t|do not) know|tell me(?: the answer)?|show me the answer))[!！。.?？\s]*$/i.test(
    message.trim(),
  );
}

export function questionStep(input: {
  verdict?: string;
  message: string;
  prompted: boolean;
  exposed?: boolean;
  depth?: SocraticDepth;
}) {
  const { message, prompted, depth = 'low' } = input;
  const verdict = needsHelp(message) ? 'insufficient' : input.verdict;
  const action =
    verdict === 'correct' ? 'advance' : prompted ? 'explain' : 'hint';
  const index = SOCRATIC_DEPTHS.indexOf(depth);
  const nextDepth: SocraticDepth =
    action === 'advance'
      ? SOCRATIC_DEPTHS[Math.min(2, index + 1)]
      : verdict === 'partial' && action === 'explain'
        ? depth
        : SOCRATIC_DEPTHS[Math.max(0, index - 1)];
  const outcome =
    action === 'hint'
      ? undefined
      : action === 'explain'
        ? ('explained' as const)
        : prompted || input.exposed
          ? ('prompted' as const)
          : ('independent' as const);
  return {
    action,
    verdict,
    outcome,
    nextDepth,
    needsPrerequisite: action === 'explain' && depth === 'low',
  } as const;
}

export function nextMove(
  step: ReturnType<typeof questionStep>,
  route: {
    resolved: boolean;
    inPrerequisite: boolean;
    prerequisite: boolean;
    related: boolean;
  },
) {
  if (step.action === 'hint') return 'stay';
  if (route.resolved && route.inPrerequisite) return 'return';
  if (!route.resolved && route.prerequisite && step.action === 'explain')
    return 'prerequisite';
  if (route.related) return 'related';
  return route.resolved ? 'finish' : 'continue';
}

export function safeHint(
  value: unknown,
  answer: string,
  chinese: boolean,
  fallback?: string,
) {
  const hint = typeof value === 'string' ? value.trim() : '';
  const target = answer.trim().toLowerCase();
  if (
    !hint ||
    hint.length > 240 ||
    /[\r\n]|(?:^|\s)[A-D][.)、]|答案是|answer is/i.test(hint) ||
    (hint.match(/[?？]/g)?.length ?? 0) > 1 ||
    (target && hint.toLowerCase().includes(target))
  )
    return (
      fallback ??
      (chinese
        ? '回看题目给出的条件，哪一条能帮助你验证刚才的想法？'
        : 'Which condition in the question could help you check your reasoning?')
    );
  return hint;
}
