import { createHash } from 'node:crypto';
import { courseImage, imageSources } from './inline-images';
import { parseLocalized, pickLocalized } from '../common/i18n/localized';
import { EXHIBIT_FIELDS } from './localized-fields';
import {
  matchTextPoints,
  parseTextStructure,
  previewCutoffHeading,
  previewTextThroughPoint,
  splitTextPointSegments,
  textExhibitReference,
} from './text-structure';
import type { VersionSnapshot } from './version-snapshot';

type SnapshotLesson = VersionSnapshot['course']['lessons'][number];
function videoContentId(...parts: string[]) {
  return (
    'video-' + createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  );
}

/** Inline images are uploaded through the same course-owned image service as exhibits. */
export function inlineImageIds(html: string, courseId?: string): string[] {
  return [
    ...new Set(
      imageSources(html).flatMap(({ src }) => {
        const image = courseImage(src);
        return image && (!courseId || image.owner === courseId)
          ? [image.id]
          : [];
      }),
    ),
  ];
}

class LessonProjection {
  /** A timed prompt, a reading card and Exploration show the same authored exhibit. */
  private exhibitFields(
    entry: SnapshotLesson['exhibits'][number],
    language: string,
    courseId: string,
  ) {
    const copy = parseLocalized(entry.localized, EXHIBIT_FIELDS);
    return {
      title: pickLocalized(copy, 'title', language, entry.code),
      description: pickLocalized(copy, 'description', language, ''),
      ...(entry.sourceText ? { source: entry.sourceText } : {}),
      type: this.mapExhibitType(entry.type),
      url: entry.mediaAssetId
        ? this.mediaUrl(courseId, entry.mediaAssetId)
        : undefined,
      ...(entry.thumbnailAssetId
        ? { thumbnail: this.mediaUrl(courseId, entry.thumbnailAssetId) }
        : {}),
    };
  }

  resources(lesson: SnapshotLesson, language: string, courseId: string) {
    // Recommended Reading is always English, regardless of the site language.
    // Older translated lists are ignored when no English list exists.
    const readingLanguage = 'en-GB';
    const readings = (lesson.readings ?? [])
      .filter((row) => row.language === readingLanguage)
      .map((row, index) => ({
        id: videoContentId(lesson.id, 'reading', readingLanguage, String(index)),
        kind: row.type.toUpperCase() === 'BOOK' ? 'book' : 'article',
        title: row.title,
        author: row.author ?? '',
        description: row.whyRecommended ?? '',
      }));
    const exhibits = (lesson.exhibits ?? []).flatMap((entry) => {
      if (!entry.mediaAssetId) return [];
      return [
        {
          id: videoContentId(lesson.id, 'exhibit', entry.code),
          code: entry.code,
          ...this.exhibitFields(entry, language, courseId),
          triggerTime: 0,
        },
      ];
    });
    return { readings, exhibits };
  }

  private textProjector(
    lesson: SnapshotLesson,
    language: string,
    courseId: string,
  ) {
    const { exhibits } = this.resources(lesson, language, courseId);
    const byCode = new Map(exhibits.map((item) => [item.code, item]));
    const byPublishedId = new Map(exhibits.map((item) => [item.id, item]));
    const codeByRowId = new Map(
      (lesson.exhibits ?? []).flatMap((entry) =>
        entry.id ? [[entry.id, entry.code] as const] : [],
      ),
    );
    // The saved row ID and the published node ID are different identifiers.
    // Codes remain authoritative for old snapshots and package references.
    const resolve = (tag: string) => {
      const { id, code } = textExhibitReference(tag);
      if (code) return byCode.get(code);
      const savedCode = codeByRowId.get(id);
      return savedCode ? byCode.get(savedCode) : byPublishedId.get(id);
    };

    return (html: string) => {
      const references = new Set<string>();
      const cards = html.replace(
        /(<figure\b[^>]*\sdata-exhibit-(?:id|code)\s*=[^>]*>)[\s\S]*?<\/figure>/gi,
        (markup, startTag: string) => {
          const exhibit = resolve(startTag);
          if (!exhibit) return markup;
          references.add(exhibit.id);
          return '<div data-exhibit-card="' + exhibit.id + '"></div>';
        },
      );
      const output = cards.replace(
        /<[a-z][^>]*\sdata-exhibit-(?:id|code)\s*=[^>]*>/gi,
        (tag) => {
          if (/^<figure\b/i.test(tag)) return tag;
          const exhibit = resolve(tag);
          const markup = tag.replace(/\sdata-exhibit-(?:id|code)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
          if (!exhibit) return markup;
          references.add(exhibit.id);
          return markup.replace(/\s*(\/?)>$/, ' data-exhibit-card="' + exhibit.id + '"$1>');
        },
      );
      const images = inlineImageIds(output, courseId).map((id) => ({
        id: 'inline-' + id,
        title: 'Image',
        type: 'image',
        triggerTime: 0,
        url: this.mediaUrl(courseId, id),
      }));
      return {
        html: output,
        nodes: [...exhibits.filter((item) => references.has(item.id)), ...images],
      };
    };
  }

  rebuildContents(
    lesson: SnapshotLesson,
    snapshot: VersionSnapshot,
    courseId: string,
    language = snapshot.course.defaultContentLanguage,
    textCutoffCode?: string | null,
  ) {
    const loc = this.pickLocalization(lesson.localizations, language);
    const contents: unknown[] = [];
    const contentIdPrefix = lesson.contentIdPrefix || lesson.code;
    if (loc?.videoSegments?.length) {
      let offsetSeconds = 0;
      const firstSegmentId = loc.videoSegments[0].id;
      const isLegacyDefault =
        language === snapshot.course.defaultContentLanguage;
      const exhibitByCode = new Map(
        lesson.exhibits.map((exhibit) => [exhibit.code, exhibit]),
      );
      for (const [index, segment] of loc.videoSegments.entries()) {
        const legacySegment =
          isLegacyDefault && segment.id.startsWith('legacy:');
        const rootId = legacySegment
          ? `${contentIdPrefix}-video`
          : videoContentId(lesson.id, language, segment.id);
        const nodes = legacySegment
          ? this.buildVideoNodes(
              lesson,
              loc.language,
              courseId,
              segment.id,
              firstSegmentId,
            )
          : (lesson.triggers ?? []).flatMap((trigger, triggerIndex) => {
              if (
                trigger.language !== loc.language ||
                (trigger.videoSegmentId ?? firstSegmentId) !== segment.id ||
                trigger.timeSeconds === null ||
                !trigger.exhibitCode
              )
                return [];
              const exhibit = exhibitByCode.get(trigger.exhibitCode);
              return exhibit
                ? [
                    {
                      id: videoContentId(
                        rootId,
                        exhibit.code,
                        String(triggerIndex),
                      ),
                      ...this.exhibitFields(exhibit, loc.language, courseId),
                      triggerTime: trigger.timeSeconds,
                      ...(trigger.endTimeSeconds != null ? { triggerEndTime: trigger.endTimeSeconds } : {}),
                    },
                  ]
                : [];
            });
        const base = {
          id: rootId,
          type: 'video',
          title: '',
          mode: 'lecture',
          url: this.mediaUrl(courseId, segment.assetId),
          nodes,
          videoSegment: {
            id: segment.id,
            index,
            offsetSeconds,
            durationSeconds: segment.durationSeconds,
          },
        };
        contents.push(base);
        const segmentPoints = lesson.learningPoints.filter(
          (point) =>
            point.language === loc.language &&
            point.source === 'VIDEO' &&
            (point.videoSegmentId ?? firstSegmentId) === segment.id &&
            point.timeSeconds !== null,
        );
        if (segmentPoints.length > 0) {
          // Keep the established learner bookmark IDs and exhibit grouping for
          // old single-video lessons as they move to the segment projection.
          const videoPoints = [...segmentPoints].sort(
            (a, b) =>
              (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
              (a.timeSeconds ?? 0) - (b.timeSeconds ?? 0),
          );
          const starts = videoPoints.map((point) =>
            Math.max(0, Math.round(point.timeSeconds ?? 0)),
          );
          const buckets: Array<typeof nodes> = videoPoints.map(() => []);
          const orderedIndices = videoPoints
            .map((_, pointIndex) => pointIndex)
            .sort((a, b) => starts[a] - starts[b] || a - b);
          for (const node of nodes) {
            let targetIndex = orderedIndices[0];
            for (const pointIndex of orderedIndices) {
              if (starts[pointIndex] <= node.triggerTime)
                targetIndex = pointIndex;
            }
            buckets[targetIndex].push(node);
          }
          const usedIds = new Set<string>();
          for (const [pointIndex, point] of videoPoints.entries()) {
            const codePart =
              point.code.replace(/[^a-zA-Z0-9_-]/g, '') || `V${pointIndex + 1}`;
            const pointId = legacySegment
              ? `${contentIdPrefix}-video-${codePart}`
              : videoContentId(rootId, point.code);
            let id = pointId;
            let suffix = 2;
            while (usedIds.has(id)) id = `${pointId}-${suffix++}`;
            usedIds.add(id);
            contents.push({
              ...base,
              id,
              title: point.title?.trim() || loc.title || lesson.code,
              startSeconds: starts[pointIndex],
              nodes: buckets[pointIndex],
            });
          }
        }
        offsetSeconds += segment.durationSeconds ?? 0;
      }
    } else if (loc?.videoAssetId) {
      const videoUrl = this.mediaUrl(courseId, loc.videoAssetId);
      const nodes = this.buildVideoNodes(lesson, loc.language, courseId);
      const videoPoints = [...(lesson.learningPoints ?? [])]
        .filter((lp) => lp.source === 'VIDEO' && lp.language === loc.language)
        .sort(
          (a, b) =>
            (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
            (a.timeSeconds ?? 0) - (b.timeSeconds ?? 0),
        );
      if (videoPoints.length > 0) {
        const starts = videoPoints.map((lp) =>
          Math.max(0, Math.round(lp.timeSeconds ?? 0)),
        );
        const buckets: Array<typeof nodes> = videoPoints.map(() => []);
        const orderedIndices = videoPoints
          .map((_, index) => index)
          .sort((a, b) => starts[a] - starts[b] || a - b);
        for (const node of nodes) {
          let targetIndex = orderedIndices[0];
          for (const index of orderedIndices) {
            if (starts[index] <= node.triggerTime) targetIndex = index;
          }
          buckets[targetIndex].push(node);
        }
        const usedIds = new Set<string>();
        for (const [index, lp] of videoPoints.entries()) {
          const codePart =
            lp.code.replace(/[^a-zA-Z0-9_-]/g, '') || `V${index + 1}`;
          let id = `${contentIdPrefix}-video-${codePart}`;
          let suffix = 2;
          while (usedIds.has(id)) {
            id = `${contentIdPrefix}-video-${codePart}-${suffix++}`;
          }
          usedIds.add(id);
          contents.push({
            id,
            title: lp.title?.trim() || loc.title || lesson.code,
            type: 'video',
            mode: 'lecture',
            url: videoUrl,
            startSeconds: starts[index],
            nodes: buckets[index],
          });
        }
      } else {
        contents.push({
          id: `${contentIdPrefix}-video`,
          title: loc.title || lesson.code,
          type: 'video',
          mode: 'lecture',
          url: videoUrl,
          nodes,
        });
      }
    }
    if (loc?.textHtml) {
      const textPoints = (lesson.learningPoints ?? []).filter(
        (point) =>
          point.source === 'TEXT' && point.language === loc.language,
      );
      const headings = parseTextStructure(loc.textHtml);
      const projectText = this.textProjector(lesson, loc.language, courseId);
      if (headings.length === 0) {
        const text = projectText(loc.textHtml);
        contents.push({
          id: `${contentIdPrefix}-text`,
          title: loc.title || lesson.code,
          type: 'text',
          mode: 'lecture',
          html: text.html,
          ...(textCutoffCode !== undefined
            ? {
                previewHtml: previewTextThroughPoint(
                  text.html,
                  textCutoffCode,
                  textPoints,
                ),
              }
            : {}),
          nodes: text.nodes,
        });
      } else {
        // PRD 12.5.2：每个 H1 是一个文字学习点。Portal 按 contents 逐条渲染，
        // 所以这里按 H1 把正文拆成多条 text content，H2/H3 留在各自段落里。
        const orderedPoints = [...textPoints].sort(
          (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0),
        );
        const rows = orderedPoints.map((point, position) => ({
          id: String(position),
          code: point.code,
          title: point.title,
          point,
        }));
        const matches = matchTextPoints(headings, rows);
        const cutoff =
          textCutoffCode !== undefined
            ? previewCutoffHeading(headings, textCutoffCode, orderedPoints)
            : null;
        const segments = splitTextPointSegments(loc.textHtml);
        const usedIds = new Set<string>();
        for (const [position, heading] of headings.entries()) {
          const point = matches[position]?.point;
          // Relaxed Word-title matching may recover the preview cutoff and
          // title, but must never rename an existing unstamped content key.
          const matchesLegacyTitle = heading.legacyTitle !== undefined && point?.title === heading.legacyTitle;
          const identityCode =
            heading.code || point?.title === heading.title || matchesLegacyTitle
              ? point?.code
              : null;
          const codePart =
            identityCode?.replace(/[^A-Za-z0-9_-]/g, '') || String(position + 1);
          const baseId = `${contentIdPrefix}-text-${codePart}`;
          let id = baseId;
          let suffix = 2;
          while (usedIds.has(id)) id = `${baseId}-${suffix++}`;
          usedIds.add(id);
          const text = projectText(segments[position] ?? '');
          contents.push({
            id,
            title:
              (matchesLegacyTitle ? heading.title : point?.title?.trim()) ||
              heading.title ||
              loc.title ||
              lesson.code,
            type: 'text',
            mode: 'lecture',
            html: text.html,
            ...(textCutoffCode !== undefined
              ? {
                  previewHtml:
                    cutoff !== null && position <= cutoff ? text.html : '',
                }
              : {}),
            nodes: text.nodes,
          });
        }
      }
    }
    return contents;
  }

  private buildVideoNodes(
    lesson: SnapshotLesson,
    language: string,
    courseId: string,
    videoSegmentId?: string,
    defaultVideoSegmentId?: string,
  ) {
    const usedIds = new Set<string>();
    const uniqueId = (base: string) => {
      const clean = base.replace(/[^a-zA-Z0-9_-]/g, '') || 'exhibit';
      let id = clean;
      let suffix = 2;
      while (usedIds.has(id)) id = `${clean}-${suffix++}`;
      usedIds.add(id);
      return id;
    };
    const nodes: Array<{
      id: string;
      title: string;
      type: string;
      url?: string;
      triggerTime: number;
      triggerEndTime?: number;
    }> = [];
    for (const exhibit of lesson.exhibits) {
      const fields = this.exhibitFields(exhibit, language, courseId);
      const allTriggers = lesson.triggers.filter(
        (entry) =>
          entry.exhibitCode === exhibit.code && entry.language === language && entry.timeSeconds !== null,
      );
      const triggers = videoSegmentId
        ? allTriggers.filter(
            (entry) =>
              (entry.videoSegmentId ?? defaultVideoSegmentId) ===
              videoSegmentId,
          )
        : allTriggers;
      if (triggers.length > 0) {
        for (const trigger of triggers) {
          nodes.push({
            id: uniqueId(exhibit.code),
            ...fields,
            triggerTime: Math.max(0, trigger.timeSeconds ?? 0),
            ...(trigger.endTimeSeconds != null ? { triggerEndTime: trigger.endTimeSeconds } : {}),
          });
        }
      }
    }
    return nodes;
  }

  private mediaUrl(courseId: string, assetId: string): string {
    return `/api/portal/v1/media/${courseId}/assets/${assetId}`;
  }

  private pickLocalization<T extends { language: string }>(
    entries: T[] | undefined,
    language: string | undefined,
  ): T | undefined {
    if (!entries?.length) return undefined;
    return entries.find((entry) => entry.language === language) ?? entries[0];
  }

  private mapExhibitType(type: string): string {
    if (type === 'IMAGE') return 'image';
    if (type === 'VIDEO') return 'video';
    if (type === 'MODEL3D') return 'model3d';
    return 'image';
  }
}
export const lessonProjection = new LessonProjection();
