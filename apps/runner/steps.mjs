import { requireValid } from '../api/http.mjs';

export const assertion = /^(available|see|absent|ocr|image) /;
export const syntax =
  'One scenario per line. Prefix adversarial-only scenarios with edge:. Separate steps with |. Use available Button name, click Button name, fill Label = value, reload, see Visible text, absent Text, ocr Text, image Template or click-image Template. End with available, see, absent, ocr or image.';
export function validStep(step, app) {
  if (
    typeof step !== 'string' ||
    step.length > 250 ||
    /^fill [^=]*(?:password|passcode|passphrase|secret|api[ _-]?key|access token|one.time code|(?:verification|authenticator|recovery|security|2fa|mfa) code|\botp\b)[^=]* = /i.test(
      step,
    ) ||
    /[|\r\n\0]/.test(step) ||
    !/^(reload|(?:available|click|see|absent|ocr) \S.*|fill .+ = .+|(?:click-image|image) [A-Za-z0-9_.-]+)$/.test(
      step,
    )
  )
    return false;
  if (app && step === 'reload' && !['web', 'electron'].includes(app.kind)) return false;
  if (app && /^(click-image|image) /.test(step)) return app.templates.includes(step.split(' ')[1]);
  return true;
}
export function checkStep(step, app) {
  requireValid(validStep(step, app), 'Unsupported step or unknown template for this target. ' + syntax);
}
