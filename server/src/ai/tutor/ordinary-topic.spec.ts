import { openingMismatch } from './ordinary-topic';

const request =
  '我对欧洲历史不是很了解，能跟我解释一下项链事件与European Enlightenment历史课程的背景知识或者相关性吗';
const translation =
  'Please explain the context of the Necklace Affair and the European Enlightenment.';

describe('ordinary opening subject verification', () => {
  it('keeps the object and category connected even with no model label', () => {
    const request =
      '我很困惑，珊瑚明明看起来像石头，为什么也能算作动物的一种？';
    for (const topic of ['珊瑚', '动物', null]) {
      expect(
        openingMismatch(
          request,
          '判断动物要看它如何获取营养。珊瑚靠什么获取食物？',
          topic,
        ),
      ).toBeUndefined();
      expect(openingMismatch(request, '珊瑚为什么有不同颜色？', topic)).toBe(
        'missing_category',
      );
      expect(openingMismatch(request, '哪些动物会在夜间捕食？', topic)).toBe(
        'missing_object',
      );
      expect(
        openingMismatch(
          request,
          '珊瑚和动物都与海洋有关。潮汐受什么影响？',
          topic,
        ),
      ).toBe('detached_question');
    }
    expect(openingMismatch(request, '珊瑚符合动物的哪些特征？', '石头')).toBe(
      'label_mismatch',
    );
  });

  it('distinguishes an explicit membership request from a general comparison', () => {
    const request = 'Why is a glacier considered part of the water cycle?';
    expect(
      openingMismatch(
        request,
        'How does a glacier store water in the water cycle?',
        'glacier',
      ),
    ).toBeUndefined();
    expect(
      openingMismatch(request, 'How does a glacier carve a valley?', 'glacier'),
    ).toBe('missing_category');
    expect(
      openingMismatch('为什么火山属于地质灾害？', '火山为什么会喷发？', null),
    ).toBe('missing_category');
  });
  it('does not count a coverage disclaimer as a grounded introduction', () => {
    expect(
      openingMismatch(
        '请解释一下日食与月相的关系',
        '本课材料没有涉及日食本身，我们来看看潮汐是怎么产生的？',
        '日食',
      ),
    ).toBe('unsupported_subject');
    expect(
      openingMismatch(
        'Explain the connection between diffraction and interference',
        'The text does not cover diffraction. How do mirrors work?',
        'diffraction',
      ),
    ).toBe('unsupported_subject');
    expect(
      openingMismatch(
        '请解释一下日食与月相的关系',
        '课文没有提到潮汐，但日食发生时月球在哪里？',
        '日食',
      ),
    ).toBeUndefined();
  });
  it('distinguishes the course frame from the requested object without a model label', () => {
    const query = 'Why does a course in physics include diffraction?';
    expect(openingMismatch(query, 'Why study physics?', null)).toBe(
      'subject_mismatch',
    );
    expect(
      openingMismatch(query, 'How does diffraction change the pattern?', null),
    ).toBeUndefined();
  });
  it.each<[string | undefined, string]>([
    ['Diamond Necklace Affair', '1785年，一条钻石项链为何引起公众关注？'],
    ['项链案', 'How did the Diamond Necklace Affair affect the court?'],
    ['1785 年钻石项链事件', '一条项链引发的审判如何影响公众看法？'],
    [undefined, 'Why would the public hear about the necklace trial?'],
  ])('allows a supported alternate rendering of %s', (label, question) => {
    expect(
      openingMismatch(request, question, label, translation),
    ).toBeUndefined();
  });

  it('does not connect two unrelated words in a single request', () => {
    expect(
      openingMismatch(
        'Explain wind energy in the ocean',
        'How deep is the ocean?',
        'wind energy',
      ),
    ).toBe('label_mismatch');
    expect(
      openingMismatch(
        request,
        'European Enlightenment 涉及哪些历史人物？',
        '项链事件',
        'Explain the European Enlightenment course in relation to a necklace.',
      ),
    ).toBe('subject_mismatch');
  });

  it.each<[string | undefined, string]>([
    ['历史', '欧洲历史中，国王为什么在出逃时被扣留？'],
    ['European Enlightenment', 'What led to the European Enlightenment?'],
    ['项链事件', '为什么平民敢拦住出逃的国王？'],
    [undefined, 'What was the background to another court case?'],
  ])('rejects drift independently of the label %s', (label, question) => {
    expect(openingMismatch(request, question, label, translation)).toBe(
      'subject_mismatch',
    );
  });

  it('uses only supplied evidence for an alternative name', () => {
    const message = '能解释一下蒸发与温度的联系吗？';
    const question = '蒸发是如何影响水温的？';
    expect(openingMismatch(message, question, 'vaporisation')).toBe(
      'label_mismatch',
    );
    expect(
      openingMismatch(
        message,
        question,
        'vaporisation',
        'Explain the connection between vaporisation and temperature.',
      ),
    ).toBeUndefined();
    expect(openingMismatch(message, question, '温度')).toBe('label_mismatch');
    expect(openingMismatch(message, question, { name: '蒸发' })).toBe(
      'invalid_label',
    );
  });

  it('accepts a verifiable abbreviation but rejects a different one', () => {
    const message =
      'Explain the relationship between natural language processing and speech.';
    expect(
      openingMismatch(message, 'How does NLP help?', 'NLP'),
    ).toBeUndefined();
    expect(openingMismatch(message, 'How does NTP help?', 'NLP')).toBe(
      'subject_mismatch',
    );
  });

  it('preserves unlabelled implicit openings and requires whole English words', () => {
    expect(
      openingMismatch(
        'What is a state?',
        'Which readings could a thermometer show?',
        null,
      ),
    ).toBeUndefined();
    expect(
      openingMismatch(
        'Explain the relationship between art and politics.',
        'How do heart muscles work?',
        'art',
      ),
    ).toBe('subject_mismatch');
  });
});
