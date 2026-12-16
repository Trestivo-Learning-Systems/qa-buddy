import { requireValid } from '../api/http.mjs';

import { validStep, syntax } from './step-syntax.mjs';
export { assertion, validStep, syntax } from './step-syntax.mjs';

export function checkStep(step, app) {
  requireValid(validStep(step, app), 'Unsupported step or unknown template for this target. ' + syntax);
}
