import type { ResponseAnalysis } from './student-response-analysis';

// The abbreviated turn is only for an entire request with no subject work.
// Never strip an embedded claim, number, quotation or change of task.
const helpClauses = [
  /^(?:(?:i(?: am|['’]m)|we(?: are|['’]re)) )?(?:(?:still|completely|really|a bit|totally) ){0,2}(?:stuck|lost|confused|unsure|having trouble)(?: (?:here|(?:on|with) (?:this|that)(?: step| part)?))?$/u,
  /^(?:i |we )?(?:still )?(?:do not|don['’]t|can['’]t|cannot) (?:know|understand|get it|follow|figure it out|work it out|see how to (?:begin|start|continue))(?: (?:this|that|it|this step|how to (?:start|begin|proceed)|where to (?:begin|start)))?$/u,
  /^(?:please )?(?:(?:can|could|would) you (?:please )?)?(?:help(?: me| us)?|(?:give|offer|show) (?:me |us )?(?:a |another )?(?:clue|hint|nudge)|(?:a )?(?:hint|clue))(?: please)?$/u,
  /^(?:(?:i|we) (?:really )?need (?:some help|help|a (?:clue|hint))|(?:(?:i|we) have )?no idea)$/u,
  /^(?:这里|这一步)?(?:我|我们)?(?:这一步|这里|这部分|这题)?(?:还是|还|仍然|有点|完全|真的|依然){0,2}(?:卡住|卡在这一步|不懂|没懂|没听懂|没看懂|没明白|不明白|不理解|没理解|不知道|不会(?:做|算)?|困惑|没思路|搞不懂|想不出来|明白不了|(?:不太|没太)(?:明白|理解|懂))(?:了|啊|呀|怎么办|怎么做|怎么算|怎么开始|从哪儿开始|如何下手|怎么继续|这一步|这里)?$/u,
  /^(?:(?:请|能不能|能否|能|可以|可不可以)?再?(?:给|给我|给我们|提供|来)?(?:一?点|一?个|一些)?(?:提示|帮助|线索|思路)(?:吗|吧|呢)?|请?帮帮我)$/u,
];
export function pureHelp(message: string): boolean {
  if (!message || message.length > 160) return false;
  const text = message
    .normalize('NFKC')
    .toLowerCase()
    .trim()
    .replace(/[.!?。\s]+$/u, '')
    .replace(/\s+/gu, ' ');
  const parts = text
    .split(/[,;。!?]/u)
    .map((s) => s.trim())
    .filter((s) => !['please', '谢谢', 'thanks'].includes(s));
  return (
    parts.length > 0 &&
    parts.length <= 3 &&
    parts.every((part) => helpClauses.some((pattern) => pattern.test(part)))
  );
}

export function helpKind(
  message: string,
  analysis?: ResponseAnalysis,
): 'pure' | 'mixed' | 'unresolved' {
  if (pureHelp(message)) return 'pure';
  return analysis &&
    (analysis.claim ||
      analysis.reasoning ||
      analysis.correctPart ||
      analysis.incorrectPart)
    ? 'mixed'
    : 'unresolved';
}
