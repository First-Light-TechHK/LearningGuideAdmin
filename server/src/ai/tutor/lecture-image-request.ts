// Only the display command and a known image description may surround the
// identifier. Leave any other text to Lecture, including unfamiliar questions.
const command =
  /^(?:(?:请问|可以|能否|能不能|能|请|帮我|仅|只|用中文|用英文)*(?:展示|显示|看看|给我看|出示|调出|打开)(?:一下|给我)?|(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:just\s+|only\s+)?(?:show(?: me)?|display|view|bring up|pull up)\b|(?:can|could|may) i see\b)/u;
const displaySuffix =
  /(?:(?:, ?| )?(?:不用|无需|不要|不必)(?:解释|讲解|说明)|(?:, ?| )?(?:即可|就好|就行|就可以了|吗|么)|(?:, ?| )(?:please|only|again|without (?:explaining it|explanation)|(?:with )?no explanation))$/u;
const imageNoun =
  /^(?:(?:这张|这幅|课程)?(?:图片|图像|插图|路线图|地图|图表|图|画像|照片|示意图|油画|画作)|(?:course )?(?:image|picture|diagram|exhibit|figure|illustration|chart|graph|portrait|photo|photograph|painting|(?:route )?map))$/u;

function normalize(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[?。.!]+$/u, '')
    .trimEnd();
}

export function isImageDisplayOnly(
  message: string,
  codes: (string | undefined)[],
  descriptions: string[],
): boolean {
  const text = normalize(message);
  const lead = text.match(command);
  if (!lead) return false;
  const target = text
    .slice(lead[0].length)
    .trim()
    .replace(/^(?:only|just) (?:the )?|^the /u, '')
    .replace(displaySuffix, '')
    .trim();
  const labels = new Set(descriptions.filter(Boolean).map(normalize));
  const describesImage = (part: string) => {
    const value = part
      .trim()
      .replace(/^[,·:()[\]【】“”"]|[,·:()[\]【】“”"]$/gu, '')
      .trim();
    if (!value) return true;
    const name = value.replace(/^(?:的\s*|the )/u, '');
    return (
      imageNoun.test(name) ||
      labels.has(value) ||
      (name !== '' && labels.has(name))
    );
  };
  return codes.some((code) => {
    if (typeof code !== 'string') return false;
    const id = normalize(code);
    const start = target.indexOf(id);
    if (!id || start < 0) return false;
    const prefix = target
      .slice(0, start)
      .trimEnd()
      .replace(/(?:编号为?|(?:^| )(?:with )?(?:code|id|number))[: ]?$/u, '');
    return (
      describesImage(prefix) && describesImage(target.slice(start + id.length))
    );
  });
}

// Only split a complete, already resolved display command. Keep the student's
// wording (including further questions) for every substantive requirement.
export function imageKnowledgeRequest(
  message: string,
  codes: (string | undefined)[],
  names: string[],
) {
  const boundary = /[,，。；;]|\.\s+|\band\s+|并且?|再(?=告诉我)/iu.exec(
    message,
  );
  if (!boundary) return;
  const display = message.slice(0, boundary.index);
  if (!isImageDisplayOnly(display, codes, [])) return;
  const part = message
    .slice(boundary.index + boundary[0].length)
    .trim()
    .replace(/^(?:(?:再)?告诉我|tell me\s+)/iu, '')
    .trim();
  if (
    !/[\p{L}]/u.test(part) ||
    /(?:如果|假如|比较|对比|不同|不要|不用|无需|不必|另一|第二张|\b(?:if|unless|without|not|compare|contrast|versus|another|other|instead)\b)/iu.test(
      message,
    ) ||
    /展示|显示|[a-z]+\d+[_-][a-z]+\d+|\b(?:show|display|exhibit\s*\d+)\b/iu.test(
      part,
    ) ||
    codes.some((code) => code && normalize(part).includes(normalize(code)))
  )
    return;
  const subject = names.find((name) => name.trim());
  if (!subject) return;
  const independent =
    !/这|那|它|他|她|其|国王|作者|作家|\b(?:they|them|he|she|it|this|that|their|his|her)\b/iu.test(
      part,
    ) &&
    ((/^[\p{Script=Han}·]{2,12}(?:和|与)[\p{Script=Han}·]{2}/u.test(part) &&
      /多久|多少|何时|为何|为什么|如何|怎么|哪里/u.test(part)) ||
      /\b[A-Z][a-z]+ and [A-Z][a-z]+\b/u.test(part));
  const query =
    independent || normalize(part).includes(normalize(subject))
      ? part
      : subject + ' — ' + part;
  return { query, part, codes };
}

// Coverage can repeat an output instruction as a missing requirement. Only
// discard a standalone format the student actually requested, not its topic
// or a question about an existing caption.
function requestedFormat(part: string, gap: string) {
  const format = normalize(gap).replace(/[‐‑–-]/gu, ' ');
  if (
    !/^(?:(?:a |in )?(?:one (?:line|sentence)(?: caption| summary)?|bullet points?|a table)|(?:用|以)?(?:一行|一句话|表格|要点)(?:图注|概括|总结)?)$/u.test(
      format,
    )
  )
    return false;
  const instruction = normalize(part).replace(/[‐‑–-]/gu, ' ');
  return (
    instruction.includes(format) &&
    /^(?:(?:please )?(?:(?:give|write|provide|create|use)(?: it| me)? (?:a )?(?:one (?:line|sentence)|bullet points?|table)\b|(?:answer|summari[zs]e|describe|explain) in (?:one (?:line|sentence)|bullet points?|a table)\b)|(?:请|再)?(?:写|用|以|给|提供)(?:一行|一句话|表格|要点))/u.test(
      instruction,
    ) &&
    !/(?:\b(?:original|existing|published|quote|author|wrote|says?|reads?)\b|原文|原有|原图注|出处|作者|谁写)/u.test(
      instruction,
    )
  );
}

// A request to write a caption can mix the output form and the topic in a
// single gap. The approved summary can supply a caption theme, never a
// measurement, quotation or a separate factual answer.
function captionTheme(part: string) {
  const text = normalize(part);
  return (
    /^(?:please )?(?:give|write|provide|create)(?: it| me)? (?:a )?(?:one[‐‑– -](?:line|sentence) )?caption (?:about|on) ([\p{L} ]+)$/u.exec(
      text,
    )?.[1] ??
    /^(?:请)?(?:写|提供)一行关于([\p{Script=Han}]+)的图注$/u.exec(text)?.[1]
  );
}

export function imageKnowledgeGaps(
  request: NonNullable<ReturnType<typeof imageKnowledgeRequest>>,
  gaps: string[],
  summaries: string[] = [],
) {
  const repeated = new Set(
    [request.part, request.query, ...request.codes]
      .filter((value): value is string => !!value)
      .map(normalize),
  );
  const theme = captionTheme(request.part);
  const remaining = gaps.filter(
    (gap) =>
      !repeated.has(normalize(gap)) &&
      !requestedFormat(request.part, gap) &&
      !(
        theme &&
        normalize(request.part).includes(normalize(gap)) &&
        (normalize(gap) === theme || /caption|图注/u.test(normalize(gap)))
      ) &&
      !isImageDisplayOnly(gap, request.codes, []),
  );
  if (theme && gaps.length) {
    const documented =
      !/\b(?:exact|when|where|why|how|speed|date|year|quote|and)\b|何时|为什么|速度|日期|原文/u.test(
        theme,
      ) &&
      summaries.some((s) => {
        const summary = normalize(s);
        return (
          !/\b(?:not|no|unknown|uncertain)\b|没有|未提及|不详/u.test(summary) &&
          (/\p{Script=Han}/u.test(theme)
            ? summary.includes(theme)
            : (' ' + summary.replace(/[^\p{L}]+/gu, ' ') + ' ').includes(
                ' ' + theme + ' ',
              ))
        );
      });
    if (!documented) remaining.push(theme);
  }
  return remaining;
}
