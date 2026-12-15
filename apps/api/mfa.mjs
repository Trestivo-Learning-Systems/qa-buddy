// Only these safe prompt categories cross the runner boundary. Never retain challenge text.
const instructions = {
  code: 'Enter the one-time code on the website in the runner browser.',
  push: 'Approve the sign-in request on your trusted device.',
  key: 'Use your security key or passkey in the runner browser.',
  unknown: 'Complete the second factor in the runner browser.',
};
export const promptKind = (value) =>
  typeof value === 'string' && Object.hasOwn(instructions, value) ? value : 'unknown';
export const promptText = (kind) => instructions[promptKind(kind)];
let current = null;
export const authChallenge = () => current;
export function showChallenge(target, profile, challenge) {
  current = { target, profile, challenge: promptKind(challenge) };
}
export function clearChallenge() {
  current = null;
}

let persist = async () => {};
export function setPersistence(handler) {
  persist = handler;
}
export function updateProfile(app, id, mfa, challenge) {
  for (const profiles of [app.profiles, app.public.profiles]) {
    const info = profiles?.find((p) => p.id === id);
    if (!info) continue;
    info.mfa = mfa;
    if (mfa) info.challenge = promptKind(challenge);
    else delete info.challenge;
  }
}
export async function rememberChallenge(app, id, kind) {
  const info = app.public.profiles?.find((p) => p.id === id);
  if (!info || !['interactive', 'password'].includes(info.method)) return;
  const challenge = promptKind(kind) === 'unknown' && info.challenge ? info.challenge : promptKind(kind);
  updateProfile(app, id, true, challenge);
  await persist(app, id, challenge);
}
