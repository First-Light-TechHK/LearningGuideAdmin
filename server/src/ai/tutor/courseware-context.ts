// Portal resolves entitlement, ownership and published references. Here the
// snapshot is optional learner input, never a course source or instruction.
type Row = Record<string, unknown>;

function row(v: unknown): v is Row {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function only(v: Row, keys: string[]) {
  return Object.keys(v).every((k) => keys.includes(k));
}

function named(v: unknown) {
  return typeof v === 'string' && v.trim().length > 0;
}

function validValue(field: unknown, v: unknown) {
  if (!row(field)) return false;
  switch (field.type) {
    case 'number':
      return (
        typeof v === 'number' &&
        Number.isFinite(v) &&
        (!field.integer || Number.isInteger(v)) &&
        (typeof field.min !== 'number' || v >= field.min) &&
        (typeof field.max !== 'number' || v <= field.max)
      );
    case 'boolean':
      return typeof v === 'boolean';
    case 'string':
      return typeof v === 'string' && v.length <= 240;
    default:
      return false;
  }
}

function fields(v: unknown): v is Row {
  return (
    row(v) &&
    Object.values(v).every(
      (f) =>
        row(f) &&
        only(f, [
          'label',
          'meaning',
          'type',
          'unit',
          'min',
          'max',
          'integer',
          'default',
        ]) &&
        typeof f.label === 'string' &&
        typeof f.meaning === 'string' &&
        (f.type === 'number' || f.type === 'boolean' || f.type === 'string') &&
        (f.unit === undefined || typeof f.unit === 'string') &&
        (f.integer === undefined || typeof f.integer === 'boolean') &&
        (f.min === undefined || Number.isFinite(f.min)) &&
        (f.max === undefined || Number.isFinite(f.max)) &&
        (f.default === undefined || validValue(f, f.default)),
    )
  );
}

function values(v: unknown, fields: Row) {
  return (
    row(v) &&
    Object.entries(v).every(
      ([k, x]) => Object.hasOwn(fields, k) && validValue(fields[k], x),
    )
  );
}

function description(v: unknown): v is Row {
  return (
    row(v) &&
    named(v.title) &&
    typeof v.teachingNotes === 'string' &&
    typeof v.guide === 'string'
  );
}

function experiment(v: unknown) {
  if (
    !description(v) ||
    !only(v, [
      'instanceId',
      'title',
      'version',
      'teachingNotes',
      'guide',
      'inputFields',
      'outputFields',
      'actionDefinitions',
      'observed',
    ])
  )
    return false;
  const {
    instanceId,
    version,
    inputFields,
    outputFields,
    actionDefinitions,
    observed,
  } = v;
  if (
    (instanceId !== undefined && !named(instanceId)) ||
    typeof version !== 'string' ||
    !fields(inputFields) ||
    !fields(outputFields) ||
    !row(actionDefinitions) ||
    !Object.values(actionDefinitions).every((d) => typeof d === 'string') ||
    !row(observed) ||
    !only(observed, ['inputs', 'outputs', 'actions']) ||
    !values(observed.inputs, inputFields) ||
    !values(observed.outputs, outputFields)
  )
    return false;
  return (
    Array.isArray(observed.actions) &&
    observed.actions.length <= 5 &&
    observed.actions.every((a: unknown) => {
      if (
        !row(a) ||
        typeof a.type !== 'string' ||
        !Object.hasOwn(actionDefinitions, a.type) ||
        (a.source !== 'student' && a.source !== 'courseware')
      )
        return false;
      if (a.field === undefined) return only(a, ['type', 'source']);
      if (
        !only(a, ['type', 'field', 'source', 'before', 'after']) ||
        typeof a.field !== 'string'
      )
        return false;
      const def = Object.hasOwn(inputFields, a.field)
        ? inputFields[a.field]
        : Object.hasOwn(outputFields, a.field)
          ? outputFields[a.field]
          : undefined;
      return validValue(def, a.before) && validValue(def, a.after);
    })
  );
}

export function coursewareForTurn(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 24000) return;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return;
  }
  if (!row(data) || !only(data, ['candidates', 'experiment'])) return;
  const { candidates, experiment: active } = data;
  if (
    !Array.isArray(candidates) ||
    candidates.length > 8 ||
    !candidates.every(
      (c: unknown) =>
        description(c) &&
        only(c, ['referenceId', 'title', 'guide', 'teachingNotes', 'inputs']) &&
        named(c.referenceId) &&
        fields(c.inputs),
    ) ||
    (active == null ? !candidates.length : !experiment(active))
  )
    return;
  return JSON.stringify(data);
}
