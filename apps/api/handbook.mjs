const last = (w) => w.observations.at(-1);
const rate = (name, n, d, basis) => ({
  name,
  n,
  d,
  value: d ? Math.round((1000 * n) / d) / 10 : null,
  basis,
});
const key = (e) => e.campaign + ':' + e.round;
export function measures({ workflows, scan, defects, rules }, events) {
  const starts = new Set(),
    assisted = new Set(),
    done = new Set(),
    requests = new Set();
  let prompts = 0,
    repeated = 0;
  for (const e of events) {
    if (e.kind === 'start') {
      starts.add(key(e));
      if (e.auth) assisted.add(key(e));
    }
    if (e.kind === 'auth') assisted.add(key(e));
    if (e.kind === 'request') {
      assisted.add(key(e));
      prompts++;
      if (requests.has(e.scope)) repeated++;
      requests.add(e.scope);
    }
    if (e.kind === 'completed' && e.passed > 0 && !e.failed) done.add(key(e));
  }
  const rounds = [...starts];
  const observed = workflows.filter(last);
  const corroborated = observed.filter((w) => {
    const recent = w.observations.slice(-2);
    return (
      recent.length === 2 &&
      key(recent[0]) !== key(recent[1]) &&
      recent.every((o) => o.passed) &&
      JSON.stringify(recent[0].steps.map((s) => s.decision?.choice)) ===
        JSON.stringify(recent[1].steps.map((s) => s.decision?.choice))
    );
  });
  return [
    rate(
      'Application discovery coverage',
      scan?.native ? scan.reached : (scan?.webCount ?? scan?.screens.length ?? 0),
      scan?.known.length || 0,
      scan?.native
        ? 'Actions recorded / unique enabled actions discovered'
        : 'Screens reached / eligible routes found in latest scan',
    ),
    rate(
      'Workflow knowledge coverage',
      observed.length,
      workflows.length,
      'Observed scenario and role lanes / known lanes',
    ),
    rate(
      'Autonomous completion rate',
      rounds.filter((k) => done.has(k) && !assisted.has(k)).length,
      rounds.length,
      'Passing rounds without prompts or sign-in help / started rounds',
    ),
    rate(
      'Human intervention rate',
      rounds.filter((k) => assisted.has(k)).length,
      rounds.length,
      'Rounds requiring human input / started rounds',
    ),
    rate(
      'Repeated intervention rate',
      repeated,
      prompts,
      'Repeat step requests for the same decision / all step requests',
    ),
    rate(
      'Knowledge confidence',
      corroborated.length,
      observed.length,
      'Observed lanes with two consecutive passes in distinct rounds and matching choices / observed lanes',
    ),
    rate(
      'Documentation coverage',
      observed.filter((w) => rules.some((r) => r.flow === w.flow)).length,
      workflows.length,
      'Known lanes with observed evidence and an approved rule / known lanes',
    ),
    rate(
      'Defect detection effectiveness',
      defects.filter((d) => d.outcome === 'caught').length,
      defects.length,
      'Confirmed detections / confirmed detections plus escaped defects',
    ),
  ];
}

export function buildHandbook(data) {
  const { scan, workflows: flows, rules, events, profiles } = data;
  const sections = [];
  function section(title, columns, rows) {
    sections.push({ title, columns, rows });
  }
  const ref = (w) => 'W' + w.flow.slice(0, 8);
  const flowName = (id) => {
    const w = flows.find((w) => w.flow === id);
    return w ? ref(w) : id.slice(0, 8);
  };
  section(
    'Team notes · unverified',
    ['When', 'Contributor', 'Scope', 'Note'],
    (data.contributions || []).map((n) => [
      new Date(n.at).toISOString(),
      n.author,
      n.flow ? flowName(n.flow) : 'Application',
      n.note,
    ]),
  );
  section(
    'Approved outcome adapters',
    ['Check', 'Source'],
    (data.outcomes || []).map((o) => [o.name, o.type]),
  );
  section(
    'Regression traceability',
    ['Source', 'Reference', 'Feature', 'Evidence', 'Candidate workflows'],
    (data.signals || []).map((s) => [
      s.source,
      s.reference,
      s.note,
      s.evidence,
      s.candidates.map((c) => flowName(c.id)).join(', '),
    ]),
  );
  const screens = scan?.screens || [];
  section(
    'Screen inventory',
    ['Screen', 'Heading', 'Visible controls', 'Screen fingerprint'],
    screens.map((s) => [
      s.path,
      s.heading,
      s.controls
        .map((c) =>
          s.provider
            ? [c.controlType, c.name, c.automationId && '@id:' + c.automationId, !c.enabled && 'disabled']
                .filter(Boolean)
                .join(' · ')
            : c.role + ' · ' + (c.name || 'unlabelled'),
        )
        .join('\n'),
      s.digest.slice(0, 16),
    ]),
  );
  section(
    'Navigation map',
    ['From', 'Via', 'To', 'Evidence'],
    (scan?.edges || []).map((e) => [
      e.from,
      e.label,
      e.to,
      e.from.startsWith('Window ') ? 'Recorded action' : e.unverified ? 'Link only' : 'Visual traversal',
    ]),
  );
  section(
    'Discovery boundaries',
    ['Screen', 'Item', 'Review needed'],
    (scan?.boundaries || []).map((b) => [b.from, b.label || '—', b.reason]),
  );
  section(
    'Functional documentation',
    ['Workflow', 'Function', 'Role and lane', 'Actions', 'Last evidence'],
    flows.map((w) => [
      ref(w),
      w.name,
      w.project,
      w.steps.filter((s) => !w.expected.includes(s)).join(' → ') || 'Inspect initial state',
      !last(w) ? 'Unobserved' : last(w).passed ? 'Checks passed' : 'Check failed',
    ]),
  );
  section(
    'Observed behavior',
    ['Workflow', 'Campaign / round', 'Observed steps', 'Recorded'],
    flows.flatMap((w) =>
      w.observations.map((o) => [
        ref(w),
        o.campaign + ' / ' + o.round,
        o.steps
          .map(
            (s) =>
              s.step +
              ' · ' +
              s.status +
              (s.decision ? ' · ' + s.decision.choice : '') +
              (s.healed ? ' · healed' : ''),
          )
          .join('\n'),
        new Date(o.at).toISOString(),
      ]),
    ),
  );
  section(
    'Approved business rules',
    ['Rule', 'Workflow', 'Explicitly approved intent', 'Approval date'],
    rules.map((r) => [r.id, flowName(r.flow), r.note, new Date(r.at).toISOString()]),
  );
  section(
    'Expected test outcomes',
    ['Workflow', 'Lane', 'Script assertions'],
    flows.map((w) => [ref(w), w.project, w.expected.join('\n')]),
  );
  const roles = [...new Set(['Guest', ...profiles, ...flows.map((w) => w.role)])];
  const matrix = new Map();
  for (const w of flows)
    for (const s of last(w)?.steps || []) {
      if (!/^(available|absent|click) /.test(s.step) || s.status !== 'passed') continue;
      const [action, ...words] = s.step.split(' '),
        control = words.join(' ');
      if (!matrix.has(control)) matrix.set(control, new Map());
      const row = matrix.get(control);
      row.set(
        w.role,
        [row.get(w.role), { click: 'Activated', available: 'Enabled', absent: 'Text absent' }[action]]
          .filter(Boolean)
          .join(', '),
      );
    }
  section(
    'Role and permission matrix',
    ['Observed UI evidence only', ...roles],
    [...matrix].map(([control, role]) => [control, ...roles.map((r) => role.get(r) || 'Unknown')]),
  );
  section(
    'Workflow diagrams',
    ['Workflow', 'Planned sequence'],
    flows.map((w) => [
      ref(w),
      ['Start', ...w.steps.map((s) => (s.startsWith('choose ') ? '◇ ' + s.slice(7) : s)), 'End'].join(' → '),
    ]),
  );
  section(
    'Exception handling procedures',
    ['Trigger', 'Response', 'Resume condition'],
    [
      [
        'Unrecognized choice or duplicate control',
        'Check the current screen and item. Choose once or abort.',
        'Proceed only with an unambiguous option.',
      ],
      [
        'Authentication required',
        'Verify the selected identity in the runner. Never store credentials in notes.',
        'Resume the same round from its first step.',
      ],
      [
        'Failed expectation',
        'Review the observed steps against approved rules. Log a confirmed defect or correct the test in a new revision.',
        'Run the reviewed scenario again.',
      ],
      ...events
        .filter((e) => e.kind === 'decision')
        .map((e) => [
          e.project + ' · ' + e.step,
          e.policy + ' · ' + (e.selected || 'No selection'),
          e.note || 'Review before repeating.',
        ]),
    ],
  );
  section(
    'Decision defaults',
    ['Workflow', 'Lane', 'Step', 'Selection', 'Reason'],
    data.defaults.map((d) => [d.workflow, d.project, d.step, d.selected, d.note]),
  );
  section(
    'Training materials',
    ['Lesson', 'Practice in a disposable sandbox', 'Check your work'],
    flows.map((w) => [
      ref(w) + ' · ' + w.name,
      'Use ' +
        w.project +
        '.\n' +
        w.steps
          .map((s, i) => {
            const instruction = s
              .replace(/^click /, 'Select ')
              .replace(/^fill /, 'Enter the test value for ')
              .replace(/^choose /, 'Ask which option applies: ')
              .replace(/^see /, 'Confirm the page displays ')
              .replace(/^absent /, 'Confirm the page does not display ')
              .replace(/^available /, 'Confirm the control is enabled: ');
            return i + 1 + '. ' + instruction;
          })
          .join('\n'),
      'Expected: ' + w.expected.join(' · ') + '. Record deviations separately.',
    ]),
  );
  section(
    'Regression test specifications',
    ['ID', 'Role and lane', 'Steps (inputs masked)', 'Expected', 'Observations'],
    flows.map((w) => [
      ref(w),
      w.project,
      w.steps.join(' | '),
      w.expected.join(' · '),
      String(w.observations.length),
    ]),
  );
  section(
    'Configuration dependencies',
    ['Workflow', 'Target type', 'Identity', 'Runner and conditions'],
    flows.map((w) => [
      ref(w),
      data.kind + (data.remote ? ' · remote' : ' · local'),
      w.role,
      w.configurations.join('\n'),
    ]),
  );
  return sections;
}
