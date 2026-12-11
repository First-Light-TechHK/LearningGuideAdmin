import type { KnowledgeRelease } from '../ks/contract/knowledge-client';
import type { ApplicationReferenceAnswer } from '../contracts/application-assessment';

const normalise = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();

type AssessmentReference = ApplicationReferenceAnswer & {
  assessmentCriteria?: string;
};

type AssessmentSection = {
  marker: string;
  number: string;
  lines: string[];
};

function assessmentBlocks(markdown: string): AssessmentSection[][] {
  const blocks: AssessmentSection[][] = [];
  let block: AssessmentSection[] | undefined;
  let section: AssessmentSection | undefined;
  let fence: string | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter) {
      if (!fence) fence = delimiter[1];
      else if (
        delimiter[1][0] === fence[0] &&
        delimiter[1].length >= fence.length &&
        !delimiter[2].trim()
      )
        fence = undefined;
      section?.lines.push(line);
      continue;
    }
    const header = fence
      ? null
      : /^(?:\*\*)?([QAC])(\d+)\s*:\s*(.*)$/.exec(line);
    if (!header) {
      section?.lines.push(line);
      continue;
    }
    const [, marker, number, text] = header;
    if (marker === 'Q') {
      block = [];
      blocks.push(block);
    }
    section = { marker, number, lines: [text] };
    block?.push(section);
  }
  return blocks;
}

/** Match the complete authored question; similarity alone cannot identify an answer. */
export function applicationReference(
  release: KnowledgeRelease,
  question: string,
): AssessmentReference {
  const unavailable = {
    status: 'unavailable',
    contentMarkdown: null,
    sourceTitle: null,
  } as const;
  let result: AssessmentReference | undefined;
  const target = normalise(question);
  for (const page of release.pages) {
    for (const block of assessmentBlocks(page.contentMd ?? '')) {
      const [prompt, answer, criteria] = block;
      if (normalise(prompt.lines.join('\n')) !== target) continue;
      if (
        result ||
        answer?.marker !== 'A' ||
        answer.number !== prompt.number ||
        block.length > 3 ||
        (criteria &&
          (criteria.marker !== 'C' || criteria.number !== prompt.number))
      )
        return unavailable;
      const contentMarkdown = answer.lines.join('\n').trim();
      if (!contentMarkdown) return unavailable;
      const assessmentCriteria = criteria?.lines.join('\n').trim();
      result = {
        status: 'available',
        contentMarkdown,
        sourceTitle: page.title,
        ...(assessmentCriteria ? { assessmentCriteria } : {}),
      };
    }
  }
  return result ?? unavailable;
}
