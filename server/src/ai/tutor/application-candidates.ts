import { rankCards } from './socratic-core';
import { applicationExample, learnerReason } from './application-explanation';
import { applicationQuestionHash } from '../../ks/contract/application-link';
import type { SocraticMisunderstanding } from '../../ks/contract/socratic-package';
import type { ApplicationTutorDto } from '../dto/application-assessment.dto';

export const APPLICATION_LEXICAL_LIMIT = 8;
const CROSS_LANGUAGE_LIMIT = 24;

// Candidate order is private Tutor context. It must never determine grading dimensions.
export function applicationCandidates(
  input: ApplicationTutorDto,
  courseId: string | undefined,
  cards: SocraticMisunderstanding[],
  reference: string,
  criteria: string | undefined,
  goals: string[],
  legacy: string[],
  uniquePrompt = true,
) {
  if (!cards.length) return [];
  const questionHash = applicationQuestionHash(input.question);
  const active =
    input.dialogueVersion === 'socratic.v2' ? input.state : undefined;
  const topic = [
    active?.hint,
    active?.question,
    ...(active?.progress ?? [])
      .filter((row) => row.key === active?.key)
      .slice(-3)
      .map((row) => row.contribution),
    input.question,
    input.question.slice(-300),
    reference,
    criteria,
    ...goals,
  ];
  const student = [
    input.message,
    input.state?.firstAttempt,
    active ? undefined : input.answer,
    active ? undefined : input.state?.question,
  ];
  // Only the learner's own words can justify a match. The task and the UI
  // can be in a different language from both the answer and the card.
  const evidence = (
    input.state
      ? [input.message, input.state.firstAttempt]
      : [input.answer, input.message]
  )
    .filter(
      (s) =>
        s &&
        (input.dialogueVersion === 'socratic.v2' ||
          learnerReason(s, input.question)),
    )
    .join(' ');
  const chinese = /\p{Script=Han}/u.test(evidence);
  const english = /[a-z]{2,}/i.test(evidence);
  const example = applicationExample(
    cards,
    input.message || input.answer,
    input.question,
  );
  const pendingId = active?.pendingMatch?.id;
  const ranked = rankCards(cards, student, topic, true)
    .map(({ card, score: points }) => {
      const preferred = input.courseVersionId
        ? card.applicationLinks?.some(
            (link) =>
              link.courseId === courseId &&
              link.lessonId === input.lessonId &&
              link.language === input.contentLanguage &&
              link.questionHash === questionHash &&
              (link.assessmentId
                ? link.assessmentId === input.assessmentId
                : uniquePrompt &&
                  (!input.assessmentId || input.assessmentId === 'default')),
          )
        : legacy.includes(card.id);
      const label = card.name + ' ' + card.description;
      const crossLanguage =
        input.teachingVersion === 'teaching.v1' &&
        ((chinese && /[a-z]{2,}/i.test(label)) ||
          (english && /\p{Script=Han}/u.test(label)));
      return {
        id: card.id,
        preferred:
          !!preferred || example?.id === card.id || pendingId === card.id,
        points,
        supplement:
          (!!evidence && !!preferred) ||
          (crossLanguage && (points > 0 || !card.applicationLinks?.length)) ||
          (!!evidence &&
            input.teachingVersion === 'teaching.v1' &&
            cards.length <= CROSS_LANGUAGE_LIMIT &&
            !card.applicationLinks?.length),
      };
    })
    .filter((c) => c.preferred || c.points || c.supplement);
  const lexical = ranked.filter((c) => c.preferred || c.points);
  const priority = lexical.filter((c) => c.preferred).slice(0, 3);
  const ids = [
    ...new Set([
      ...(example ? [example.id] : []),
      ...(pendingId && ranked.some((c) => c.id === pendingId)
        ? [pendingId]
        : []),
      ...[...priority, ...lexical].map((c) => c.id),
    ]),
  ].slice(0, APPLICATION_LEXICAL_LIMIT);
  // Retain linked examples and cross-language candidates beyond the lexical shortlist.
  // Do not promote a link to another task on language alone.
  const selected = new Set(ids);
  for (const card of ranked) {
    if (selected.size >= ids.length + CROSS_LANGUAGE_LIMIT) break;
    if (card.supplement) selected.add(card.id);
  }
  return [...selected];
}
