import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type {
  KnowledgeClient,
  KnowledgeCourse,
  TutorCourseRef,
} from '../ks/contract/knowledge-client';
import type { ApplicationAssessmentRequest } from '../contracts/application-assessment';
import {
  markingCriteriaLines,
  validMarkingCriteria,
} from '../ks/contract/application-criteria';
import { loadTutorRelease } from './tutor/course-context';
import {
  assessmentBlocks,
  normalise,
  questionBinding,
} from '../ks/contract/application-plan';
import { isApplicationAssessmentPage } from '../ks/contract/knowledge-client';
import type { KnowledgeRelease } from '../ks/contract/knowledge-client';
import type { ApplicationReferenceAnswer } from '../contracts/application-assessment';

type AssessmentReference = ApplicationReferenceAnswer & {
  assessmentCriteria?: string;
  gradingPolicy?: 'per-question-v1';
  cardIds?: string[];
  bindingId?: string;
};

/** Match the complete authored question; similarity alone cannot identify an answer. */
export function applicationReference(
  release: KnowledgeRelease,
  question: string,
  identity?: { bindingId?: string },
): AssessmentReference {
  const unavailable = {
    status: 'unavailable',
    contentMarkdown: null,
    sourceTitle: null,
  } as const;
  let result: AssessmentReference | undefined;
  const target = normalise(question);
  const dedicated = release.pages.filter((page) =>
    isApplicationAssessmentPage(page.title),
  );
  for (const page of dedicated.length ? dedicated : release.pages) {
    const blocks = assessmentBlocks(page.contentMd ?? '');
    for (const block of blocks) {
      const [prompt, answer, criteria] = block;
      if (normalise(prompt.lines.join('\n')) !== target) continue;
      if (
        result ||
        blocks.some(
          (other) => other !== block && other[0].number === prompt.number,
        )
      )
        return unavailable;
      if (
        answer?.marker === 'C' &&
        answer.number === prompt.number &&
        !criteria
      ) {
        const assessmentCriteria = answer.lines.join('\n').trim();
        if (!assessmentCriteria) return unavailable;
        result = { ...unavailable, assessmentCriteria };
        continue;
      }
      if (
        answer?.marker !== 'A' ||
        answer.number !== prompt.number ||
        block.length > 3 ||
        (criteria &&
          (criteria.marker !== 'C' || criteria.number !== prompt.number))
      )
        return unavailable;
      const contentMarkdown = answer.lines.join('\n').trim();
      const assessmentCriteria = criteria?.lines.join('\n').trim();
      if (!contentMarkdown) {
        if (!assessmentCriteria) return unavailable;
        result = { ...unavailable, assessmentCriteria };
        continue;
      }
      const bindings = Object.entries(page.sectionTags ?? {}).filter(
        ([key, values]) =>
          key.startsWith('application:') &&
          Array.isArray(values) &&
          values[0] === target,
      );
      if (bindings.length > 1) return unavailable;
      const cardIds = bindings[0]?.[1].slice(1);
      const bindingId = questionBinding(
        release.courseId,
        page,
        bindings[0]?.[0] ?? target,
      );
      if (identity?.bindingId && identity.bindingId !== bindingId)
        return unavailable;
      result = {
        ...(identity ? { bindingId } : {}),
        ...(cardIds?.length ? { cardIds } : {}),
        status: 'available',
        contentMarkdown,
        sourceTitle: page.title,
        ...(assessmentCriteria ? { assessmentCriteria } : {}),
      };
    }
  }
  return result ?? unavailable;
}

export async function assessmentSource(
  knowledge: KnowledgeClient,
  course: KnowledgeCourse,
  ref: TutorCourseRef | undefined,
  input: ApplicationAssessmentRequest,
  identity?: { bindingId?: string },
  sync = false,
) {
  const { courseVersionId, lessonId, contentLanguage, question } = input;
  if (courseVersionId === undefined && lessonId === undefined) {
    if (
      input.assessmentId !== undefined ||
      input.applicationQuestionId !== undefined
    )
      throw new ConflictException('ASSESSMENT_SOURCE_INVALID');
    if (sync && !course.currentReleaseId)
      throw new ConflictException('NO_LIVE_RELEASE');
    const releaseId =
      input.releaseId ?? (sync ? course.currentReleaseId : null);
    if (!releaseId)
      throw new ConflictException('ASSESSMENT_RELEASE_UNAVAILABLE');
    const release = await loadTutorRelease(
      knowledge,
      course.id,
      releaseId,
      true,
    );
    return {
      release,
      releaseId: release.id,
      binding: applicationReference(release, question, identity),
    };
  }
  if (
    !courseVersionId ||
    !lessonId ||
    !contentLanguage ||
    ref?.source !== 'commerce'
  )
    throw new ConflictException('ASSESSMENT_SOURCE_INVALID');
  const published = await knowledge.getPublishedApplication?.(
    ref.key,
    courseVersionId,
    lessonId,
    contentLanguage,
    ...(input.assessmentId !== undefined ? [input.assessmentId] : []),
  );
  const canonical = (s: string) => s.replace(/\r\n?/g, '\n').trim();
  const rows = published?.questions;
  const matches = rows?.filter((q) => q.id === input.applicationQuestionId);
  if (
    rows
      ? !input.applicationQuestionId || matches?.length !== 1
      : input.applicationQuestionId !== undefined
  )
    throw new ConflictException('ASSESSMENT_SOURCE_CHANGED');
  const row = matches?.[0];
  const gradingPolicy = row?.gradingPolicy;
  // A malformed or mixed snapshot must never silently change the grading source.
  if (
    rows?.some((q) => q.gradingPolicy !== undefined) &&
    (published?.assessmentCriteria?.trim() ||
      rows.some(
        (q) =>
          q.gradingPolicy !== 'per-question-v1' ||
          !validMarkingCriteria(q.assessmentCriteria),
      ))
  )
    throw new ConflictException('ASSESSMENT_SOURCE_INVALID');
  const test = row
    ? {
        scenario: row.question,
        referenceAnswer: row.referenceAnswer,
        assessmentCriteria:
          gradingPolicy === 'per-question-v1'
            ? row.assessmentCriteria
            : (row.assessmentCriteria ?? published?.assessmentCriteria),
      }
    : published;

  if (
    !test?.referenceAnswer.trim() ||
    canonical(test.scenario) !== canonical(question)
  )
    throw new ConflictException('ASSESSMENT_SOURCE_CHANGED');
  const releaseId =
    input.releaseId === undefined ? course.currentReleaseId : input.releaseId;
  const release = releaseId
    ? await loadTutorRelease(knowledge, course.id, releaseId, true)
    : undefined;
  const authored = test.assessmentCriteria?.trim() || undefined;
  const assessmentCriteria =
    authored && (gradingPolicy || input.assessmentId !== undefined)
      ? markingCriteriaLines(authored).join('\n')
      : authored;
  const bindingId = createHash('sha256')
    .update(
      JSON.stringify([
        // Old attempts must retain the exact original v1/v2 binding.
        ...(gradingPolicy
          ? [
              'course.v3',
              courseVersionId,
              input.assessmentId,
              gradingPolicy,
              assessmentCriteria ? 'criteria' : 'ai',
            ]
          : input.assessmentId === undefined
            ? ['course.v1']
            : [
                'course.v2',
                courseVersionId,
                input.assessmentId,
                row?.assessmentCriteria
                  ? 'question'
                  : assessmentCriteria
                    ? 'default'
                    : 'general',
              ]),
        ref.key,
        lessonId,
        contentLanguage,
        input.discipline,
        canonical(test.scenario),
        test.referenceAnswer,
        assessmentCriteria,
        ...(input.applicationQuestionId ? [input.applicationQuestionId] : []),
      ]),
    )
    .digest('hex');
  const expected = identity?.bindingId ?? input.bindingId;
  if (expected !== undefined && expected !== bindingId)
    throw new ConflictException('ASSESSMENT_SOURCE_CHANGED');
  const binding: AssessmentReference = {
    status: 'available',
    sourceTitle: 'Application Test',
    contentMarkdown: test.referenceAnswer,
    assessmentCriteria,
    ...(gradingPolicy && { gradingPolicy }),
    bindingId,
  };
  // An old link identifies a prompt, not a particular row with that prompt.
  const uniquePrompt =
    !rows ||
    rows.filter((q) => canonical(q.question) === canonical(question)).length ===
      1;
  return { release, releaseId, binding, uniquePrompt };
}
