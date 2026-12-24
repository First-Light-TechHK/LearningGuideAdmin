import { teachingReferenceCatalogue } from '../../ks/contract/teaching-references';
import { readTable, cellText } from '../../ks/contract/reference-table';
import {
  lectureReferenceMarkdown,
  literalMarkdown,
} from './lecture-references';

const normal = (s: string) => s.normalize('NFKC').trim().toLowerCase();
function mentioned(query: string, label: string) {
  const key = normal(label);
  if (!key) return false;
  const parts = query.split(key);
  if (parts.length === 1) return false;
  return parts
    .slice(1)
    .some(
      (part, i) =>
        !(/[a-z0-9]$/.test(parts[i]) && /^[a-z0-9]/.test(key)) &&
        !(/^[a-z0-9]/.test(part) && /[a-z0-9]$/.test(key)),
    );
}

// Exact lookups only. The package comes from the session's bound release.
export function tableAnswer(
  authored: unknown,
  question: string,
  locale: string,
) {
  if (
    !authored ||
    typeof authored !== 'object' ||
    !/[?？]|多少|几只|查表|第.{1,12}[期行列]|显示|列出|查看|\b(?:show|what|how many|look up|display|which)\b/i.test(
      question,
    )
  )
    return;
  const query = normal(question);
  const refs = [
    ...teachingReferenceCatalogue(authored as Record<string, unknown>).values(),
  ].filter((ref) => ref.kind === 'table');
  const named = refs.filter((ref) =>
    [
      ref.code ?? '',
      ref.label,
      ref.label.split(' · ').slice(1).join(' · '),
    ].some((label) => mentioned(query, label)),
  );
  if (!refs.length) return;
  const zh = locale.startsWith('zh');
  const clarify = zh
    ? '请核对表格编号、行名和列名。当前版本没有唯一匹配的数据。'
    : 'Please check the table, row and column. This version has no unique matching value.';
  const codes = query.match(/\b(?:[a-z]+\d*-)?t-?\d+\b/g) ?? [];
  if (
    codes.some((code) => !named.some((ref) => normal(ref.code ?? '') === code))
  )
    return clarify;
  const matches = (named.length ? named : refs).flatMap((ref) => {
    const lookup = [
      ref.code,
      ref.label.split(' · ').slice(1).join(' · '),
    ].reduce<string>(
      (q, s) => (s && mentioned(q, s) ? q.replaceAll(normal(s), ' ') : q),
      query,
    );
    const { headers, rows } = readTable(ref.value);
    const columns = headers.flatMap((h, i) =>
      i &&
      (mentioned(lookup, h) ||
        (/^[a-z]{3,}s$/i.test(h) && mentioned(lookup, h.slice(0, -1))))
        ? [i]
        : [],
    );
    const entries = rows.filter((row) => mentioned(lookup, cellText(row[0])));
    if (
      !named.length &&
      (!columns.length ||
        (!entries.length && !/第.{1,12}[期行]|period|row|表/.test(query)))
    )
      return [];
    return [{ ref, headers, columns, entries }];
  });
  if (!matches.length) return;
  if (matches.length !== 1) return clarify;
  const { ref, headers, columns, entries } = matches[0];
  if (
    !columns.length &&
    !entries.length &&
    named.length &&
    !/第.{1,12}[期行列]|period\s+\d|row\s+\S|column\s+\S/.test(query)
  )
    return lectureReferenceMarkdown(ref, '');
  if (columns.length !== 1 || entries.length !== 1) return clarify;
  const row = entries[0],
    col = columns[0];
  if (row[col] === null) return clarify;
  return [
    ref.label,
    headers[0] + ' ' + cellText(row[0]),
    headers[col] + ' = ' + cellText(row[col]),
  ]
    .map(literalMarkdown)
    .join(' · ');
}
