/** The section of a Markdown text from a heading to the next heading of its level or higher. */
export const section = (text: string, heading: string) => {
  const at = text.indexOf(`\n${heading}\n`);
  if (at < 0) throw new Error(`no heading ${heading}`);
  const level = heading.match(/^#+/)?.[0].length ?? 2;
  const next = text.slice(at + heading.length + 2).search(new RegExp(`\\n#{1,${level}} `));
  return next < 0 ? text.slice(at) : text.slice(at, at + heading.length + 2 + next);
};

/** A section on one line, so a phrase may cross a line break. */
export const flatSection = (text: string, heading: string) => section(text, heading).replace(/\s+/g, " ");
