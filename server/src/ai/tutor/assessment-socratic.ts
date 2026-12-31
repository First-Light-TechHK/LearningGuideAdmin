import type {
  KnowledgeClient,
  KnowledgeRelease,
} from '../../ks/contract/knowledge-client';
import { isApplicationAssessmentPage } from '../../ks/contract/knowledge-client';
import { assessmentBlocks } from '../../ks/contract/application-plan';
import type {
  SocraticDepth,
  SocraticPackage,
} from '../../ks/contract/socratic-package';
import type { ApplicationTutorDto } from '../dto/application-assessment.dto';
import type { Teaching } from './application-teaching';
import type {
  LlmProvider,
  LlmStreamOptions,
} from '../providers/llm-provider.interface';
import type {
  ApplicationDialogueState as State,
  TutorDecision,
} from './application-dialogue';
import { tableAnswer } from './table-answer';
import { assessClue } from './socratic-assistance';
import {
  asksForDefinition,
  chineseDefinitionTerm,
  englishDefinitionTerm,
} from './definition-request';
import { prepareReviewedLecture } from './lecture-teaching';
import { buildTutorContext } from './course-context';
import {
  conversationIntent,
  isTechnicalFeedback,
  technicalNotice,
  turnInstructions,
} from './question-cycle';
import {
  requestJson,
  runSocraticTurn,
  type SocraticState,
} from './socratic-dialogue';
import {
  attemptKey,
  guidanceRules,
  isOpenPrompt,
  guidedReply,
  type GuidanceState,
} from './socratic-guidance';
import {
  disclosureRules,
  leadingQuestion,
  unsafeExplanation,
} from './socratic-disclosure';
import { withSocraticOpening } from './socratic-opening';
import { coursewareForTurn, coursewareRules } from './courseware-context';

export interface AssessmentSession {
  version: 2;
  attemptScope?: string;
  retryOpening?: boolean;
  learning?: 'demonstrated' | 'prompted' | 'explained';
  paused?: boolean;
  card?: SocraticState;
  origin?: string;
  resumeGoal?: string;
  stepClosed?: boolean;
  anchor?: string;
  guidance?: GuidanceState;
  firstAttempt?: string;
  asked?: string[];
  generatedAsked?: string[];
  recap?: string;
  support?: 'explained' | 'prompted';
  returnTo?: {
    card?: SocraticState;
    firstAttempt?: string;
    pending: Pick<
      State,
      'question' | 'hint' | 'followUpId' | 'prompted' | 'depth'
    >;
  };
}

interface Resources {
  knowledge: KnowledgeClient;
  release?: KnowledgeRelease;
  reference: string;
  teaching?: Teaching;
  candidates: string[];
  provider: LlmProvider;
  runtime: Pick<LlmStreamOptions, 'model' | 'apiKey' | 'baseUrl'>;
  prompts: { basePrompt: string; modePrompt: string };
  signal: AbortSignal;
  decision: TutorDecision;
}

export function assessmentSocratic(
  input: ApplicationTutorDto,
  resources: Resources,
) {
  const {
    release,
    reference,
    candidates,
    decision,
    provider,
    runtime,
    prompts,
    signal,
  } = resources;
  const zh = input.locale === 'zh-CN';
  const local = (cn: string, en: string) => (zh ? cn : en);
  const prior = input.state;
  const session: AssessmentSession = { ...prior?.session, version: 2 };
  const pages =
    release?.pages.filter(
      (page) =>
        !isApplicationAssessmentPage(page.title) &&
        !assessmentBlocks(page.contentMd ?? '').some((block) =>
          block.some((section) => section.marker === 'A'),
        ),
    ) ?? [];
  // Only a completed attempt can reuse its own verified solution for discussion without KS.
  const published =
    !release && input.courseVersionId && session.learning && reference.trim()
      ? [input.question, reference].join('\n\n')
      : undefined;
  if (published)
    pages.push({ title: 'Application Test', contentMd: published });
  const safeTitles = new Set(pages.map((page) => page.title));
  const pack: SocraticPackage = release?.socraticPackage ?? {
    version: 1,
    misunderstandings: [],
    references: [],
  };
  const practiceId = '__course_practice__';
  const coursePractice = {
    id: practiceId,
    name: input.question,
    description: '',
    answerMd: '',
    definitions: [],
    questions: [],
  };
  const context = async (topic: string) => {
    if (!release || !pages.some((page) => page.contentMd?.trim())) return;
    return buildTutorContext(
      {
        async retrieveChunks(...args) {
          const chunks = await resources.knowledge.retrieveChunks(...args);
          return chunks.filter(
            (chunk) =>
              safeTitles.has(chunk.pageTitle) &&
              !assessmentBlocks(chunk.content).some((block) =>
                block.some((section) => section.marker === 'A'),
              ),
          );
        },
      },
      { ...release, pages },
      topic,
    );
  };
  const known = [
    input.question,
    input.answer,
    input.message,
    prior?.question,
    prior?.firstAttempt,
    session.firstAttempt,
    session.returnTo?.pending.question,
    session.returnTo?.firstAttempt,
  ]
    .filter(Boolean)
    .join('\n');
  // Only the validated diagnosis from the service is eligible here. Never
  // read the raw DTO teaching object or turn the diagnosis into a prompt.
  const unresolved = (active?: string) => {
    if (session.learning) return '';
    const { teaching } = resources;
    if (!teaching) return reference;
    const checks = teaching.diagnosis?.checks ?? [];
    const completed = new Set(prior?.completed.map(({ key }) => key));
    const gaps = teaching.gaps.filter((gap) => gap.kind !== 'propagated');
    const local = active && gaps.find((gap) => gap.cardId === active);
    const remaining = gaps.filter(
      (gap) =>
        gap !== local &&
        !completed.has(checks.length ? 'goal:' + gap.key : gap.goal) &&
        !completed.has(gap.cardId),
    );
    const anchors = checks.filter(
      ({ key }) =>
        (!local || key !== local.key) && !completed.has('goal:' + key),
    );
    return [
      local && checks.some(({ key }) => key === local.key) ? '' : reference,
      ...anchors.map(({ anchor }) => anchor),
      ...remaining.flatMap((gap) => [
        gap.cause,
        pack.misunderstandings.find((entry) => entry.id === gap.cardId)
          ?.answerMd,
      ]),
    ]
      .filter(Boolean)
      .join('\n');
  };
  const future = unresolved();
  const attemptFor = (key?: string) =>
    key &&
    [input.message, session.firstAttempt].find(
      (attempt) => attempt && attemptKey(attempt) === key,
    );
  const base = {
    known,
    future,
    pack:
      session.card?.cardId === practiceId
        ? {
            ...pack,
            misunderstandings: [...pack.misunderstandings, coursePractice],
          }
        : pack,
    pages,
    provider,
    runtime,
    signal,
    prompts,
    locale: input.locale,
    candidateIds: candidates,
    practiceSeed: input.evaluationId,
    topic: prior?.question ?? input.question,
    retrievePracticePassages: async (topic: string) =>
      (await context(topic))?.passages,
  };
  const unavailable = local(
    '这一步暂时无法核实，请稍后重试。',
    'I could not verify this step. Please retry.',
  );
  const reply = (
    state: State,
    text: string,
    update: Partial<AssessmentSession> = {},
    fallback = false,
  ) => ({
    status: 'active' as const,
    text,
    state: { ...state, session: { ...session, ...update } },
    safeFallback: fallback,
    completion: undefined,
  });
  function unsafe(
    text: string,
    question?: string,
    helped = false,
    closed = '',
  ) {
    const target =
      closed || !question
        ? unresolved(session.card?.cardId ?? session.origin)
        : future;
    if (unsafeExplanation(text, known, target)) return true;
    if (!question || !text.endsWith(question)) return false;
    // A verified explanation is now known, but only after checking it
    // against the rest of the unfinished assignment above.
    return leadingQuestion(
      question,
      known + '\n' + closed,
      future,
      text.slice(0, -question.length).trim(),
      undefined,
      helped ? 'L2' : 'L1',
    );
  }
  const cardTurn = (
    state: State,
    turn: Awaited<ReturnType<typeof runSocraticTurn>>,
    prefix = '',
  ) => {
    const { log, blocks, state: card } = turn;
    decision.socratic = log;
    decision.action = log.action;
    decision.cardId = card?.cardId ?? log.cardId;
    if (log.nextQuestionId && !log.nextPracticeSource && !card?.correctionCheck)
      decision.source = 'follow_up';
    if (log.outcome === 'explained')
      decision.explanationSource = session.card?.review
        ? 'prerequisite'
        : session.card?.correctionCheck
          ? 'misunderstanding'
          : 'follow_up';
    if (log.practiceEnd) decision.fallback = log.practiceEnd;
    decision.depth = log.nextDepth ?? log.depth;
    const text = blocks?.join('\n\n');
    const lastBlock = blocks?.at(-1);
    const delivered = [prefix && !blocks?.includes(prefix) ? prefix : '', text]
      .filter(Boolean)
      .join('\n\n');
    const followUp =
      (card || turn.resumeGuidance) && lastBlock && /[?？]$/u.test(lastBlock)
        ? lastBlock
        : undefined;
    const closed =
      log.outcome || card?.correctionCheck
        ? blocks?.slice(0, -1).join('\n')
        : undefined;
    if (
      !text ||
      unsafe(
        delivered,
        followUp,
        !!(card?.clarified || turn.resumeGuidance?.firstAttempt),
        closed,
      ) ||
      delivered.length > 15990
    ) {
      decision.fallback = 'unverified_card';
      return reply(state, unavailable, {}, true);
    }
    if (log.action === 'system_feedback') return reply(state, text);
    if (log.action === 'decision_unavailable')
      return reply(state, text, {}, true);
    if (
      ['stop', 'summary_stop', 'practice_stop', 'summary'].includes(log.action)
    )
      return reply(state, text, { paused: log.action !== 'summary' });
    const support =
      session.returnTo || session.learning
        ? session.support
        : session.support === 'explained' ||
            log.outcome === 'explained' ||
            card?.correctionCheck
          ? ('explained' as const)
          : (session.support ??
            (card?.clarified || log.outcome === 'prompted'
              ? ('prompted' as const)
              : undefined));
    const question = blocks?.at(-1) ?? state.question;
    const clarified = !!card?.clarified;
    const recap =
      log.outcome && !clarified && blocks && blocks.length > 1
        ? blocks.slice(0, -1).join('\n\n')
        : session.recap;
    return reply(
      {
        ...state,
        ...(state.outcomes &&
          log.outcome &&
          session.card &&
          !session.returnTo &&
          !session.learning && { outcomes: [...state.outcomes, log.outcome] }),
        question: card && !clarified ? question : state.question,
        prompted: clarified,
        followUpId: card?.questionId,
        depth: log.nextDepth ?? state.depth,
        hint: clarified
          ? log.decision === 'insufficient'
            ? text
            : question
          : undefined,
      },
      delivered,
      {
        card,
        support,
        anchor:
          card?.cardId === practiceId
            ? session.anchor
            : (card?.cardId ?? session.anchor),
        recap,
        firstAttempt: attemptFor(card?.firstAttempt),
        asked: card?.asked ?? session.asked,
        generatedAsked: card?.generatedAsked ?? session.generatedAsked,
      },
    );
  };
  async function openCard(
    id: string,
    depth: SocraticDepth,
    state: State,
    prefix: string,
  ) {
    const claim =
      decision.match === 'diagnosis'
        ? input.answer
        : prior?.pendingMatch?.id === id &&
            prior.firstAttempt &&
            decision.reusedClaim
          ? prior.firstAttempt
          : input.message || input.answer;
    session.origin = id;
    if (
      prior &&
      (prior.key.startsWith('goal:') ||
        [
          'basis',
          'task',
          'reasoning',
          'equilibrium',
          'stability',
          'synthesis',
        ].includes(prior.key)) &&
      !state.completed.some((row) => row.key === prior.key)
    ) {
      session.resumeGoal = prior.key;
      session.stepClosed =
        !!state.steps && state.steps.active !== prior.steps?.active;
    }
    const turn = await runSocraticTurn({
      ...base,
      message: claim,
      confirmed: { id, depth, evidence: claim },
      state: session.asked
        ? {
            cardId: '',
            answered: [],
            lowMisses: 0,
            asked: session.asked,
            generatedAsked: session.generatedAsked,
          }
        : undefined,
    });
    const result = cardTurn(state, turn, prefix);
    if (!result.state.session.card) {
      if (prior?.prompted)
        return reply(
          prior,
          unavailable,
          {
            ...prior.session,
            origin: prior.session?.origin,
            resumeGoal: prior.session?.resumeGoal,
            stepClosed: prior.session?.stepClosed,
          },
          true,
        );
      // A blocked correction cannot become a grading key for a question the learner never saw.
      const probe = local(
        '原题中哪个条件支持你的判断？',
        'Which condition in the original problem supports your claim?',
      );
      return reply(
        { ...state, key: 'basis', question: probe },
        probe,
        { origin: undefined, resumeGoal: undefined },
        true,
      );
    }
    return result;
  }
  function definitionFor(topic: string) {
    if (
      !release ||
      !(chineseDefinitionTerm(topic) || englishDefinitionTerm(topic))
    )
      return;
    if (release.teachingPackage !== undefined) {
      let text: string | undefined;
      prepareReviewedLecture(
        release,
        topic,
        undefined,
        undefined,
        [],
        input.locale,
        {
          collectOrdered: (entries) => {
            text = entries.definition?.text;
          },
        },
      );
      return text;
    }
    const definitions = new Map(
      pack.misunderstandings
        .flatMap((card) => card.definitions)
        .filter(
          (item) =>
            item.name && item.answerMd && asksForDefinition(topic, item.name),
        )
        .map((item) => [item.id, item.answerMd]),
    );
    if (definitions.size === 1) return [...definitions.values()][0];
  }
  async function ordinary(state: State, message: string) {
    const topic = session.guidance?.goal ?? message;
    const definition = definitionFor(topic);
    const material = definition ? undefined : await context(topic);
    const knowledge = definition ?? material?.text ?? published ?? '';
    const coursewareContext = coursewareForTurn(input.coursewareContext);
    if (!knowledge && !coursewareContext)
      return reply(state, unavailable, { ...prior?.session }, true);
    const raw = await requestJson(
      provider,
      runtime,
      turnInstructions(
        [
          guidanceRules(session.guidance, session.firstAttempt),
          coursewareContext ? coursewareRules('SOCRATIC') : '',
        ].join('\n'),
        prompts,
      ),
      {
        message,
        knowledge,
        locale: input.locale,
        ...(coursewareContext && {
          courseware: JSON.parse(coursewareContext) as unknown,
        }),
      },
      signal,
    );
    const turn = guidedReply({
      raw: JSON.stringify(raw) ?? '',
      message,
      knowledge,
      state: session.guidance,
      zh,
      coursewareContext,
      history: [
        ...(session.firstAttempt
          ? [{ role: 'user', content: session.firstAttempt }]
          : []),
        ...(session.recap
          ? [{ role: 'assistant', content: session.recap }]
          : []),
      ],
    });
    decision.socratic = turn.log;
    decision.action = turn.log.action;
    const question = turn.text.split('\n\n').at(-1);
    const followUp =
      turn.state && question && /[?？]$/u.test(question) ? question : undefined;
    if (
      turn.log.action === 'decision_unavailable' ||
      unsafe(turn.text, followUp, !!turn.state?.firstAttempt, turn.explanation)
    )
      return reply(state, unavailable, {}, true);
    if (turn.log.action === 'stop' || turn.log.action === 'summary_stop')
      return reply(state, turn.text, { paused: true });
    if (!turn.state && session.returnTo) return back(state, turn.text);
    const text =
      session.learning && !session.returnTo && turn.opening
        ? withSocraticOpening(turn.text, zh, turn.opening)
        : turn.text;
    return reply(state, text, {
      guidance: turn.state,
      firstAttempt: attemptFor(
        turn.state?.firstAttempt ?? turn.state?.clarification,
      ),
      recap:
        turn.log.action === 'conclude'
          ? (turn.explanation ?? turn.text)
          : session.recap,
    });
  }
  function savePending(state: State) {
    if (session.learning || session.returnTo) return;
    const { question, hint, followUpId, prompted, depth } = state;
    session.returnTo = {
      pending: { question, hint, followUpId, prompted, depth },
      card: session.card,
      firstAttempt: session.firstAttempt,
    };
  }
  function back(state: State, text: string) {
    const saved = session.returnTo;
    const question =
      saved?.pending.hint ?? saved?.pending.question ?? state.question;
    return reply(
      { ...state, ...saved?.pending },
      [
        text,
        local('回到刚才的问题。', 'Back to the previous question.'),
        question,
      ]
        .filter(Boolean)
        .join('\n\n'),
      {
        firstAttempt: saved?.firstAttempt,
        card: saved?.card,
        returnTo: undefined,
        guidance: undefined,
        paused: false,
      },
    );
  }
  let resumed:
    { text: string; target: string; corrected?: boolean } | undefined;
  async function intercept() {
    if (!prior) return;
    const current = { ...prior, session };
    const message = input.message;
    const intent =
      session.paused && /^continue[.!]?$/i.test(message.trim())
        ? 'resume'
        : conversationIntent(message);
    if (
      input.regenerate &&
      (session.card || session.guidance || session.learning || session.paused)
    ) {
      decision.action = 'regenerate';
      if (
        prior.prompted &&
        prior.hint &&
        session.card &&
        !session.paused &&
        (input.regenerate === prior.hint ||
          input.regenerate.endsWith('\n\n' + prior.hint))
      ) {
        const target = pack.misunderstandings.find(
          (c) => c.id === session.card?.cardId,
        );
        const answer = target?.questions.find(
          (q) => q.id === session.card?.questionId,
        )?.answerMd;
        const prefix = input.regenerate.slice(0, -prior.hint.length);
        const context = [known, prior.hint].join('\n');
        const protectedAnswer = [answer, future].filter(Boolean).join('\n');
        const parts = prior.hint.split('\n\n');
        const previous = parts.pop()!;
        const lead = prefix + parts.join('\n');
        if (
          prefix &&
          leadingQuestion(
            previous,
            context,
            protectedAnswer,
            lead,
            undefined,
            'L2',
          )
        )
          return reply(current, prior.hint);
        if (answer) {
          const raw = await requestJson(
            provider,
            runtime,
            turnInstructions(
              'Rephrase the last clue as one short open question. Return JSON with question and disclosure. Preserve its meaning and language. No new facts, values, explanations or answers.' +
                disclosureRules,
              prompts,
            ),
            { question: prior.question, clue: previous },
            signal,
          );
          const clue =
            raw && typeof raw === 'object' && 'question' in raw
              ? raw.question
              : undefined;
          if (
            typeof clue === 'string' &&
            clue.length <= 200 &&
            isOpenPrompt(clue, answer, context, 'L2') &&
            assessClue({
              previous: prior.question,
              candidate: clue,
              known,
              help: true,
            }) === 'clue' &&
            !leadingQuestion(
              clue,
              context,
              protectedAnswer,
              lead,
              raw && typeof raw === 'object' && 'disclosure' in raw
                ? raw.disclosure
                : undefined,
              'L2',
            )
          ) {
            const revised = [...parts, clue].join('\n\n');
            return reply({ ...current, hint: revised }, prefix + revised);
          }
        }
      }
      return reply(current, input.regenerate);
    }
    if (input.regenerate) return;
    if (isTechnicalFeedback(message) && !prior.pendingAction) {
      decision.action = 'system_feedback';
      return reply(current, technicalNotice(zh));
    }
    if (
      intent === 'stop' ||
      intent === 'summary_stop' ||
      intent === 'summary'
    ) {
      decision.action = intent;
      const end = intent !== 'summary';
      const recap =
        session.recap ||
        local('尚无已核实的结论。', 'No conclusion has been verified yet.');
      return reply(
        current,
        [
          intent === 'stop' ? '' : recap,
          end
            ? local(
                '先到这里。可以随时继续。',
                'Paused. You can resume at any time.',
              )
            : (session.guidance?.question ??
              (session.learning && !session.card
                ? ''
                : (prior.hint ?? prior.question))),
        ]
          .filter(Boolean)
          .join('\n\n'),
        { paused: end },
      );
    }
    if (intent === 'resume' && (session.paused || session.returnTo)) {
      if (session.returnTo) return back(current, '');
      return reply(
        current,
        session.guidance?.question ??
          (session.learning && !session.card
            ? local('还想讨论什么？', 'What would you like to explore?')
            : (prior.hint ?? prior.question)),
        { paused: false },
      );
    }
    if (session.learning && release && !prior.pendingAction) {
      const lookup = tableAnswer(
        release.teachingPackage,
        message,
        input.locale,
      );
      if (lookup) return reply(current, lookup);
    }
    if (session.paused) {
      session.paused = false;
      prior.session = session;
    }
    if (
      intent === 'new_topic' ||
      intent === 'practice' ||
      chineseDefinitionTerm(message) ||
      (prior.guidanceVersion === 1 &&
        englishDefinitionTerm(message) &&
        definitionFor(message))
    ) {
      savePending(prior);
      session.guidance = undefined;
      session.firstAttempt = undefined;
      session.card = undefined;
      if (intent === 'practice') {
        const origin = session.anchor ?? practiceId;
        const turn = await runSocraticTurn({
          ...base,
          message,
          pack:
            origin === practiceId
              ? {
                  ...pack,
                  misunderstandings: [
                    ...pack.misunderstandings,
                    coursePractice,
                  ],
                }
              : pack,
          practiceFrom: origin,
          state: {
            cardId: origin,
            answered: [],
            lowMisses: 0,
            asked: session.asked,
            generatedAsked: session.generatedAsked,
          },
        });
        const result = cardTurn(current, turn);
        if (turn.state || !session.returnTo) return result;
        return back(current, result.text);
      }
      return ordinary(current, message);
    }
    if (session.card) {
      const turn = await runSocraticTurn({
        ...base,
        state: session.card,
        hint: prior.hint,
        firstAttempt: session.firstAttempt,
        message,
      });
      if (!turn.blocks) {
        savePending(prior);
        session.card = undefined;
        session.firstAttempt = undefined;
        return ordinary(current, message);
      }
      const result = cardTurn(current, turn);
      if (turn.log.action === 'system_feedback') return result;
      if (turn.resumeGuidance && !result.safeFallback) {
        result.state.session.guidance = turn.resumeGuidance;
        result.state.session.card = undefined;
        result.state.session.firstAttempt = attemptFor(
          turn.resumeGuidance.firstAttempt ?? turn.resumeGuidance.clarification,
        );
        return result;
      }
      if (
        result.safeFallback ||
        turn.state ||
        result.state.session.paused ||
        turn.log.action === 'summary' ||
        turn.log.action === 'decision_unavailable'
      )
        return result;
      if (session.returnTo) return back(current, result.text);
      if (session.learning) return result;
      const key = session.origin ?? prior.key;
      const exposed = input.seen?.includes(key) || input.seen?.includes('*');
      const outcome =
        result.state.session.support === 'explained'
          ? 'explained'
          : exposed || result.state.session.support === 'prompted'
            ? 'prompted'
            : 'independent';
      if (result.state.outcomes) prior.outcomes = result.state.outcomes;
      prior.completed = [...prior.completed, { key, outcome }];
      const interrupted = session.resumeGoal;
      const stepClosed = session.stepClosed;
      prior.session = {
        ...result.state.session,
        origin: undefined,
        resumeGoal: undefined,
        stepClosed: undefined,
        support: undefined,
        recap: result.text,
      };
      Object.assign(session, prior.session);
      const target =
        interrupted ??
        prior.route?.find(
          (id) => !prior.completed.some((row) => row.key === id),
        ) ??
        'synthesis';
      resumed = {
        text: result.text,
        target,
        corrected: !stepClosed && outcome === 'explained' && !!interrupted,
      };
      return;
    }
    if (session.guidance || session.learning || session.returnTo) {
      if (pack.misunderstandings.length) {
        const turn = await runSocraticTurn({
          ...base,
          message,
          guidance: session.guidance,
          firstAttempt: session.firstAttempt,
          candidateIds: undefined,
        });
        if (turn.blocks) {
          const result = cardTurn(current, turn);
          if (!result.safeFallback) {
            result.state.session.guidance = turn.resumeGuidance;
            if (turn.resumeGuidance)
              result.state.session.firstAttempt = attemptFor(
                turn.resumeGuidance.firstAttempt ??
                  turn.resumeGuidance.clarification,
              );
          }
          return result;
        }
      }
      return ordinary(current, message);
    }
  }
  return {
    openCard,
    intercept,
    get resumed() {
      return resumed;
    },
  };
}
