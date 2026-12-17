import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { expandReferenceCard } from './reference-card-content';

interface ApprovedCard {
  id: string;
  deletedAt?: Date | null;
  approved: Prisma.JsonValue;
  reviewerId: string | null;
}

export function teachingPackageBase(
  snapshotData: unknown,
): Record<string, unknown> | undefined {
  const data = snapshotData as
    | {
        teachingPackageInput?: Record<string, unknown>;
        teachingPackageBase?: Record<string, unknown> | null;
      }
    | null
    | undefined;
  return data?.teachingPackageBase === null
    ? undefined
    : (data?.teachingPackageBase ?? data?.teachingPackageInput);
}

export function mergeApprovedCards(
  base: Record<string, unknown> | undefined,
  managed: ApprovedCard[],
): Record<string, unknown> | undefined {
  if (!managed.length) return base;
  if (base && (!Array.isArray(base.cards) || !Array.isArray(base.glossary)))
    throw new BadRequestException('INVALID_TEACHING_CARD');
  const managedIds = new Set(managed.map((entry) => entry.id));
  const deletedIds = new Set(
    managed.filter((entry) => entry.deletedAt).map((entry) => entry.id),
  );
  const cards = (
    Array.isArray(base?.cards)
      ? (base.cards as Array<Record<string, unknown>>)
      : []
  ).filter((card) => !managedIds.has(String(card.cardId)));
  const deferred = new Set<string>();
  const glossary = new Map(
    (Array.isArray(base?.glossary)
      ? (base.glossary as Array<Record<string, unknown>>)
      : []
    ).map((entry) => [String(entry.conceptId), entry] as const),
  );
  for (const entry of managed) {
    if (entry.deletedAt || !entry.approved || !entry.reviewerId) continue;
    const approved = expandReferenceCard(
      entry.approved,
      entry.id,
    ) as Prisma.JsonObject;
    const payload = approved.approvedPayload as Prisma.JsonObject | undefined;
    // The editor snapshot retains these rows until Socratic consumes them.
    if (
      approved.type === 'misunderstanding' ||
      (approved.type === 'professor_qa' && payload?.socraticOnly === true)
    ) {
      deferred.add(entry.id);
      continue;
    }
    if (typeof approved.conceptId !== 'string')
      throw new BadRequestException('INVALID_TEACHING_CARD');
    const conceptId = approved.conceptId;
    const bilingual = approved.bilingual as Prisma.JsonObject;
    const current = glossary.get(conceptId);
    const label = bilingual.conceptLabel as Prisma.JsonObject;
    const previousLabel = current?.label as Prisma.JsonObject | undefined;
    if (
      !current ||
      (approved.type === 'ref_obj' &&
        (previousLabel?.en !== label.en ||
          (label.zh && previousLabel?.zh !== label.zh)))
    )
      glossary.set(conceptId, {
        ...current,
        conceptId,
        label,
        aliases: current?.aliases ?? { en: [], zh: [] },
      });
    const card: Prisma.JsonObject = {
      ...approved,
      cardId: entry.id,
      reviewerId: entry.reviewerId,
    };
    // Word 公式指纹仅用于编辑端比对，不属于发布卡片。
    if (card.type === 'ref_obj') delete card.wordMathFingerprint;
    cards.push(card);
  }
  if (
    !cards.length &&
    (base?.cards as Array<Record<string, unknown>> | undefined)?.some((card) =>
      deletedIds.has(String(card.cardId)),
    )
  )
    return undefined;
  if (!cards.length) return base ? { ...base, cards } : undefined;
  for (const card of cards) {
    if (
      Array.isArray(card.links) &&
      card.links.some((id) => deferred.has(String(id)))
    ) {
      const index = cards.indexOf(card);
      cards[index] = {
        ...card,
        links: card.links.filter((id) => !deferred.has(String(id))),
      };
    }
  }
  return { cards, glossary: [...glossary.values()] };
}
