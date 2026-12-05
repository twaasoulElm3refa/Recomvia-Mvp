const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  apos: "'",
  gt: ">",
  hellip: "\u2026",
  laquo: "\u00ab",
  lt: "<",
  mdash: "\u2014",
  nbsp: " ",
  ndash: "\u2013",
  quot: '"',
  raquo: "\u00bb",
};

export function decodeHtmlEntities(value: string) {
  return value.replace(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]+));/gi,
    (entity, decimal: string, hexadecimal: string, named: string) => {
      if (decimal || hexadecimal) {
        const point = Number.parseInt(decimal || hexadecimal, decimal ? 10 : 16);
        if (
          Number.isFinite(point) &&
          point > 0 &&
          point <= 0x10ffff &&
          !(point >= 0xd800 && point <= 0xdfff)
        )
          return String.fromCodePoint(point);
        return entity;
      }
      const key = named.toLowerCase();
      // Unknown names must remain literal, including inherited Object properties.
      return Object.hasOwn(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : entity;
    },
  );
}

const PLANNING_LINE =
  /^(?:the user (?:wants|asks|is asking|provided)|we need(?: to)?|i need(?: to)?|let me|let's|i(?:'ll| will) (?:search|browse|analy[sz]e|reason|plan|craft)|need (?:search|browse|answer|respond)|first,? (?:i|we) (?:need|will|should)|analysis\s*:)/i;

/**
 * Removes provider reasoning wrappers and obvious leading planning narration.
 * Citation metadata is deliberately handled separately by the adapter.
 */
export function sanitizeProviderAnswer(
  value: string,
  options: { decodeEntities?: boolean } = {},
) {
  let text = value.replace(/\r\n?/g, "\n").trim();

  // Some providers escape the reasoning delimiters as HTML entities.
  // Normalize only these tags (including opening tag attributes) before stripping,
  // not the entire answer (which
  // may contain JSON or literal entities that must remain unchanged).
  text = text.replace(
    /(?:<|&lt;|&#0{0,5}60;|&#x0{0,4}3c;)(\/think\s*|think(?:\s(?:(?!&(?:lt;|gt;|#0{0,5}6[02];|#x0{0,4}3[ce];))[^<>])*)?)(?:>|&gt;|&#0{0,5}62;|&#x0{0,4}3e;)/gi,
    "<$1>",
  );

  // Track nesting so a truncated outer wrapper cannot expose its reasoning
  // after a complete inner wrapper. A closing-only tag still discards its
  // preceding text, as some providers omit the opening delimiter.
  const chunks: string[] = [];
  let depth = 0;
  let cursor = 0;
  for (const match of text.matchAll(/<(\/think\s*|think(?:\s[^<>]*)?)>/gi)) {
    const index = match.index;
    if (match[1].startsWith("/")) {
      if (depth === 0) chunks.length = 0;
      else depth--;
      cursor = index + match[0].length;
    } else {
      if (depth === 0) chunks.push(text.slice(cursor, index), "\n");
      depth++;
    }
  }
  if (depth === 0) chunks.push(text.slice(cursor));
  text = chunks.join("").trim();

  const lines = text.split("\n");
  while (lines.length) {
    const line = lines[0].trim().replace(/^[-*#>\s]+/, "");
    if (!line) {
      lines.shift();
      continue;
    }
    if (!PLANNING_LINE.test(line)) break;
    lines.shift();
  }
  text = lines
    .join("\n")
    .replace(/^\s*(?:final answer|answer)\s*:\s*/i, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return options.decodeEntities ? decodeHtmlEntities(text) : text;
}

export function normalizeDisplayText(value: string) {
  return sanitizeProviderAnswer(value, { decodeEntities: true });
}
