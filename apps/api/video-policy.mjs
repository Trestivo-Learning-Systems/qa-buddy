import { requireValid as check } from './http.mjs';
export function videoPolicy(value, profiles = []) {
  if (value == null || value.mode === 'off') return;
  check(!profiles.length, 'Session videos require a guest session. Turn video off for signed-in runs.');
  check(['all', 'failures', 'matching'].includes(value.mode), 'Choose a recording policy.');
  const match = value.mode === 'matching' && typeof value.match === 'string' ? value.match.trim() : '';
  check(
    value.mode !== 'matching' || (match.length >= 1 && match.length <= 150),
    'Enter an error message or code of up to 150 characters.',
  );
  return { mode: value.mode, match };
}
export function keepVideo(policy, status, details = '') {
  if (!policy) return false;
  if (policy.mode === 'all') return true;
  if (status === 'passed') return false;
  if (policy.mode === 'failures') return true;
  return details.toLowerCase().includes(policy.match.toLowerCase());
}
