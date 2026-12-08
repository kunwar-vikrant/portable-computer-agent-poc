export function normalizeUrlArgument(value: string): string {
  const trimmed = value
    .replaceAll("\u00a0", " ")
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
    .trim();
  try {
    const parsed = new URL(trimmed);
    if (["http:", "https:"].includes(parsed.protocol)) return trimmed;
  } catch {
    // Rich-text and terminal hyperlink wrappers are handled below.
  }
  const markdownLink = trimmed.match(/^\[[^\]]+\]\((https?:\/\/[^)]+)\)$/i);
  if (markdownLink?.[1]) return markdownLink[1];

  const embeddedUrls = [...trimmed.matchAll(/https?:\/\/[^\s<>"'\])\x00-\x1F\x7F]+/gi)].map(
    (match) => match[0],
  );
  return embeddedUrls.at(-1) ?? trimmed;
}
