import { applicationLinks, type ApplicationLink } from './application-link';
import {
  teachingReferenceCatalogue,
  wikiTeachingReferenceIds,
  type LectureReference,
} from './teaching-references';

export const SOCRATIC_DEPTHS = ['low', 'medium', 'high'] as const;
export type SocraticDepth = (typeof SOCRATIC_DEPTHS)[number];

export interface SocraticQuestion {
  id: string;
  depth: SocraticDepth;
  question: string;
  answerMd: string;
}

export interface SocraticMisunderstanding {
  id: string;
  name: string;
  description: string;
  answerMd: string;
  parentId?: string;
  applicationLinks?: ApplicationLink[];
  definitions: Array<{
    id: string;
    name: string;
    answerMd?: string;
    sourcePageId?: string;
  }>;
  questions: SocraticQuestion[];
}

export interface SocraticPackage {
  version: 1;
  misunderstandings: SocraticMisunderstanding[];
  references: LectureReference[];
  coverageWarnings?: Array<{
    cardId: string;
    missingDepths: SocraticDepth[];
    lowCount: number;
  }>;
}

type ApprovedEntry = {
  id: string;
  approved: unknown;
  approvedRevision: number | null;
  deletedAt?: unknown;
  reviewerId: string | null;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function required(value: unknown, cardId: string, field: string): string {
  if (typeof value === 'string' && value.trim()) return value;
  throw new Error(`Socratic ${cardId}: missing ${field}`);
}

function labels(value: unknown) {
  const { en, zh } = record(value);
  return [en, zh].find((label) => typeof label === 'string' && label.trim());
}

export function compileSocraticPackage(
  entries: ApprovedEntry[],
  authored?: Record<string, unknown>,
): SocraticPackage | undefined {
  const approved = new Map(
    entries
      .filter(
        (entry) =>
          !entry.deletedAt &&
          entry.reviewerId &&
          entry.approvedRevision != null,
      )
      .map((entry) => [entry.id, record(entry.approved)]),
  );
  const misunderstandings: SocraticMisunderstanding[] = [];
  for (const [id, card] of approved) {
    if (card.type !== 'misunderstanding') continue;
    const payload = record(card.approvedPayload);
    const ids = payload.definitionIds ?? [];
    const followUps = payload.followUps ?? [];
    const description = payload.misunderstandingDescription ?? '';
    if (
      !Array.isArray(ids) ||
      !Array.isArray(followUps) ||
      typeof description !== 'string'
    )
      throw new Error(`Socratic ${id}: invalid optional fields`);
    const definitions = ids.map((raw: unknown) => {
      const target = required(raw, id, 'definition id');
      const definition = approved.get(target);
      if (definition?.type !== 'concept')
        throw new Error(`Socratic ${id}: invalid definition ${target}`);
      const data = record(definition.approvedPayload);
      const name = required(
        data.definitionName ??
          labels(record(definition.bilingual).conceptLabel),
        target,
        'name',
      );
      const answerMd = data.answerMd ?? definition.canonicalPoint;
      return {
        id: target,
        name,
        ...(typeof answerMd === 'string' && answerMd.trim() && { answerMd }),
        ...(typeof data.sourcePageId === 'string' && {
          sourcePageId: data.sourcePageId,
        }),
      };
    });
    const questions = followUps.map((raw: unknown) => {
      const link = record(raw);
      const target = required(link.cardId, id, 'question id');
      const question = approved.get(target);
      if (
        question?.type !== 'professor_qa' ||
        !SOCRATIC_DEPTHS.some((depth) => depth === link.depth)
      )
        throw new Error(`Socratic ${id}: invalid question or depth ${target}`);
      const data = record(question.approvedPayload);
      const triggers = record(record(question.bilingual).triggers);
      const legacyQuestion = [triggers.en, triggers.zh].find(
        (value) => Array.isArray(value) && value.length,
      ) as unknown[] | undefined;
      return {
        id: target,
        depth: link.depth as SocraticDepth,
        question: required(
          data.question ?? legacyQuestion?.[0],
          target,
          'question',
        ),
        answerMd: required(data.answerMd, target, 'answer'),
      };
    });
    if (
      new Set(questions.map((question) => question.id)).size !==
      questions.length
    )
      throw new Error(`Socratic ${id}: duplicate question`);
    const links = applicationLinks(payload.applicationLinks);
    misunderstandings.push({
      ...(links.length && { applicationLinks: links }),
      id,
      name: required(payload.misunderstandingName, id, 'name'),
      description: description.trim(),
      answerMd: required(payload.answerMd, id, 'correction'),
      ...(payload.parentId == null
        ? {}
        : { parentId: required(payload.parentId, id, 'parent id') }),
      definitions,
      questions,
    });
  }
  if (!misunderstandings.length) return undefined;

  const byId = new Map(misunderstandings.map((card) => [card.id, card]));
  const catalogue = teachingReferenceCatalogue(authored);
  const references = new Map<string, LectureReference>();
  const coverageWarnings: NonNullable<SocraticPackage['coverageWarnings']> = [];
  for (const card of misunderstandings) {
    const missingDepths = SOCRATIC_DEPTHS.filter(
      (depth) => !card.questions.some((question) => question.depth === depth),
    );
    const lowCount = card.questions.filter(
      (question) => question.depth === 'low',
    ).length;
    if (missingDepths.length || lowCount < 2)
      coverageWarnings.push({ cardId: card.id, missingDepths, lowCount });
    const visited = new Set([card.id]);
    let parentId = card.parentId;
    while (parentId) {
      const parent = byId.get(parentId);
      if (!parent || visited.has(parentId))
        throw new Error(`Socratic ${card.id}: invalid parent ${parentId}`);
      visited.add(parentId);
      parentId = parent.parentId;
    }
    const sections = [
      card.answerMd,
      ...card.questions.flatMap((question) => [
        question.question,
        question.answerMd,
      ]),
      ...card.definitions.flatMap((definition) => definition.answerMd ?? []),
    ];
    for (const refId of sections.flatMap(wikiTeachingReferenceIds)) {
      const reference = catalogue.get(refId);
      if (!reference)
        throw new Error(`Socratic ${card.id}: missing reference ${refId}`);
      references.set(refId, reference);
    }
  }
  return {
    version: 1,
    misunderstandings,
    references: [...references.values()],
    ...(coverageWarnings.length ? { coverageWarnings } : {}),
  };
}
