import { createHash } from 'node:crypto';
import {
  isApplicationAssessmentPage,
  type KnowledgeRelease,
  type KnowledgeReleasePage,
} from './knowledge-client';
import type {
  SocraticMisunderstanding,
  SocraticPackage,
} from './socratic-package';
import type { ApplicationAssessmentRequest } from '../../contracts/application-assessment';

export const normalise = (text: string) =>
  text
    .normalize('NFC')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .replace(/ +([,，。！？])/g, '$1')
    .trim();

type AssessmentSection = {
  marker: string;
  number: string;
  lines: string[];
};

export function assessmentBlocks(markdown: string): AssessmentSection[][] {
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

export function questionBinding(
  courseId: string,
  page: Pick<KnowledgeReleasePage, 'id' | 'title'>,
  key: string,
) {
  return createHash('sha256')
    .update(JSON.stringify([courseId, page.id ?? page.title, key]))
    .digest('hex');
}

type Subject = ApplicationAssessmentRequest['discipline'];
type Profile = 'Science' | 'humanities' | 'general';
type Plan = {
  dimensions: { key: string; name: string }[];
  method: string[];
  goals: string[];
  links: string[];
  source: 'criteria' | 'general' | 'ai';
  ratio: boolean;
};
type Plans = Record<Profile, Record<'en-GB' | 'zh-CN', Plan>>;
export type ApplicationPlans = { version: 1; questions: Record<string, Plans> };

function orderCards(ids: string[], cards: SocraticMisunderstanding[]) {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const ordered: SocraticMisunderstanding[] = [];
  const visited = new Set<string>();
  function add(id: string) {
    const card = byId.get(id);
    if (!card || visited.has(id)) return;
    visited.add(id);
    if (card.parentId && ids.includes(card.parentId)) add(card.parentId);
    ordered.push(card);
  }
  ids.forEach(add);
  return ordered;
}

export function buildPlan(
  question: string,
  answer: string,
  criteria: string | undefined,
  ids: string[],
  cards: SocraticMisunderstanding[],
  profile: Profile,
  zh: boolean,
): Plan {
  const local = (cn: string, en: string) => (zh ? cn : en);
  const material = question + '\n' + answer;
  const science = profile === 'Science';
  const ratio =
    science &&
    /payoff|收益矩阵|博弈/i.test(material) &&
    /fitness|种群|population|适应度/i.test(material);
  const dynamics =
    science &&
    /equilibri|trajectory|differential equation|平衡|轨迹|微分方程/i.test(
      material,
    );
  const argument =
    profile === 'humanities' &&
    /premise|philosoph|argument|论证|哲学|前提/i.test(material);
  const linked = orderCards(ids, cards);
  const concepts = [
    ...new Set(
      linked
        .flatMap((card) => card.definitions.map((d) => d.name.trim()))
        .filter((s) => s && s.length <= 70 && !/[?？=]/.test(s)),
    ),
  ];
  let names: string[];
  let goals: string[];
  if (ratio) {
    names = zh
      ? [
          '博弈收益与收益矩阵',
          '种群竞争模型',
          '公式及各项含义',
          '数学建模',
          '计算与方程求解',
          '混合比例与稳定性',
        ]
      : [
          'Game theory and payoffs',
          'Population competition',
          'Meaning of the terms',
          'Mathematical modelling',
          'Calculation and equations',
          'Mixed equilibrium and stability',
        ];
    goals = zh
      ? [
          '列出不同相遇情形，构建收益矩阵',
          '按种群比例加权，比较双方的平均适应度',
          '求混合平衡比例，检查偏离后种群如何变化',
        ]
      : [
          'Organise the encounter outcomes in a payoff matrix',
          'Weight the payoffs by population share to compare mean fitness',
          'Find the mixed equilibrium and check how the population responds to a small change',
        ];
  } else if (science) {
    names = zh
      ? ['问题理解与条件', '建模与推理', '求解过程', '结论与检验']
      : [
          'Conditions and assumptions',
          'Model and reasoning',
          'Solution process',
          'Conclusion and checks',
        ];
    goals = dynamics
      ? zh
        ? [
            '确定状态变量与变化条件',
            '建立描述变化的关系，求平衡点',
            '比较平衡点附近的变化方向，解释稳定性',
          ]
        : [
            'Identify state variables and conditions for change',
            'Model the change and locate equilibria',
            'Check the direction of change around each equilibrium',
          ]
      : zh
        ? [
            '从已知条件确定需要解释的量或现象',
            '用相关原理建立关系并推导',
            '对照原题检验结论及适用条件',
          ]
        : [
            'Identify the quantities or phenomena to explain',
            'Use the relevant principles to derive a relationship',
            'Check the conclusion against the original conditions',
          ];
  } else if (profile === 'humanities') {
    names = argument
      ? zh
        ? ['概念界定', '前提与推论', '异议与回应']
        : ['Concepts', 'Premises and inference', 'Objections and response']
      : zh
        ? ['历史语境', '史料依据', '因果与解释']
        : [
            'Historical context',
            'Source evidence',
            'Causes and interpretation',
          ];
    goals = argument
      ? zh
        ? ['界定核心概念和主张', '辨析论据、前提与推论', '考察反例并回应原题']
        : [
            'Clarify the concepts and claim',
            'Connect the premises to the conclusion',
            'Consider a counterexample and address the question',
          ]
      : zh
        ? ['厘清时间和历史语境', '比较史料与叙述立场', '检验不同解释并说明依据']
        : [
            'Establish the chronology and context',
            'Compare sources and perspectives',
            'Test competing interpretations against the evidence',
          ];
  } else {
    names = zh
      ? ['问题理解', '依据与推理', '结论与检验']
      : [
          'Task understanding',
          'Evidence and reasoning',
          'Conclusion and checks',
        ];
    goals = zh
      ? ['明确问题要求', '说明依据和推理', '回到原题核对结论']
      : [
          'Identify the task',
          'Explain the evidence and reasoning',
          'Check the conclusion against the task',
        ];
  }
  const authored = criteria
    ?.split(/\r?\n/)
    .map((s) => s.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim())
    .filter(Boolean);
  if (authored?.length) {
    names = authored.map((line, i) => {
      const label = /^(?:\[([^\]]+)\]|([^:：]{2,48})[:：])/.exec(line);
      const title = label?.[1] ?? label?.[2];
      return title && !/[=\\$]/.test(title)
        ? title
        : local('评估项 ', 'Criterion ') + (i + 1);
    });
  } else if (concepts.length && !ratio)
    names.splice(1, 0, ...concepts.slice(0, 8));
  const method = [...goals];
  if (concepts.length)
    method.splice(
      1,
      0,
      local('联系相关概念，', 'Connect the relevant concepts, ') +
        concepts.slice(0, 5).join(zh ? '、' : ', '),
    );
  return {
    goals,
    method,
    links: linked.map((c) => c.id),
    ratio,
    source: authored?.length ? 'criteria' : 'general',
    dimensions: names.map((name, i) => ({
      key: (authored?.length ? 'c' : 'd') + (i + 1),
      name,
    })),
  };
}

export function compileApplicationPlans(
  courseId: string,
  pages: Array<{
    id?: string;
    title: string;
    contentMd?: string;
    sectionTags?: unknown;
  }>,
  pack?: SocraticPackage,
): { applicationPlans?: ApplicationPlans } {
  const questions: Record<string, Plans> = {};
  for (const page of pages.filter((p) =>
    isApplicationAssessmentPage(p.title),
  )) {
    const tags = Object.entries(
      (page.sectionTags ?? {}) as Record<string, string[]>,
    );
    for (const block of assessmentBlocks(page.contentMd ?? '')) {
      const [q, a, c] = block;
      if (
        !a ||
        a.marker !== 'A' ||
        a.number !== q.number ||
        block.length > 3 ||
        (c && (c.marker !== 'C' || c.number !== q.number))
      )
        continue;
      const target = normalise(q.lines.join('\n'));
      const bindings = tags.filter(
        ([k, v]) =>
          k.startsWith('application:') && Array.isArray(v) && v[0] === target,
      );
      if (bindings.length > 1) continue;
      const key = questionBinding(courseId, page, bindings[0]?.[0] ?? target);
      const make = (profile: Profile, zh: boolean) =>
        buildPlan(
          target,
          a.lines.join('\n'),
          c?.lines.join('\n'),
          bindings[0]?.[1].slice(1) ?? [],
          pack?.misunderstandings ?? [],
          profile,
          zh,
        );
      const versions = (profile: Profile) => ({
        'zh-CN': make(profile, true),
        'en-GB': make(profile, false),
      });
      questions[key] = {
        Science: versions('Science'),
        humanities: versions('humanities'),
        general: versions('general'),
      };
    }
  }
  return Object.keys(questions).length
    ? { applicationPlans: { version: 1, questions } }
    : {};
}

const coursePlans = new Map<string, Plan>();

export function planFor(
  input: Pick<
    ApplicationAssessmentRequest,
    'locale' | 'question' | 'courseVersionId'
  > & {
    discipline?: Subject;
  },
  binding: {
    bindingId?: string;
    contentMarkdown: string | null;
    assessmentCriteria?: string;
    gradingPolicy?: 'per-question-v1';
    cardIds?: string[];
  },
  release?: KnowledgeRelease,
) {
  const profile =
    input.discipline === 'Science'
      ? 'Science'
      : input.discipline
        ? 'humanities'
        : 'general';
  // Published course content has its own lifetime, independent of KS plans and card links.
  if (input.courseVersionId) {
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          binding.bindingId,
          input.locale,
          input.discipline,
          input.question,
          binding.contentMarkdown,
          binding.assessmentCriteria,
          binding.gradingPolicy,
        ]),
      )
      .digest('hex');
    const cached = coursePlans.get(key);
    if (cached) return cached;
    const plan = buildPlan(
      input.question,
      binding.contentMarkdown ?? '',
      binding.assessmentCriteria,
      [],
      [],
      profile,
      input.locale === 'zh-CN',
    );
    // Keep the tutor's route separate from the single whole-answer evidence key.
    if (
      binding.gradingPolicy === 'per-question-v1' &&
      !binding.assessmentCriteria
    ) {
      plan.source = 'ai';
      plan.dimensions = [
        {
          key: 'd1',
          name:
            input.locale === 'zh-CN' ? '整体作答评价' : 'Overall assessment',
        },
      ];
    }
    if (coursePlans.size >= 128)
      coursePlans.delete(coursePlans.keys().next().value!);
    coursePlans.set(key, plan);
    return plan;
  }
  const stored =
    binding.bindingId &&
    release?.applicationPlans?.questions[binding.bindingId];
  if (stored) return stored[profile][input.locale];
  if (!binding.contentMarkdown && !binding.assessmentCriteria) {
    const plan = buildPlan(
      input.question,
      '',
      undefined,
      [],
      [],
      'general',
      input.locale === 'zh-CN',
    );
    plan.dimensions = [
      {
        key: 'd1',
        name:
          input.locale === 'zh-CN' ? '可观察的作答内容' : 'Observable evidence',
      },
    ];
    return plan;
  }
  return buildPlan(
    input.question,
    binding.contentMarkdown ?? '',
    binding.assessmentCriteria,
    binding.cardIds ?? [],
    release?.socraticPackage?.misunderstandings ?? [],
    profile,
    input.locale === 'zh-CN',
  );
}
