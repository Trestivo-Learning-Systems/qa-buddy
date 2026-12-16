import { requireValid } from '../api/http.mjs';

export const assertion = /^(available|see|absent|ocr|image|status) /;
export const syntax =
  'One scenario per line. Prefix adversarial-only scenarios with edge:. Separate steps with |. Use available Button name, click Button name, fill Label = value, upload Label = fixture.txt, reload, see Visible text, absent Text, ocr Text, image Template, click-image Template, api GET /path or status 200. End with available, see, absent, ocr, image or status.';
export function validStep(step, app) {
  if (typeof step === 'string' && step.startsWith('choose ')) {
    const choices = step.slice(7).split(' / ');
    return (
      (!app || (['web', 'electron'].includes(app.kind) && !app.remote)) &&
      step.length <= 250 &&
      choices.length >= 2 &&
      choices.length <= 6 &&
      new Set(choices).size === choices.length &&
      choices.every(
        (label) => !label.includes('{{') && label && label === label.trim() && !/[|\r\n\0]/.test(label),
      )
    );
  }
  if (
    typeof step !== 'string' ||
    step.length > 250 ||
    /^fill [^=]*(?:password|passcode|passphrase|secret|api[ _-]?key|access token|one.time code|(?:verification|authenticator|recovery|security|2fa|mfa) code|\botp\b)[^=]* = /i.test(
      step,
    ) ||
    /[|\r\n\0]/.test(step) ||
    !/^(reload|status [1-5][0-9]{2}|api GET \/[A-Za-z0-9._~!$&'()*+,;=:@/%?-]*|(?:available|click|see|absent|ocr) \S.*|(?:fill|upload) .+ = .+|(?:click-image|image) [A-Za-z0-9_.-]+)$/.test(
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
