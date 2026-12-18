// Fill {placeholders} in the thread wording (thread-text.json). Numbers come from
// the data through placeholders, so edited text can't drift from it: apart from
// {year}'s own digits, a template may not contain any.
export function fillText(template, values, key) {
  if (!template) throw new Error(`thread-text.json: no text for ${key}`);
  const bare = template.replace(/\{\w+\}/g, '');
  if (/\d/.test(bare)) {
    throw new Error(`thread-text.json: ${key} has a number typed in, use a {placeholder}`);
  }
  if (bare.includes(';')) throw new Error(`thread-text.json: ${key} has a semicolon`);
  return template.replace(/\{(\w+)\}/g, (_, name) => {
    if (values?.[name] == null) throw new Error(`thread-text.json: ${key} has no {${name}}`);
    return String(values[name]);
  });
}
