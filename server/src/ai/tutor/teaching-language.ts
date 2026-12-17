import type { ApprovedLocale } from '../../common/approved-translation';

export interface TeachingLanguage {
  locale: ApprovedLocale;
  locked?: boolean;
}

export function languageRequest(message: string) {
  const text = message.trim().replace(/[.。!！?？]+$/u, '');
  if (
    /^(?:请)?(?:查看|显示|给我|看看)(?:一下)?(?:刚才|上一条)?(?:教授|老师)?的?(?:英文|中文|英语)?(?:原文|原话|原始问题|问题原文|答案原文|英文版本)$|^刚才教授的原话是什么$|^(?:please )?(?:show(?: me)? (?:the )?original(?: question| answer| text)?|what did the professor write)$/iu.test(
      text,
    )
  )
    return 'original';
  if (
    /^(?:请)?(?:重新翻译(?:一下)?|翻译一下|翻译成(?:中文|英文)|用(?:中文|英文)再说一遍)$|^(?:please )?(?:translate (?:that|it)(?: into (?:chinese|english))?|retranslate)$/iu.test(
      text,
    )
  )
    return 'translate';
  if (
    /^(?:请)?(?:继续|以后|接下来)?(?:用|使用|切换到|换成)(?:中文|英文|英语|汉语)(?:讲解|回复|回答|交流)?$|^(?:please )?(?:(?:reply|respond|explain|answer|continue) in |switch to )(?:english|chinese)$/iu.test(
      text,
    )
  )
    return 'switch';
}

export function teachingLanguage(
  message: string,
  previous: TeachingLanguage | undefined,
  fallback: string | null | undefined,
  question = '',
): TeachingLanguage {
  const current = previous ?? {
    locale: fallback === 'zh-CN' ? 'zh-CN' : 'en-GB',
  };
  const request = languageRequest(message);
  if (request === 'original') return current;
  const text = message
    .replace(/^\s*>.*$/gmu, '')
    .replace(
      /(?:https?:\/\/\S+|[“「"]([^”」"]+)[”」"]|\$\$?[^$]+\$\$?|\x60[^\x60]+\x60|\\\([\s\S]*?\\\))/gu,
      ' ',
    )
    .replace(/[\p{Script=Latin}][^㐀-鿿\n]{8,}/gu, (s) =>
      question.includes(s.trim()) ? ' ' : s,
    );
  if (
    /(?:用|切换到|换成|翻译成)(?:中文|汉语)|\b(?:in|into|to) Chinese\b/iu.test(
      text,
    )
  )
    return { locale: 'zh-CN', locked: true };
  if (
    /(?:用|切换到|换成|翻译成)(?:英文|英语)|\b(?:in|into|to) English\b/iu.test(
      text,
    )
  )
    return { locale: 'en-GB', locked: true };
  if (current.locked || request) return current;
  if (/\p{Script=Han}/u.test(text)) return { locale: 'zh-CN' };
  if (
    /\b(?:i|we|why|how|what|where|when|which|the|is|are|can|please|because|yes|no|help|hint|explain)\b/iu.test(
      text,
    ) ||
    (text.match(/[a-z]{2,}/giu)?.length ?? 0) >= 3
  )
    return { locale: 'en-GB' };
  return current;
}
