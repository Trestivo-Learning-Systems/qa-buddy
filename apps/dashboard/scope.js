// Every tab keeps its own explicit project. Never retarget a pending request via a shared cookie.
export let apiBase = '/api';
export function selectProject(id) {
  apiBase = '/api/p/' + encodeURIComponent(id);
}
// Keep central drafts and filters in this tab's memory, out of the next user's browser storage.
const memory = new Map();
export const preferences = {
  getItem(key) {
    return apiBase === '/api' ? localStorage.getItem(key) : (memory.get(key) ?? null);
  },
  setItem(key, value) {
    if (apiBase === '/api') localStorage.setItem(key, value);
    else memory.set(key, String(value));
  },
  removeItem(key) {
    if (apiBase === '/api') localStorage.removeItem(key);
    else memory.delete(key);
  },
};
