// Shared by the library API and the review editor. Never evaluate test data as code.
export function expand(script, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw Error('Use a JSON object for test data.');
  const used = new Set();
  const result = script.replace(/\{\{([^{}]*)\}\}/g, (token, name) => {
    if (name === 'caseId') return token;
    const value = data[name];
    if (
      !/^[a-zA-Z]\w*$/.test(name) ||
      !Object.hasOwn(data, name) ||
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > 250 ||
      /[|{}\r\n]/.test(value)
    )
      throw Error('Supply a short, single-line text value for ' + token + ' without pipes or braces.');
    used.add(name);
    return value;
  });
  if (/[{}]/.test(result.replaceAll('{{caseId}}', ''))) throw Error('Check the {{variable}} syntax.');
  if (Object.keys(data).some((key) => !used.has(key))) throw Error('Remove unused test data keys.');
  return result;
}
