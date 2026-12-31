import {
  imageKnowledgeGaps,
  imageKnowledgeRequest,
} from './lecture-image-request';
import { prepareReviewedLecture } from './lecture-teaching';
import { compileTeachingPackage } from './teaching-package-publication';

const ref = {
  id: 'crossing',
  code: 'L2_E03',
  label: 'L2_E03 · Channel crossing',
  kind: 'image',
  value: '11111111-1111-4111-8111-111111111111.png',
  requires: [],
};
const description = 'Map of the route from Dover to Calais.';
const label = { en: 'Channel crossing', zh: '海峡航线' };
const pages = [
  { id: 'lesson', title: 'Voyage', contentMd: '[Map](refobj:crossing)' },
];
const release = {
  id: 'voyage',
  courseId: 'course',
  pages,
  versionTag: 'test',
  teachingPackage: compileTeachingPackage({
    courseId: 'course',
    releaseId: 'voyage',
    snapshot: { pages },
    authored: {
      glossary: [{ conceptId: ref.id, label, aliases: { en: [], zh: [] } }],
      cards: [
        {
          cardId: ref.id,
          type: 'ref_obj',
          topic: '*',
          conceptId: ref.id,
          canonicalPoint: description,
          bilingual: {
            conceptLabel: label,
            summary: { en: description, zh: '' },
            triggers: { en: [], zh: [] },
          },
          approvedPayload: {
            code: ref.code,
            aliases: ['Map-3'],
            refObjects: [ref],
          },
          useWhen: ['*'],
          doNotUseWhen: [],
          links: [],
          evidence: [],
          priority: 10,
          reviewerId: 'teacher',
        },
      ],
    },
  }),
};

describe('explicit Lecture image requests', () => {
  it.each([
    ['give it a one-line caption about trade', 'one-line caption'],
    ['use bullet points to explain the route', 'bullet points'],
    ['用一句话概括航线的意义', '用一句话'],
    ['请写一行图注介绍航线', '一行图注'],
  ])('leaves %s to the answer, not Wiki supplementation', (part, format) => {
    const request = imageKnowledgeRequest(
      'Show L2_E03. ' + part,
      [ref.code],
      [label.en],
    );
    if (!request) throw new Error('Expected a compound request');
    const facts = [
      'original caption',
      'one-line caption about the year',
      '图注的出处',
      'exact speed',
    ];
    expect(
      imageKnowledgeGaps(
        request,
        [format, ...facts],
        ['A map of trade routes'],
      ),
    ).toEqual(facts);
  });

  it.each([
    [
      'give it a one-line caption about trade.',
      'one-line caption about trade',
      'A map of trade routes.',
      'trade',
    ],
    ['写一行关于贸易的图注。', '关于贸易的图注', '古代贸易路线', '贸易'],
  ])(
    'keeps the mixed caption topic until supported: %s',
    (part, gap, summary, topic) => {
      const request = imageKnowledgeRequest(
        'Show L2_E03. ' + part,
        [ref.code],
        [label.en],
      );
      if (!request) throw new Error('Expected a compound request');
      expect(imageKnowledgeGaps(request, [gap], [summary])).toEqual([]);
      expect(imageKnowledgeGaps(request, [gap], ['A map.'])).toEqual([topic]);
      expect(
        imageKnowledgeGaps(request, [gap, 'exact speed'], [summary]),
      ).toEqual(['exact speed']);
    },
  );

  it.each([
    'Who wrote its one-line caption?',
    'Explain what the one-line caption means.',
  ])('keeps a question about an existing caption: %s', (question) => {
    const request = imageKnowledgeRequest(
      'Show L2_E03. ' + question,
      [ref.code],
      [label.en],
    );
    if (!request) throw new Error('Expected a compound request');
    expect(imageKnowledgeGaps(request, ['one-line caption'])).toEqual([
      'one-line caption',
    ]);
  });

  it('keeps narrower and qualified knowledge gaps even when they mention the image', () => {
    const request = imageKnowledgeRequest(
      '请展示 L2_E03，再告诉我出发地点和时间。',
      [ref.code],
      [label.en],
    );
    if (!request) throw new Error('Expected a compound request');
    const missing = [
      '出发地点',
      '出发时间',
      'L2_E03 的作者是谁？',
      '没有风时的航速',
    ];
    expect(
      imageKnowledgeGaps(request, [
        ref.code,
        '展示 L2_E03',
        '出发地点和时间',
        request.query,
        ...missing,
      ]),
    ).toEqual(missing);
  });

  it.each([
    [
      '请展示 L2_E03，再告诉我这项发明象征着什么。',
      'Channel crossing — 这项发明象征着什么。',
    ],
    ['请展示 L2_E03，甲方和乙方保持通信多久？', '甲方和乙方保持通信多久？'],
    [
      'Show L2_E03. What did they say about Europe and Asia?',
      'Channel crossing — What did they say about Europe and Asia?',
    ],
    [
      '请展示 L2_E03，国王和作家通信多久？',
      'Channel crossing — 国王和作家通信多久？',
    ],
    [
      'Show Map-3. Where did they land? When?',
      'Channel crossing — Where did they land? When?',
    ],
    ['Show L2_E03 and tell me why it sank.', 'Channel crossing — why it sank.'],
    [
      '请展示 L2_E03 的路线图，再说明被捕地点和目的地。',
      'Channel crossing — 再说明被捕地点和目的地。',
    ],
  ])('separates a display command from retrieval for %s', (message, query) => {
    expect(prepareReviewedLecture(release, message)).toMatchObject({
      kind: 'wiki',
      imageRequest: { query },
      focus: { ref: { id: ref.id } },
    });
  });

  it.each([
    'Show L2_E03 and compare it with the second map.',
    'Show L2_E03 and L2_E04. Where were they taken?',
    '请展示 L2_E03，如果风向相反，他们会在哪里靠岸？',
    'Show L2_E03 without explaining it, but tell me where they landed.',
    'Which ports are marked on L2_E03?',
    'Show L2_E03.',
  ])('does not rewrite ambiguous or restricted input %s', (message) => {
    expect(prepareReviewedLecture(release, message)).not.toHaveProperty(
      'imageRequest.query',
    );
  });

  it.each([
    'L2_E03',
    '请展示 L2_E03 的路线图。',
    '请展示L2_E03的路线图，不用解释。',
    '可以展示 L2_E03 吗？',
    '只给我看 Map-3，不要讲解。',
    'Show L2_E03.',
    'Show only L2_E03.',
    'Show me just L2_E03.',
    'Show L2_E03 again.',
    'Show the L2_E03 image.',
    '请展示编号为 L2_E03 的图片。',
    '请展示图片（L2_E03）。',
    'Show the image with code L2_E03.',
    'Show L2_E03 (Channel crossing).',
    '请展示 L2_E03 就可以了。',
    'Show me L2_E03 only.',
    'Could you please show me the map L2_E03?',
    'Please display Map-3, Channel crossing.',
    'Show L2_E03, the map of the route from Dover to Calais.',
    'Show L2_E03 without explaining it.',
    'Show the image L2_E03, please.',
  ])('keeps the approved display path for %s', (message) => {
    const plan = prepareReviewedLecture(release, message);
    expect(plan).toMatchObject({
      kind: 'reference',
      trace: { outcome: 'named_reference' },
      directAnswer: description + '\n\n[' + ref.label + '](refobj:crossing)',
    });
  });

  it.each([
    '请展示 L2_E03 的路线图，再告诉我目的地和出发地点。',
    '请展示L2_E03的路线图，在哪里靠岸？',
    '请展示 L2_E03，比较起点和终点。',
    '请展示 L2_E03 并标出起点。',
    '展示 Map-3，再说明目的地。',
    '展示 L2_E03，不用解释，只告诉我终点。',
    'Show L2_E03 and tell me where the boat arrived.',
    'Show L2_E03. Where did they land?',
    'Show only L2_E03 and name the ports.',
    '请展示编号为 L2_E03 的图片，在哪里靠岸？',
    'Show L2_E03 (where was it taken?).',
    'Show Map-3. Where did they land? When?',
    'Show L2_E03 and explain the route.',
    'Display L2_E03 and give me a one-line caption.',
    'Show L2_E03 in relation to the storm.',
    'Show L2_E03 without explaining it, but tell me where they landed.',
  ])('preserves the image and continues teaching for %s', (message) => {
    const plan = prepareReviewedLecture(release, message);
    expect(plan).toMatchObject({
      kind: 'wiki',
      focus: { ref: { id: ref.id } },
      followUp: false,
    });
    expect(plan).not.toHaveProperty('directAnswer');
  });

  it.each([
    'Show L2_E030.',
    '请只用文字介绍 L2_E03。',
    'Do not show the image L2_E03.',
  ])('does not force an image for %s', (message) => {
    const plan = prepareReviewedLecture(release, message);
    expect(plan.kind).not.toBe('reference');
  });
});
