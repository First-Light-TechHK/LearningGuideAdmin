import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type {
  KnowledgeClient,
  KnowledgeCourse,
  TutorCourseRef,
} from '../ks/contract/knowledge-client';
import type { ApplicationAssessmentRequest } from '../contracts/application-assessment';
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
  );
  const canonical = (s: string) => s.replace(/\r\n?/g, '\n').trim();
  if (input.applicationQuestionId && !published?.questions) throw new ConflictException('ASSESSMENT_SOURCE_CHANGED');
  const matches = published?.questions?.filter(q => (input.applicationQuestionId ? q.id === input.applicationQuestionId : canonical(q.question) === canonical(question)));
  if (matches && matches.length !== 1) throw new ConflictException('ASSESSMENT_SOURCE_CHANGED');
  const test = matches ? { ...published!, scenario: matches[0].question, referenceAnswer: matches[0].referenceAnswer } : published;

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
  const assessmentCriteria = test.assessmentCriteria?.trim() || undefined;
  const bindingId = createHash('sha256')
    .update(
      JSON.stringify([
        'course.v1',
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
  if (identity?.bindingId && identity.bindingId !== bindingId)
    throw new ConflictException('ASSESSMENT_SOURCE_CHANGED');
  const binding: AssessmentReference = {
    status: 'available',
    sourceTitle: 'Application Test',
    contentMarkdown: test.referenceAnswer,
    assessmentCriteria,
    bindingId,
  };
  return { release, releaseId, binding };
}
