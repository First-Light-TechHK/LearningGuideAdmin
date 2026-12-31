/**
 * Quantities for Tutor disclosure only. Preserve dimensions and equation
 * structure; the point is to recognise an already visible expression, not
 * to evaluate a student's equation or award arithmetic credit.
 */
const digits = '零一二三四五六七八九';
function chinese(s: string) {
  if (/^\d+$/u.test(s)) return Number(s);
  let total = 0;
  let digit = 0;
  for (const letter of s.replace(/两/gu, '二')) {
    const scale =
      letter === '十' ? 10 : letter === '百' ? 100 : letter === '千' ? 1000 : 0;
    if (scale) {
      total += (digit || 1) * scale;
      digit = 0;
    } else digit = digit * 10 + digits.indexOf(letter);
  }
  return total + digit;
}

const latex: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  theta: 'θ',
  lambda: 'λ',
  mu: 'μ',
  pi: 'π',
  rho: 'ρ',
  sigma: 'σ',
  tau: 'τ',
  omega: 'ω',
  sqrt: '√',
  cdot: '*',
  times: '*',
  div: '/',
  left: '',
  right: '',
  leq: '≤',
  geq: '≥',
};
const units: Record<string, string> = {
  千米: 'km',
  公里: 'km',
  米: 'm',
  小时: 'h',
  时: 'h',
  秒: 's',
  克: 'g',
  千克: 'kg',
  分钟: 'min',
  公里每小时: 'km/h',
  千米每小时: 'km/h',
  米每秒: 'm/s',
  hours: 'h',
  gram: 'g',
  grams: 'g',
  kilogram: 'kg',
  kilograms: 'kg',
  milligram: 'mg',
  milligrams: 'mg',
  hour: 'h',
  seconds: 's',
  second: 's',
  metres: 'm',
  meters: 'm',
  kilometres: 'km',
  kilometers: 'km',
  minutes: 'min',
  miles: 'mi',
  升: 'l',
  毫升: 'ml',
  倍: 'times',
  times: 'times',
  litre: 'l',
  litres: 'l',
  millilitre: 'ml',
  millilitres: 'ml',
  milliliter: 'ml',
  milliliters: 'ml',
  liter: 'l',
  liters: 'l',
};

function normalise(s: string) {
  return (
    s
      .replace(/²/gu, '^2')
      .replace(/³/gu, '^3')
      .normalize('NFKC')
      .toLowerCase()
      // Only attach the compact unit to a measured quantity. A standalone
      // unit name is prose and must not manufacture a division expression.
      .replace(/(\d\s*)kilomet(?:re|er)s? per hour\b/gu, '$1km/h')
      .replace(/(\d\s*)met(?:re|er)s? per second\b/gu, '$1m/s')
      // A typographical range is not a subtraction. Its endpoints remain
      // visible to the independent quantity check.
      .replace(/(\d)\s*[–—]\s*(?=\d)/gu, '$1 ')
      .replace(/[−]/gu, '-')
      .replace(/[÷⁄]/gu, '/')
      .replace(/[×·]/gu, '*')
      .replace(
        /\\(?:d?frac|tfrac)\s*\{([^{}]{1,48})\}\s*\{([^{}]{1,48})\}/gu,
        '$1/$2',
      )
      .replace(/\\([a-z]+)/gu, (all: string, op: string) => latex[op] ?? all)
      .replace(/\\(?:,|!|;|:|\s|%)/gu, (v) => (v === '\\%' ? '%' : ''))
      .replace(/[{}$]/gu, '')
      .replace(
        /\b(?:q(?:uestion)?|exercise|figure|table|chapter|item|step)\s*#?\d+\b|第\s*[一二三四五六七八九十\d]+\s*[题章节图表步]/gu,
        ' ',
      )
      .replace(/\b(?:one|a)[ -]half\b|一半/gu, '1/2')
      .replace(
        /([零一二三四五六七八九十百千两\d]{1,8})分之([零一二三四五六七八九十百千两\d]{1,8})/gu,
        (_, d: string, n: string) => chinese(n) + '/' + chinese(d),
      )
      .replace(
        /[零一二三四五六七八九十百千两]{2,8}|[零一二三四五六七八九十两](?=倍|米|秒|克|升|小时)|(?<=得出|得到|等于|结果为|为|是)[零一二三四五六七八九十]/gu,
        (v) => String(chinese(v)),
      )
  );
}

function quantity(raw: string) {
  const [num, den] = raw.replace(/\s+/gu, '').split('/');
  const value = Number(num) / (den === undefined ? 1 : Number(den));
  return Number.isFinite(value) ? String(value) : raw;
}

export function mathFacts(input: string) {
  const text = normalise(input);
  const values = new Set<string>();
  const formulae = new Set<string>();
  // Labels and the components of a formula are not evidence of its result.
  const withoutUnits = text.replace(
    /([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:\s*\/\s*\d+)?)[ \t]*(%|倍|千米每小时|公里每小时|米每秒|千米|公里|小时|分钟|千克|米|秒|克|毫升|升|(?:km\/h|m\/s(?:\^2)?|mph|kg|mg|g|km|cm|mm|m|h|min|s|ml|l|kpa|pa|k|°c|mi|(?:kilo|milli)?grams?|kilometres|kilometers|metres|meters|miles|hours?|seconds?|minutes|(?:milli)?lit(?:re|er)s?|times)\b)?/gu,
    (all: string, raw: string, unit: string | undefined) => {
      const value = quantity(raw);
      values.add(
        unit === '%'
          ? String(Number(value) / 100)
          : value + (unit ? (units[unit] ?? unit) : ''),
      );
      return unit ? ' ' : all;
    },
  );
  // A product, ratio or equality is itself information even when both
  // operands were given. Unit slashes were consumed in the previous pass.
  for (const m of withoutUnits.matchAll(
    /(?<![a-zα-ω])(?:√\s*)?(?:[a-zα-ω]{1,3}(?:_[a-z0-9]+)?|\d+(?:\.\d+)?)(?:\s*[+*/=<>≤≥^-]\s*(?:√\s*)?(?:[a-zα-ω]{1,3}(?:_[a-z0-9]+)?|\d+(?:\.\d+)?)){1,12}(?![a-zα-ω])|√\s*[a-zα-ω0-9]+/gu,
  )) {
    // Short hyphenated words and prose ranges are not subtractions.
    if (/^[a-z]+(?:-[a-z]+)+$/u.test(m[0]) && /[a-z]{2}/u.test(m[0])) continue;
    const formula = m[0].replace(/\s+/gu, '');
    if (!/^\d+\/\d+$/u.test(formula)) formulae.add(formula);
  }
  return { values, formulae };
}

export function revealsMath(
  text: string,
  known: string,
  target: string,
  mode: 'question' | 'explanation' | 'translation',
) {
  const shown = mathFacts(text);
  if (!shown.values.size && !shown.formulae.size) return false;
  const supplied = mathFacts(known);
  const hidden = mathFacts(target);
  for (const expression of shown.formulae) {
    if (
      !supplied.formulae.has(expression) &&
      (mode !== 'explanation' || hidden.formulae.has(expression))
    )
      return true;
  }
  // Numeric premises in hypothetical examples need not be a solution.
  // Exact private results and derived expressions are always checked above
  // or below, regardless of the framing.
  const hypothetical =
    /(?:如果|假设|假如|设想|\b(?:if|suppose|imagine)\b)[^。?!？,，]{0,65}\d/iu.test(
      text,
    );
  const assertsValue =
    /(?:得到|得出|计算出|算出|结果|答案|比例为|解为|等于|\b(?:get|got|obtain|calculate|derive|answer|result|solution|equals?)\b)/iu.test(
      text,
    );
  for (const n of shown.values) {
    if (
      !supplied.values.has(n) &&
      (mode === 'translation' ||
        hidden.values.has(n) ||
        (mode === 'question' &&
          (assertsValue ||
            (!hypothetical &&
              /(?:你的|你算的|你写的|核对|核实|复核|检验|验证|\b(?:your|verify|check|confirm|validate|explain)\b).{0,48}\d/iu.test(
                text,
              )))))
    )
      return true;
  }
  return false;
}
