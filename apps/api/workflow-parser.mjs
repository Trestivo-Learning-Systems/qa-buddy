import { requireValid } from './http.mjs';
import { exitBatchIssue, exitIssue, assertion, splitScenario, syntax, tabPlanIssue, validStep } from '../runner/step-syntax.mjs';

export function executableSteps(scenarios, mode) {
  return scenarios.flatMap(({ edge, steps }) => mode === 'standard' && edge ? [] : steps);
}

export function parse(script, app, mode) {
  const scenarios = parseWorkflow(script, app);
  const issue = exitBatchIssue(scenarios, mode) || tabPlanIssue(executableSteps(scenarios, mode), app);
  requireValid(!issue, issue);
  return scenarios;
}

// Saved workflows and past runs remain reportable when runner readiness changes.
export function parseWorkflow(script, app) {
  requireValid(typeof script === 'string' && script.length <= 12000, 'Plan must be under 12,000 characters.');
  const lines = script
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  requireValid(lines.length && lines.length <= 16, 'Include 1–16 scenarios.');
  return lines.map((line, index) => {
    const { steps, edge, profile } = splitScenario(line);
    requireValid(
      steps.length <= 24 && steps.every((step) => validStep(step, app)) && assertion.test(steps.at(-1)),
      `Line ${index + 1}: ${syntax} Up to 24 steps of 250 characters.`,
    );
    const issue = exitIssue({ steps, edge, profile }, app);
    requireValid(!issue, issue);
    const firstResponseCheck = steps.findIndex(step => /^(json|status) /.test(step));
    if (firstResponseCheck >= 0)
      requireValid(steps.slice(0, firstResponseCheck).some(step => step.startsWith('api GET ')),
        `Line ${index + 1}: Run api GET before checking the response.`);
    return { steps, edge, profile };
  });
}
