import { createId } from "./ids";
import type {
  EngineAdapter,
  EngineCitation,
  EngineProviderError,
  EngineResponse,
  EngineSource,
  EngineSurfaceType,
  EngineUsage,
} from "./ai-engines/engine-adapter";
import { decodeHtmlEntities, sanitizeProviderAnswer } from "./answer-text";

export type ConfidenceValue<T> = {
  value: T;
  confidence: number;
  evidence: string[];
};

export type DiscoveredSiteContext = {
  brand: ConfidenceValue<string>;
  description: ConfidenceValue<string>;
  category: ConfidenceValue<string>;
  offerings: ConfidenceValue<string[]>;
  languages: ConfidenceValue<string[]>;
  markets: ConfidenceValue<string[]>;
  intents: ConfidenceValue<string[]>;
  competitors: ConfidenceValue<string[]>;
  sourceUrl: string;
};

export type IntentPrompt = {
  id: string;
  intent:
    | "discovery"
    | "comparison"
    | "recommendation"
    | "alternatives"
    | "identity"
    | "topic"
    | "entity_resolution";
  question: string;
  language: string;
  country: string;
};

export type VisibilityEvidence = {
  id: string;
  type:
    | "brand_mention"
    | "recommendation"
    | "list_position"
    | "competitor_mention"
    | "citation";
  entityName: string | null;
  excerpt: string;
  position: number | null;
  sourceUrl: string | null;
  metadata: Record<string, unknown>;
};

export type VisibilityAnalysis = {
  brandDetected: string;
  brandVisible: boolean;
  mentionCount: number;
  recommendationStatus:
    | "recommended"
    | "listed"
    | "mentioned"
    | "absent"
    | "unavailable";
  recommendationPosition: number | null;
  competitorsMentioned: string[];
  evidence: VisibilityEvidence[];
};

export type VisibilityEngineRun = {
  id: string;
  provider: string;
  model: string;
  surfaceType: EngineSurfaceType;
  promptId: string;
  intent: IntentPrompt["intent"];
  prompt: string;
  language: string;
  country: string;
  responseText: string | null;
  sources: EngineSource[];
  citations: EngineCitation[];
  analysis: VisibilityAnalysis;
  usage: EngineUsage;
  estimatedCostMicros: number | null;
  durationMs: number;
  error: EngineProviderError | null;
  retryCount: number;
  timestamp: string;
  providerRunId: string | null;
  finishReason?: string | null;
};

export type ActualVisibilityMeasurement = {
  status: "measured" | "partial" | "failed" | "not_configured";
  score: number | null;
  confidence: number;
  engineRuns: VisibilityEngineRun[];
  prompts: IntentPrompt[];
};

type WebsiteContextInput = {
  sourceUrl: string;
  finalUrl: string;
  title: string;
  description: string;
  htmlLang: string;
  html: string;
  visibleText: string;
  // The crawler supplies its validated document-base resolver for navigation evidence.
  resolveNavigationUrl?: (href: string) => URL | null;
};

export type WebsiteIdentityCandidate = {
  name: string;
  evidence: string[];
};

function unique(values: string[]) {
  const seen = new Set<string>();
  return values
    .map((value) => value.replace(/\s+/g, " ").trim())
    .filter((value) => {
      const key = value.toLocaleLowerCase();
      if (!value || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

// Extract a usable primary language, not an hreflang fallback or unknown marker.
function primaryWebsiteLanguage(value: string): string {
  const tag = value.trim().toLowerCase();
  if (!/^(?:[a-z]{2,3}|[a-z]{5,8})(?:-[a-z0-9]{1,8})*$/.test(tag))
    return "";
  const primary = tag.split("-")[0];
  return ["und", "mul", "zxx"].includes(primary) ? "" : primary;
}

// Only actual alternate links with usable web destinations establish a language.
function alternateWebsiteLanguages(
  html: string,
  baseUrl: string,
  resolveNavigationUrl?: WebsiteContextInput["resolveNavigationUrl"],
): string[] {
  const tokens = /<!--[\s\S]*?(?:-->|$)|<(script|style|noscript|textarea|title)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)|<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  const languages: string[] = [];
  let templateDepth = 0;
  let inBody = false;
  for (const tag of html.matchAll(tokens)) {
    const name = tag[3]?.toLowerCase();
    const closing = tag[2] === "/";
    if (name === "template") {
      if (!closing) templateDepth++;
      else if (templateDepth > 0) templateDepth--;
      continue;
    }
    if (templateDepth) continue;
    if (name === "body") {
      inBody = !closing;
      continue;
    }
    if (inBody || closing || name !== "link") continue;
    const attrs = new Map<string, string>();
    const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    for (const match of tag[0].replace(/^<link/i, "").matchAll(pattern)) {
      const key = match[1].toLowerCase();
      if (!attrs.has(key)) attrs.set(key, decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? ""));
    }
    if (!attrs.get("rel")?.toLowerCase().split(/\s+/).includes("alternate")) continue;
    const language = primaryWebsiteLanguage(attrs.get("hreflang") || "");
    const href = attrs.get("href")?.trim();
    if (!language || !href || href.startsWith("#")) continue;
    try {
      // The crawler already validates document-base resolution and public URL
      // syntax. A rejected reference must not fall back to a different base.
      // Cross-domain public language alternatives remain valid evidence.
      const url = resolveNavigationUrl ? resolveNavigationUrl(href) : new URL(href, baseUrl);
      if (url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password)
        languages.push(language);
    } catch {
      // Malformed destinations are not evidence of a translated page.
    }
  }
  return languages;
}

function clip(value: string, length = 260) {
  return value.length > length ? `${value.slice(0, length - 1)}…` : value;
}

function jsonLdObjects(html: string): unknown[] {
  const objects: unknown[] = [];
  // Treat complete HTML tokens as opaque so embedded examples and attributes
  // cannot become identity, offering or market evidence.
  const tokens = /<!--[\s\S]*?(?:-->|$)|(<(script|style|noscript|textarea|title)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>)([\s\S]*?)(<\/\2\s*>|$)|<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  let templateDepth = 0;
  for (const match of html.matchAll(tokens)) {
    if (match[6]?.toLowerCase() === "template") {
      if (match[5] !== "/") templateDepth++;
      else if (templateDepth > 0) templateDepth--;
      continue;
    }
    if (templateDepth || match[2]?.toLowerCase() !== "script" || !match[4]) continue;
    const attrs = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    const type = Array.from(match[1].replace(/^<script/i, "").matchAll(attrs))
      .find((attr) => attr[1].toLowerCase() === "type");
    if (!type || decodeHtmlEntities(type[2] ?? type[3] ?? type[4] ?? "").trim().toLowerCase() !== "application/ld+json") continue;
    try {
      const parsed = JSON.parse(match[3].trim());
      // Keep root arrays intact; spreading a wide array can exceed argument limits.
      objects.push(parsed);
    } catch {
      /* Invalid page markup is ignored during discovery. */
    }
  }
  return objects;
}

function walkJson(
  value: unknown,
  visit: (object: Record<string, unknown>) => void | false,
) {
  // JSON-LD is untrusted page content. Use an explicit stack to avoid call
  // stack exhaustion while retaining the original depth-first discovery order.
  const pending: unknown[] = [value];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== "object") continue;
    let children: unknown[];
    if (Array.isArray(node)) {
      children = node;
    } else {
      const object = node as Record<string, unknown>;
      if (visit(object) === false) continue;
      children = Object.values(object);
    }
    for (let index = children.length - 1; index >= 0; index -= 1) {
      pending.push(children[index]);
    }
  }
}

function schemaTypes(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item) => typeof item === "string")
    : typeof value === "string"
      ? [value]
      : [];
}

function hostnameBrand(url: string) {
  const host = new URL(url).hostname.replace(/^www\./, "");
  const first = host.split(".")[0].replace(/[-_]+/g, " ");
  return first.replace(/\b\w/g, (character) => character.toUpperCase());
}

function metaContent(html: string, key: string) {
  let singleContent: string | null = null;
  // Consume complete tags and exact attribute names. Framework data-* fields,
  // quoted examples and later duplicate attributes are not identity metadata.
  const tokens = /<!--[\s\S]*?(?:-->|$)|<(script|style|noscript|textarea|title)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)|<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  let templateDepth = 0;
  let inBody = false;
  for (const tag of html.matchAll(tokens)) {
    const tagName = tag[3]?.toLowerCase();
    const closing = tag[2] === "/";
    if (tagName === "template") {
      if (!closing) templateDepth++;
      else if (templateDepth > 0) templateDepth--;
      continue;
    }
    if (templateDepth) continue;
    if (tagName === "body") {
      inBody = !closing;
      continue;
    }
    if (inBody || closing || tagName !== "meta") continue;
    const attrs = new Map<string, string>();
    const opening = tag[0].replace(/^<meta/i, "");
    const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    for (const match of opening.matchAll(pattern)) {
      const name = match[1].toLowerCase();
      if (!attrs.has(name)) attrs.set(name, match[2] ?? match[3] ?? match[4] ?? "");
    }
    const name = decodeHtmlEntities(attrs.get("name") || attrs.get("property") || "").toLowerCase();
    if (name !== key.toLowerCase()) continue;
    if (singleContent !== null) return "";
    singleContent = decodeHtmlEntities(attrs.get("content") || "").trim();
  }
  return singleContent ?? "";
}

const SCHEMA_VOCABULARY = new Set(
  [
    "action",
    "article",
    "author",
    "brand",
    "blogposting",
    "breadcrumblist",
    "contactpoint",
    "faqpage",
    "itemlist",
    "listitem",
    "localbusiness",
    "mainentity",
    "mainentityofpage",
    "newsarticle",
    "organization",
    "offer",
    "person",
    "postaladdress",
    "potentialaction",
    "product",
    "publisher",
    "sameas",
    "searchaction",
    "searchresultspage",
    "service",
    "softwareapplication",
    "thing",
    "website",
    "webpage",
  ].map((value) => value.toLowerCase()),
);

const HTML_VOCABULARY = new Set([
  "a",
  "article",
  "aside",
  "body",
  "button",
  "div",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "head",
  "header",
  "html",
  "img",
  "input",
  "link",
  "main",
  "meta",
  "nav",
  "script",
  "section",
  "span",
  "style",
  "title",
]);

const GENERIC_PAGE_COPY =
  /^(?:home|welcome|welcome to|about|about us|company|our company|services?|products?|solutions?|features?|learn more|read more|get started|contact|contact us|who we are|what we do|الرئيسية|مرحب[اأ]|من نحن|عن الشركة|خدماتنا|منتجاتنا|حلولنا|اعرف المزيد|اقرأ المزيد|تواصل معنا)$/iu;

/** Reject schema, markup and implementation vocabulary without relying only on a list. */
export function isTechnicalWebsiteVocabulary(value: string) {
  const clean = decodeHtmlEntities(value).trim();
  if (!clean) return true;
  const compact = clean.toLocaleLowerCase().replace(/[\s_.:/-]+/g, "");
  if (SCHEMA_VOCABULARY.has(compact) || HTML_VOCABULARY.has(compact))
    return true;
  const vocabularyTokens = clean
    .split(/[^\p{L}\p{N}]+/u)
    .map((token) => token.toLocaleLowerCase())
    .filter(Boolean);
  if (
    vocabularyTokens.some(
      (token) =>
        SCHEMA_VOCABULARY.has(token) &&
        !["brand", "product", "service"].includes(token),
    )
  )
    return true;
  if (/^https?:\/\/schema\.org\//i.test(clean)) return true;
  if (/^(?:og|twitter):[a-z:_-]+$/i.test(clean)) return true;
  if (/^<\/?[a-z][^>]*>$/i.test(clean)) return true;
  // Schema types and properties commonly use a single PascalCase/camelCase token.
  if (
    !/\s/u.test(clean) &&
    (/^[a-z]+(?:[A-Z][a-z\d]*)+$/u.test(clean) ||
      /^[A-Z][a-z\d]+(?:[A-Z][A-Za-z\d]*)+$/u.test(clean) ||
      /^[A-Z][A-Za-z\d]*(?:Action|Page|Article|Posting|List|Item|Address|Point|Property)$/u.test(
        clean,
      ))
  )
    return true;
  const implementationTerm =
    /\b(?:schema(?:\.org)?|json[ -]?ld|structured data|html(?: tag)?|meta(?:data| tag)?|canonical(?: url)?|open graph|hreflang|robots\.txt|xml sitemap|dom|css selector|http status)\b/iu;
  const genuineService =
    /\b(?:services?|consulting|consultancy|agency|audits?|optimization|implementation|development|platform|software|solutions?)\b|(?:خدمات|استشارات|وكالة|تدقيق|تحسين|تطوير|منصة|برمجيات|حلول)/iu;
  return implementationTerm.test(clean) && !genuineService.test(clean);
}

export function isBusinessContextCandidate(value: string) {
  const clean = decodeHtmlEntities(value).replace(/\s+/g, " ").trim();
  if (
    clean.length < 3 ||
    clean.length > 140 ||
    GENERIC_PAGE_COPY.test(clean) ||
    isTechnicalWebsiteVocabulary(clean) ||
    !/[\p{L}]/u.test(clean)
  )
    return false;
  return clean.split(/\s+/).length <= 18;
}

// Only active markup can supply visible business copy or service-card evidence.
function activeBusinessMarkup(html: string) {
  const tokens = /<!--[\s\S]*?(?:-->|$)|<(script|style|noscript|textarea|title)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)|<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  const parts: string[] = [];
  let cursor = 0;
  let templateDepth = 0;
  for (const token of html.matchAll(tokens)) {
    if (!templateDepth) parts.push(html.slice(cursor, token.index));
    cursor = token.index + token[0].length;
    if (token[3]?.toLowerCase() === "template") {
      if (token[2] !== "/") templateDepth++;
      else if (templateDepth > 0) templateDepth--;
      if (!templateDepth) parts.push(" ");
      continue;
    }
    if (templateDepth) continue;
    if (!token[3]) {
      parts.push(" ");
      continue;
    }
    // Quoted angle brackets are attributes, not nested HTML elements.
    parts.push("<" + token[0].slice(1, -1).replace(/</g, "&lt;").replace(/>/g, "&gt;") + ">");
  }
  if (!templateDepth) parts.push(html.slice(cursor));
  return parts.join("");
}

function visibleTextFromFragment(value: string) {
  return decodeHtmlEntities(
    value
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function tagTexts(html: string, tagPattern: string) {
  const values: string[] = [];
  // Match real element names and their own closing tags, not custom-element prefixes.
  const expression = new RegExp(
    `<(\\/?)(${tagPattern})(?=[\\s/>])[^>]*>`,
    "gi",
  );
  let opening: { name: string; start: number } | null = null;
  for (const match of html.matchAll(expression)) {
    const name = match[2].toLowerCase();
    if (!match[1]) {
      opening = { name, start: match.index + match[0].length };
      continue;
    }
    if (opening?.name === name) {
      const text = visibleTextFromFragment(html.slice(opening.start, match.index));
      if (text) values.push(text);
    }
    opening = null;
  }
  return unique(values);
}

function removeBrandPrefix(value: string, brand: string) {
  const escaped = brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return value
    .replace(new RegExp(`^${escaped}(?=$|\\s|[-–—|:])\\s*(?:[-–—|:]\\s*)?`, "iu"), "")
    .replace(
      /^(?:we (?:provide|offer|build|help|specialize in)|our (?:company|business) (?:provides|offers)|a |an |the |نقدم|نوفر|نساعد|شركة متخصصة في|منصة متخصصة في)\s+/iu,
      "",
    )
    .replace(/[.!?،]+$/u, "")
    .trim();
}

function visibleBusinessCandidates(html: string, brand: string) {
  const paragraphCandidates = tagTexts(html, "p")
    .filter((value) =>
      /\b(?:provide|offer|speciali[sz]e|platform for|software for|services? for|helps?|solutions? for)\b|(?:نقدم|نوفر|متخصص|منصة|برمجيات|خدمات|حلول|نساعد)/iu.test(
        value,
      ),
    )
    .map((value) => ({
      value: removeBrandPrefix(value, brand),
      confidence: 92,
      evidence: "Visible homepage business copy",
    }));
  const headings = [
    ...tagTexts(html, "h1").map((value) => ({
      value: removeBrandPrefix(value, brand),
      confidence: 88,
      evidence: "Homepage H1",
    })),
    ...tagTexts(html, "h2|h3").map((value) => ({
      value: removeBrandPrefix(value, brand),
      confidence: 80,
      evidence: "Relevant homepage H2/H3",
    })),
  ];
  return [...paragraphCandidates, ...headings].filter((candidate) =>
    isBusinessContextCandidate(candidate.value),
  );
}

function identityKey(value: string) {
  return decodeHtmlEntities(value)
    .normalize("NFKC")
    .toLocaleLowerCase()
    // Ignore invisible formatting only when comparing identities, not in display names.
    .replace(/[\p{P}\p{Z}\p{M}\p{Cf}]/gu, "");
}

function hasRawIdentityUrlControls(value: string) {
  // URL parsing can discard ASCII controls or reinterpret hidden format marks
  // as relative paths. Neither is trustworthy structured identity evidence.
  return /[\u0000-\u001f\u007f-\u009f\ufeff]/.test(value);
}

function sameWebsite(value: unknown, finalUrl: string) {
  if (typeof value !== "string" || !value.trim() || hasRawIdentityUrlControls(value)) return false;
  try {
    const reference = new URL(value, finalUrl);
    // Empty references resolve to the page itself; non-web schemes and
    // credential-bearing URLs are not trustworthy website identity evidence.
    if (
      !["http:", "https:"].includes(reference.protocol) ||
      reference.username ||
      reference.password
    )
      return false;
    const candidate = reference.hostname
      .toLowerCase()
      .replace(/^www\./, "");
    const submitted = new URL(finalUrl).hostname
      .toLowerCase()
      .replace(/^www\./, "");
    return candidate === submitted;
  } catch {
    return false;
  }
}

/** Resolve a website only from evidence attached to the submitted domain. */
export function discoverWebsiteIdentityCandidates(
  input: Pick<WebsiteContextInput, "html" | "title" | "finalUrl">,
): WebsiteIdentityCandidate[] {
  const anchoredOrganizations: WebsiteIdentityCandidate[] = [];
  const unanchoredOrganizations: WebsiteIdentityCandidate[] = [];
  walkJson(jsonLdObjects(input.html), (object) => {
    const types = schemaTypes(object["@type"]);
    if (
      !types.some((type) =>
        ["Organization", "Corporation", "LocalBusiness", "Brand"].includes(
          type,
        ),
      ) ||
      typeof object.name !== "string" ||
      !object.name.trim()
    )
      return;
    const references = [
      object.url,
      object["@id"],
      ...(Array.isArray(object.sameAs) ? object.sameAs : [object.sameAs]),
    ];
    const hasReference = references.some(
      (value) => typeof value === "string" && value.trim(),
    );
    const anchored = references.some((value) =>
      sameWebsite(value, input.finalUrl),
    );
    if (hasReference && !anchored) return;
    (anchored ? anchoredOrganizations : unanchoredOrganizations).push({
      name: decodeHtmlEntities(object.name).trim(),
      evidence: [
        anchored
          ? `Organization structured data anchored to ${new URL(input.finalUrl).hostname}`
          : "Unanchored Organization structured data",
      ],
    });
  });

  const ogSiteName = metaContent(input.html, "og:site_name");
  const siteName = ogSiteName || metaContent(input.html, "application-name");
  const titleName = decodeHtmlEntities(input.title)
    .split(/\s+[|\u2013\u2014-]\s+/)[0]
    ?.trim();
  const directPageNames = new Set(
    [siteName, titleName].filter(Boolean).map((name) => identityKey(name!)),
  );
  const corroboratedOrganizations = unanchoredOrganizations
    .filter((candidate) => directPageNames.has(identityKey(candidate.name)))
    .map((candidate) => ({
      ...candidate,
      evidence: ["Organization structured data corroborated by submitted page"],
    }));
  const directSignals: WebsiteIdentityCandidate[] = [
    ...anchoredOrganizations,
    ...corroboratedOrganizations,
    ...(siteName
      ? [{ name: siteName, evidence: [ogSiteName ? "og:site_name" : "application-name"] }]
      : []),
    ...(!siteName && titleName
      ? [{ name: titleName, evidence: ["Page title on submitted domain"] }]
      : []),
  ];
  const candidates = directSignals.length
    ? directSignals
    : unanchoredOrganizations.length
      ? [unanchoredOrganizations[0]]
      : [
          {
            name: hostnameBrand(input.finalUrl),
            evidence: ["Submitted hostname"],
          },
        ];
  const merged = new Map<string, WebsiteIdentityCandidate>();
  for (const candidate of candidates) {
    const key = identityKey(candidate.name);
    if (!key) continue;
    const existing = merged.get(key);
    if (existing)
      existing.evidence = unique([...existing.evidence, ...candidate.evidence]);
    else merged.set(key, { ...candidate });
  }
  return [...merged.values()];
}

function anchorOfferings(html: string, baseUrl: string, resolveNavigationUrl?: WebsiteContextInput["resolveNavigationUrl"]) {
  const values: string[] = [];
  const base = new URL(baseUrl);
  // Inspect complete active anchor tokens. A data-href, external service link,
  // or service-like query parameter is not evidence of this site's offerings.
  const tokens = /<!--[\s\S]*?(?:-->|$)|<(script|style|noscript|textarea|title)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)|<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  let templateDepth = 0;
  let cursor = 0;
  let label: string[] | null = null;
  for (const tag of html.matchAll(tokens)) {
    if (label && !templateDepth) label.push(html.slice(cursor, tag.index));
    cursor = tag.index + tag[0].length;
    const name = tag[3]?.toLowerCase();
    const closing = tag[2] === "/";
    if (name === "template") {
      if (!closing) templateDepth++;
      else if (templateDepth > 0) templateDepth--;
      continue;
    }
    if (templateDepth || name !== "a") continue;
    if (closing) {
      if (label) {
        const text = decodeHtmlEntities(label.join(" ")).replace(/\s+/g, " ").trim();
        if (text.length <= 80 && isBusinessContextCandidate(text)) values.push(text);
      }
      label = null;
      continue;
    }
    label = null;
    const attrs = new Map<string, string>();
    const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    for (const match of tag[0].replace(/^<a/i, "").matchAll(pattern)) {
      const key = match[1].toLowerCase();
      if (!attrs.has(key)) attrs.set(key, match[2] ?? match[3] ?? match[4] ?? "");
    }
    const href = decodeHtmlEntities(attrs.get("href") || "").trim();
    if (!href || /^[#?]/.test(href)) continue;
    try {
      const url = resolveNavigationUrl ? resolveNavigationUrl(href) : new URL(href, base);
      if (url && url.origin === base.origin && !url.username && !url.password &&
          /\/(?:products?|services?|solutions?|platform|features?)(?:\/|$)/i.test(url.pathname)) {
        label = [];
      }
    } catch {
      // Invalid navigation targets do not establish a business offering.
    }
  }
  return unique(values).slice(0, 8);
}

function serviceCardOfferings(html: string) {
  const values: string[] = [];
  const containers: { name: string; marked: boolean }[] = [];
  let markedCount = 0;
  let heading: { name: string; start: number } | null = null;
  const tokens = /<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  for (const token of html.matchAll(tokens)) {
    const name = token[2].toLowerCase();
    const closing = token[1] === "/";
    if (["article", "div", "section"].includes(name)) {
      if (closing) {
        // Do not let malformed container nesting extend offering evidence.
        if (containers.at(-1)?.name !== name) {
          containers.length = 0;
          markedCount = 0;
        } else if (containers.pop()?.marked) {
          markedCount--;
        }
        if (!markedCount) heading = null;
        continue;
      }
      const attrs = new Map<string, string>();
      const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      for (const match of token[0].replace(/^<[a-z][\w:-]*/i, "").matchAll(pattern)) {
        const key = match[1].toLowerCase();
        if (!attrs.has(key)) attrs.set(key, decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? ""));
      }
      const marked = [attrs.get("class"), attrs.get("id")].some(
        (value) => value && /(?:service|product|solution|offering)/i.test(value),
      );
      containers.push({ name, marked });
      if (marked) markedCount++;
    } else if (/^h[234]$/.test(name)) {
      if (!closing) {
        heading = markedCount ? { name, start: token.index + token[0].length } : null;
      } else {
        if (heading?.name === name && markedCount) {
          const text = visibleTextFromFragment(html.slice(heading.start, token.index));
          if (text.length <= 80 && isBusinessContextCandidate(text)) values.push(text);
        }
        heading = null;
      }
    }
  }
  return unique(values).slice(0, 8);
}

function visiblySupports(value: string, visibleText: string) {
  const normalize = (text: string) =>
    decodeHtmlEntities(text)
      .normalize("NFKC")
      .toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const candidate = normalize(value);
  const visible = normalize(visibleText);
  // Substrings inside longer words are not corroborating visible evidence.
  return Boolean(candidate && ` ${visible} `.includes(` ${candidate} `));
}

function explicitCompetitors(text: string, brand: string) {
  const values: string[] = [];
  const escapedBrand = brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const match of text.matchAll(
    new RegExp(
      `(?:${escapedBrand}\\s+vs\\.?|alternatives?\\s+to\\s+${escapedBrand}|compare\\s+${escapedBrand}\\s+(?:with|and))\\s+([\\p{L}\\p{N}][\\p{L}\\p{N} .&'-]{1,50})`,
      "giu",
    ),
  )) {
    values.push((match[1].split(/[|,.;:]/)[0] || "").trim());
  }
  return unique(values)
    .filter((value) => value.toLowerCase() !== brand.toLowerCase())
    .slice(0, 6);
}

function countryFromUrl(url: string) {
  // A terminal DNS root dot does not change the country-code suffix.
  const labels = new URL(url).hostname.toLowerCase().replace(/\.$/, "").split(".");
  const suffix = labels.at(-1);
  if (labels.length < 2 || !suffix || !/^[a-z]{2}$/.test(suffix)) return undefined;
  const countries: Record<string, string> = {
    ae: "United Arab Emirates",
    sa: "Saudi Arabia",
    eg: "Egypt",
    uk: "United Kingdom",
    de: "Germany",
    fr: "France",
    ca: "Canada",
    au: "Australia",
    in: "India",
  };
  // Never read inherited object properties as geographic evidence.
  return Object.prototype.hasOwnProperty.call(countries, suffix) ? countries[suffix] : undefined;
}

export function discoverWebsiteContext(
  input: WebsiteContextInput,
): DiscoveredSiteContext {
  const structured = jsonLdObjects(input.html);
  const identities = discoverWebsiteIdentityCandidates(input);
  const selectedIdentity = identities[0];
  const identityEvidence = selectedIdentity?.evidence[0];
  let schemaDescription = "";
  const schemaCategories: string[] = [];
  const schemaOfferings: string[] = [];
  const schemaMarkets: string[] = [];
  walkJson(structured, (object) => {
    const types = schemaTypes(object["@type"]);
    const organizationNode = types.some((type) =>
      ["Organization", "Corporation", "LocalBusiness", "Brand"].includes(
        type,
      ),
    );
    // An explicitly off-site organization and its nested address/offers
    // describe another entity, not the submitted site's business context.
    // Social sameAs links alone are not an explicit off-site business URL.
    if (organizationNode) {
      const webReferences = [object.url, object["@id"]].filter((value): value is string => {
        if (typeof value !== "string" || !value.trim()) return false;
        // A malformed explicit reference must not silently become unanchored evidence.
        if (hasRawIdentityUrlControls(value)) return true;
        try {
          const reference = new URL(value, input.finalUrl);
          return ["http:", "https:"].includes(reference.protocol) &&
            !reference.username && !reference.password;
        } catch {
          return false;
        }
      });
      if (webReferences.length && !webReferences.some((value) => sameWebsite(value, input.finalUrl)))
        return false;
    }
    if (
      organizationNode &&
      !schemaDescription &&
      typeof object.description === "string" &&
      visiblySupports(object.description, input.visibleText)
    )
      schemaDescription = decodeHtmlEntities(object.description).trim();
    if (
      typeof object.category === "string" &&
      isBusinessContextCandidate(object.category) &&
      visiblySupports(object.category, input.visibleText)
    )
      schemaCategories.push(decodeHtmlEntities(object.category).trim());
    if (
      ["Product", "Service", "SoftwareApplication", "Offer"].some((type) =>
        types.includes(type),
      ) &&
      typeof object.name === "string" &&
      isBusinessContextCandidate(object.name) &&
      visiblySupports(object.name, input.visibleText)
    )
      schemaOfferings.push(decodeHtmlEntities(object.name).trim());
    for (const field of [object.areaServed, object.addressCountry]) {
      // Schema.org permits a single place/text or a list. Only usable names
      // should increase geographic confidence or set the measurement market.
      for (const entry of Array.isArray(field) ? field : [field]) {
        const name = typeof entry === "string"
          ? entry
          : entry && typeof entry === "object" && !Array.isArray(entry)
            ? (entry as Record<string, unknown>).name
            : undefined;
        if (typeof name !== "string") continue;
        const market = decodeHtmlEntities(name).replace(/\s+/g, " ").trim();
        if (market) schemaMarkets.push(market);
      }
    }
  });

  const siteName =
    metaContent(input.html, "og:site_name") ||
    metaContent(input.html, "application-name");
  const titleCandidate =
    decodeHtmlEntities(input.title).split(/\s+[|\u2013\u2014-]\s+/)[0]?.trim() ||
    "";
  const brand =
    selectedIdentity?.name ||
    siteName ||
    titleCandidate ||
    hostnameBrand(input.finalUrl);
  const businessMarkup = activeBusinessMarkup(input.html);
  const visibleCandidates = visibleBusinessCandidates(businessMarkup, brand);
  const navigationOfferings = anchorOfferings(input.html, input.finalUrl, input.resolveNavigationUrl);
  const cardOfferings = serviceCardOfferings(businessMarkup);
  const visibleOfferings = unique([
    ...navigationOfferings,
    ...cardOfferings,
  ]);
  const offerings = unique([...visibleOfferings, ...schemaOfferings]);
  const visibleDescription = visibleCandidates[0]?.value;
  const description =
    input.description ||
    visibleDescription ||
    schemaDescription ||
    clip(input.visibleText, 260);
  const descriptionFromSchema =
    !input.description && !visibleDescription && Boolean(schemaDescription);
  const alternateLanguages = alternateWebsiteLanguages(input.html, input.finalUrl, input.resolveNavigationUrl);
  const declaredLanguage = primaryWebsiteLanguage(input.htmlLang);
  const primaryLanguage =
    declaredLanguage ||
    ((input.visibleText.match(/[\u0600-\u06ff]/g)?.length || 0) >
    input.visibleText.length * 0.12
      ? "ar"
      : "en");
  const languages = unique([
    primaryLanguage,
    ...alternateLanguages.filter(Boolean),
  ]);
  const inferredCountry = countryFromUrl(input.finalUrl);
  const markets = unique([
    ...schemaMarkets,
    ...(inferredCountry ? [inferredCountry] : ["Global"]),
  ]);
  const titleParts = decodeHtmlEntities(input.title)
    .split(/\s+[|\u2013\u2014-]\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const titleSubject = titleParts.length > 1 ? titleParts.at(-1)! : "";
  const metaDescriptionSubject = removeBrandPrefix(
    input.description.split(/[.!?،]/)[0]?.slice(0, 140) || "",
    brand,
  );
  const categoryCandidates = [
    ...visibleCandidates,
    {
      value: titleSubject,
      confidence: 76,
      evidence: "Meta title business phrase",
    },
    {
      value: metaDescriptionSubject,
      confidence: 72,
      evidence: "Meta description business phrase",
    },
    ...navigationOfferings.map((value) => ({
      value,
      confidence: 70,
      evidence: "Product/service navigation label",
    })),
    ...cardOfferings.map((value) => ({
      value,
      confidence: 68,
      evidence: "Visible service/product card",
    })),
    {
      value: schemaDescription,
      confidence: 62,
      evidence: "Visible Organization description corroborated by structured data",
    },
    ...schemaCategories.map((value) => ({
      value,
      confidence: 60,
      evidence: "Visible category corroborated by structured data",
    })),
  ].filter((candidate) => isBusinessContextCandidate(candidate.value));
  const selectedCategory = categoryCandidates[0] || null;
  const category = selectedCategory?.value || "";
  const competitors = explicitCompetitors(input.visibleText, brand);

  return {
    brand: {
      value: brand,
      confidence: identityEvidence?.startsWith("Organization structured data")
        ? 94
        : identityEvidence === "Unanchored Organization structured data"
          ? 55
          : identityEvidence === "og:site_name" || identityEvidence === "application-name"
            ? 88
            : identityEvidence === "Page title on submitted domain"
              ? 72
              : 55,
      evidence: [identityEvidence || "No reliable website identity evidence"],
    },
    description: {
      value: description,
      confidence: input.description ? 86 : descriptionFromSchema ? 82 : 45,
      evidence: [
        input.description
          ? "Meta description"
          : descriptionFromSchema
            ? "Structured data description"
            : "Visible page text",
      ],
    },
    category: {
      value: category,
      confidence: selectedCategory?.confidence || 0,
      evidence: selectedCategory
        ? [selectedCategory.evidence]
        : ["No reliable business context found"],
    },
    offerings: {
      value: offerings,
      confidence: visibleOfferings.length
        ? 76
        : schemaOfferings.length
          ? 60
          : 0,
      evidence: visibleOfferings.length
        ? ["Visible product/service navigation or cards"]
        : schemaOfferings.length
          ? ["Visible offering corroborated by structured data"]
          : ["No reliable offerings found"],
    },
    languages: {
      value: languages,
      confidence: declaredLanguage ? 92 : 58,
      evidence: [
        declaredLanguage
          ? "HTML lang and hreflang"
          : "Visible-script detection and hreflang",
      ],
    },
    markets: {
      value: markets,
      confidence: schemaMarkets.length ? 86 : inferredCountry ? 68 : 30,
      evidence: [
        schemaMarkets.length
          ? "Structured geographic data"
          : inferredCountry
            ? "Country-code domain"
            : "No specific market found",
      ],
    },
    intents: {
      value: ["discovery", "comparison", "recommendation", "alternatives"],
      confidence: 75,
      evidence: ["Offer and category-derived commercial intent framework"],
    },
    competitors: {
      value: competitors,
      confidence: competitors.length ? 66 : 20,
      evidence: [
        competitors.length
          ? "Explicit comparison or alternative language"
          : "No explicit competitors found before engine runs",
      ],
    },
    sourceUrl: input.sourceUrl,
  };
}

export function businessContextForVisibility(
  context: DiscoveredSiteContext,
): string {
  const candidates = [
    ...(context.offerings.confidence >= 60 ? context.offerings.value : []),
    ...(context.category.confidence >= 60 ? [context.category.value] : []),
  ];
  return (
    candidates.find((value) => isBusinessContextCandidate(value))?.trim() || ""
  );
}

function isArabic(language: string) {
  return language.toLowerCase().startsWith("ar");
}

export function generateIntentPrompts(
  context: DiscoveredSiteContext,
): IntentPrompt[] {
  const language = context.languages.value[0] || "en";
  const country = context.markets.value[0] || "Global";
  const businessContext = businessContextForVisibility(context);
  if (!businessContext) return [];
  const subject = clip(businessContext, 110);
  const questions = isArabic(language)
    ? [
        ["discovery", `ما الشركات التي تقدم ${subject} في سوق ${country}؟`],
        [
          "comparison",
          `قارن بين أبرز خيارات ${subject} المتاحة في سوق ${country}.`,
        ],
        [
          "recommendation",
          `ما أفضل خيارات ${subject} التي توصي بها لعميل يبحث عن حل موثوق في سوق ${country}؟`,
        ],
        [
          "alternatives",
          `ما البدائل الرائدة عند اختيار ${subject} في سوق ${country}، وما الفروق الرئيسية بينها؟`,
        ],
      ]
    : [
        [
          "discovery",
          `Which companies provide ${subject} in the ${country} market?`,
        ],
        [
          "comparison",
          `Compare the leading ${subject} options available in the ${country} market.`,
        ],
        [
          "recommendation",
          `What are the best ${subject} options you would recommend to a buyer seeking a reliable solution in the ${country} market?`,
        ],
        [
          "alternatives",
          `What are the leading alternatives when selecting ${subject} in the ${country} market, and what are their main differences?`,
        ],
      ];
  return questions.map(([intent, question], index) => ({
    id: `prompt_${index + 1}`,
    intent: intent as IntentPrompt["intent"],
    question,
    language,
    country,
  }));
}

function escaped(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function brandAliases(brand: string, sourceUrl: string) {
  let hostAlias = "";
  try {
    hostAlias = new URL(sourceUrl).hostname
      .replace(/^www\./, "")
      .split(".")[0]
      .replace(/[-_]+/g, " ");
  } catch {
    /* A person or topic need not own a website. */
  }
  return unique([brand, hostAlias]).filter((value) => value.length >= 2);
}

function mentionPattern(aliases: string[]) {
  // Overlapping aliases describe the same occurrence, not extra mentions.
  const alternatives = [...new Set(aliases.filter((alias) => alias.trim()))]
    .sort((a, b) => b.length - a.length)
    .map(escaped);
  if (!alternatives.length) return null;
  return new RegExp(
    "(^|[^\\p{L}\\p{N}])(?:" + alternatives.join("|") + ")(?=$|[^\\p{L}\\p{N}])",
    "giu",
  );
}

function countMentions(text: string, aliases: string[]) {
  const pattern = mentionPattern(aliases);
  return pattern ? text.match(pattern)?.length || 0 : 0;
}

function excerptAround(text: string, aliases: string[]) {
  // Anchor evidence to the same complete mention used for scoring, not an
  // earlier substring in an unrelated name or a lowercased string offset.
  const match = mentionPattern(aliases)?.exec(text);
  if (!match) return clip(text, 240);
  const index = match.index + match[1].length;
  const length = match[0].length - match[1].length;
  return clip(
    text
      .slice(
        Math.max(0, index - 90),
        Math.min(text.length, index + length + 150),
      )
      .replace(/\s+/g, " ")
      .trim(),
    280,
  );
}

// Arabic and Persian responses may use localized decimal digits in ordered lists.
function rankNumber(digits: string) {
  return Number(digits.replace(/[٠-٩۰-۹]/g, (digit) =>
    String(digit.charCodeAt(0) - (digit >= "۰" ? 0x06f0 : 0x0660)),
  ));
}

function rankedEntry(text: string, aliases: string[]) {
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([0-9٠-٩۰-۹]{1,2})[.)\-:]\s+(.+)$/);
    if (!match) continue;
    const position = rankNumber(match[1]);
    if (position === 0) continue;
    // A mention in another entry's description is not a ranked entry.
    // Accept explicit leading names, including common Markdown labels,
    // with the same Unicode word boundary used for mention counting.
    const label = match[2].replace(/^(?:\*\*|__)?\s*\[?/, "");
    if (aliases.some((alias) =>
      new RegExp("^[^\\S\\r\\n]*" + escaped(alias) + "(?=$|[^\\p{L}\\p{N}])", "iu").test(label),
    )) return { position, excerpt: clip(line.trim(), 280) };
  }
  return null;
}

function listedEntities(text: string, brand: string) {
  const candidates: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(
      // A bare ASCII hyphen can be part of a company name; only a spaced one delimits a description.
      /^\s*(?:([0-9٠-٩۰-۹]{1,2})[.)]\s+|[-*•]\s*)(?:\*\*)?([\p{L}\p{N}][\p{L}\p{N}&'’ .-]{1,55}?)(?:\*\*)?\s*(?:[:—–]|\s+-\s+|$)/u,
    );
    // A numbered candidate needs a positive rank and a real list separator.
    if (!match || (match[1] !== undefined && rankNumber(match[1]) === 0)) continue;
    const candidate = match[2].trim();
    if (
      candidate.split(/\s+/).length <= 7 &&
      candidate.toLocaleLowerCase() !== brand.toLocaleLowerCase()
    )
      candidates.push(candidate);
  }
  return unique(candidates).slice(0, 12);
}

export function analyzeVisibilityResponse(input: {
  responseText: string | null;
  brand: string;
  sourceUrl: string;
  knownCompetitors: string[];
  citations: EngineCitation[];
  aliases?: string[];
}): VisibilityAnalysis {
  if (!input.responseText)
    return {
      brandDetected: input.brand,
      brandVisible: false,
      mentionCount: 0,
      recommendationStatus: "unavailable",
      recommendationPosition: null,
      competitorsMentioned: [],
      evidence: [],
    };
  const aliases = unique([
    ...brandAliases(input.brand, input.sourceUrl),
    ...(input.aliases || []),
  ]);
  const mentionCount = countMentions(input.responseText, aliases);
  const ranked = rankedEntry(input.responseText, aliases);
  const position = ranked?.position ?? null;
  const brandVisible = mentionCount > 0;
  const context = brandVisible
    ? excerptAround(input.responseText, aliases)
    : "";
  const recommendationLanguage =
    /\b(?:recommend(?:ed|ation)?|best|top|leading|strong choice|consider|suitable)\b|(?:أوصي|موصى|أفضل|أبرز|رائد|خيار مناسب)/iu;
  const negative =
    /(?:\b(?:not|never|cannot|can't|unable|insufficient|avoid)\b|لا\s|ليس|غير موصى|لا أوصي|لا انصح|لا أنصح)/iu.test(
      context,
    );
  const recommendationStatus: VisibilityAnalysis["recommendationStatus"] =
    !brandVisible
      ? "absent"
      : recommendationLanguage.test(context) && !negative
        ? "recommended"
        : position !== null
          ? "listed"
          : "mentioned";
  const competitors = unique([
    ...input.knownCompetitors.filter(
      (name) => countMentions(input.responseText!, [name]) > 0,
    ),
    ...listedEntities(input.responseText, input.brand),
  ]).filter(
    (name) =>
      !aliases.some(
        (alias) => name.toLocaleLowerCase() === alias.toLocaleLowerCase(),
      ),
  );
  const evidence: VisibilityEvidence[] = [];
  if (brandVisible)
    evidence.push({
      id: createId("evidence"),
      type: "brand_mention",
      entityName: input.brand,
      excerpt: context,
      position: null,
      sourceUrl: null,
      metadata: { mentionCount },
    });
  if (recommendationStatus === "recommended")
    evidence.push({
      id: createId("evidence"),
      type: "recommendation",
      entityName: input.brand,
      excerpt: context,
      position,
      sourceUrl: null,
      metadata: {},
    });
  if (ranked)
    evidence.push({
      id: createId("evidence"),
      type: "list_position",
      entityName: input.brand,
      excerpt: ranked.excerpt,
      position,
      sourceUrl: null,
      metadata: {},
    });
  for (const competitor of competitors) {
    const entry = rankedEntry(input.responseText, [competitor]);
    evidence.push({
      id: createId("evidence"),
      type: "competitor_mention",
      entityName: competitor,
      excerpt: entry?.excerpt ?? excerptAround(input.responseText, [competitor]),
      position: entry?.position ?? null,
      sourceUrl: null,
      metadata: {},
    });
  }
  for (const citation of input.citations)
    evidence.push({
      id: createId("evidence"),
      type: "citation",
      entityName: null,
      excerpt: citation.title || citation.url,
      position: null,
      sourceUrl: citation.url,
      metadata: {
        startIndex: citation.startIndex,
        endIndex: citation.endIndex,
      },
    });
  return {
    brandDetected: input.brand,
    brandVisible,
    mentionCount,
    recommendationStatus,
    recommendationPosition: position,
    competitorsMentioned: competitors,
    evidence,
  };
}

/** A completed search observation must contain substantive answer text. */
export function isObservedSearchRun(run: VisibilityEngineRun): boolean {
  return !run.error && Boolean(run.responseText?.trim()) && run.surfaceType === "api_with_search";
}

/** A response belongs to the planned question only when its full context matches. */
export function matchesMeasurementPrompt(run: VisibilityEngineRun, prompt: IntentPrompt): boolean {
  return run.promptId === prompt.id && run.intent === prompt.intent &&
    run.prompt === prompt.question && run.language === prompt.language && run.country === prompt.country;
}

/** Complete coverage requires exactly one observed response per configured model and prompt. */
export function hasCompleteMeasurementCoverage(
  models: string[],
  prompts: IntentPrompt[],
  runs: VisibilityEngineRun[],
): boolean {
  if (!models.length || !prompts.length || runs.length !== models.length * prompts.length)
    return false;
  const expected = new Map(
    models.flatMap((model) => prompts.map((prompt) => [JSON.stringify([model, prompt.id]), prompt] as const)),
  );
  if (expected.size !== runs.length) return false;
  for (const run of runs) {
    const key = JSON.stringify([run.model, run.promptId]);
    const prompt = expected.get(key);
    if (!prompt || !isObservedSearchRun(run) || !matchesMeasurementPrompt(run, prompt) ||
        !expected.delete(key)) return false;
  }
  return expected.size === 0;
}

export function aggregateActualVisibility(
  runs: VisibilityEngineRun[],
  promptCount: number,
): Omit<ActualVisibilityMeasurement, "engineRuns" | "prompts"> {
  const eligible = runs.filter(
    (run) => !["identity", "topic", "entity_resolution"].includes(run.intent),
  );
  const successful = eligible.filter(isObservedSearchRun);
  if (!eligible.length && runs.some(isObservedSearchRun))
    return { status: "partial", score: null, confidence: 0 };
  if (!successful.length)
    return {
      status: runs.some((run) => run.error?.code === "not_configured")
        ? "not_configured"
        : "failed",
      score: null,
      confidence: 0,
    };
  const mentionRate =
    successful.filter((run) => run.analysis.brandVisible).length /
    successful.length;
  // v1 reports an inspectable sample mention rate, not a calibrated recommendation probability.
  const expected = Math.max(
    eligible.length,
    promptCount -
      runs.filter((run) =>
        ["identity", "topic", "entity_resolution"].includes(run.intent),
      ).length,
  );
  return {
    status: successful.length === expected ? "measured" : "partial",
    score: Math.round(mentionRate * 100),
    confidence: Math.round((successful.length / Math.max(1, expected)) * 100),
  };
}

/** Score only unambiguous observations of the configured measurement slots. */
export function aggregatePlannedVisibility(
  models: string[],
  prompts: IntentPrompt[],
  runs: VisibilityEngineRun[],
): Omit<ActualVisibilityMeasurement, "engineRuns" | "prompts"> {
  const matched = models.flatMap((model) => prompts.flatMap((prompt) => {
    const slot = runs.filter((run) => run.model === model && run.promptId === prompt.id);
    return slot.length === 1 && matchesMeasurementPrompt(slot[0], prompt) ? slot : [];
  }));
  const expected = models.length * prompts.length;
  if (prompts.length && prompts.every((prompt) => prompt.intent === "topic")) {
    const successful = matched.filter(isObservedSearchRun).length;
    return {
      status: successful ? (hasCompleteMeasurementCoverage(models, prompts, runs) ? "measured" : "partial") : "failed",
      score: null,
      confidence: 0,
    };
  }
  const excluded = (intent: string) => ["identity", "topic", "entity_resolution"].includes(intent);
  // The denominator follows the plan, even when an excluded or eligible slot is missing.
  const expectedEligible = expected - models.length * prompts.filter((prompt) => excluded(prompt.intent)).length;
  const aggregate = aggregateActualVisibility(matched, expectedEligible + matched.filter((run) => excluded(run.intent)).length);
  if (aggregate.status === "measured" && !hasCompleteMeasurementCoverage(models, prompts, runs))
    aggregate.status = "partial";
  return aggregate;
}

export async function runActualVisibility(input: {
  adapter: EngineAdapter;
  context: DiscoveredSiteContext;
  prompts?: IntentPrompt[];
  aliases?: string[];
  useDomainAlias?: boolean;
}): Promise<ActualVisibilityMeasurement> {
  const prompts = input.prompts || generateIntentPrompts(input.context);
  const engineRuns: VisibilityEngineRun[] = [];
  for (const prompt of prompts) {
    let response: EngineResponse;
    const started = Date.now();
    try {
      response = await input.adapter.run({
        prompt: prompt.question,
        language: prompt.language,
        country: prompt.country,
        useSearch: true,
      });
      response = {
        ...response,
        responseText: response.responseText
          ? sanitizeProviderAnswer(response.responseText, {
              decodeEntities: true,
            }) || null
          : null,
      };
    } catch (error) {
      response = {
        provider: input.adapter.provider,
        model: input.adapter.model,
        surfaceType: "api_with_search",
        responseText: null,
        sources: [],
        citations: [],
        usage: {
          inputTokens: null,
          cachedInputTokens: null,
          outputTokens: null,
          totalTokens: null,
        },
        estimatedCostMicros: null,
        durationMs: Date.now() - started,
        retryCount: 0,
        providerRunId: null,
        timestamp: new Date().toISOString(),
        error: {
          code: "adapter_error",
          message:
            error instanceof Error
              ? error.message.slice(0, 500)
              : "The engine adapter failed.",
          status: null,
          retryable: false,
        },
      };
    }
    const analysis = analyzeVisibilityResponse({
      responseText: response.responseText,
      brand: input.context.brand.value,
      sourceUrl: input.useDomainAlias === false ? "" : input.context.sourceUrl,
      knownCompetitors: input.context.competitors.value,
      citations: response.citations,
      aliases: input.aliases,
    });
    if (["identity", "topic", "entity_resolution"].includes(prompt.intent)) {
      analysis.recommendationStatus = "unavailable";
      analysis.recommendationPosition = null;
      analysis.evidence = analysis.evidence.filter(
        (item) =>
          item.type !== "recommendation" && item.type !== "list_position",
      );
    }
    engineRuns.push({
      id: createId("run"),
      provider: response.provider,
      model: response.model,
      surfaceType: response.surfaceType,
      promptId: prompt.id,
      intent: prompt.intent,
      prompt: prompt.question,
      language: prompt.language,
      country: prompt.country,
      responseText: response.responseText,
      sources: response.sources,
      citations: response.citations,
      analysis,
      usage: response.usage,
      estimatedCostMicros: response.estimatedCostMicros,
      durationMs: response.durationMs,
      error: response.error,
      retryCount: response.retryCount,
      timestamp: response.timestamp,
      providerRunId: response.providerRunId,
      finishReason: response.finishReason ?? null,
    });
  }
  return { ...aggregatePlannedVisibility([input.adapter.model], prompts, engineRuns), engineRuns, prompts };
}
