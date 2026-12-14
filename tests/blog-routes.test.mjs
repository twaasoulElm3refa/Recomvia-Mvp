import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

function source(path) {
  return readFileSync(path, "utf8");
}

test("Arabic blog routes have server metadata and reciprocal canonical-language links", () => {
  const englishBlog = source("app/blog/page.tsx");
  const arabicBlog = source("app/ar/blog/page.tsx");
  const englishArticle = source("app/blog/[slug]/page.tsx");
  const arabicArticle = source("app/ar/blog/[slug]/page.tsx");
  assert.match(englishBlog, /languages:\s*\{\s*"en":/);
  assert.match(englishBlog, /"ar":/);
  assert.match(arabicBlog, /initialLocale="ar"/);
  assert.match(arabicBlog, /canonical:\s*`\$\{SITE_URL\}\/ar\/blog`/);
  assert.match(arabicBlog, /"en":\s*`\$\{SITE_URL\}\/blog`/);
  assert.match(englishArticle, /"ar":\s*`\$\{SITE_URL\}\/ar\/blog\/\$\{article.slug\}`/);
  assert.match(arabicArticle, /getLocalizedArticle\(slug, "ar"\)/);
  assert.match(arabicArticle, /initialLocale="ar"/);
  assert.match(arabicArticle, /generateStaticParams/);
});

test("blog language links follow the requested locale, not just localStorage", () => {
  const shell = source("app/components/public-shell.tsx");
  const blog = source("app/blog/blog-content.tsx");
  const article = source("app/blog/[slug]/article-content.tsx");
  const home = source("app/scan-experience.tsx");
  assert.match(shell, /pageDisplayLocale\(window.location.pathname,\s*readStoredSiteLocale\("en"\)\)/);
  assert.match(shell, /initialLocale/);
  assert.match(shell, /router.push/);
  assert.match(blog, /const blogRoot = locale === "ar"/);
  assert.match(article, /const blogRoot = locale === "ar"/);
  assert.match(home, /const blogRoot = rtl \? "\/ar\/blog" : "\/blog"/);
});

test("sitemap includes a matching English and Arabic path for every blog article", () => {
  const script = ts.transpileModule(source("app/sitemap.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mockedArticles = [
    { slug: "guide-one", modified: "2026-09-13" },
    { slug: "guide-two", modified: "2026-09-14" },
  ];
  const loadedModule = { exports: {} };
  new Function("require", "module", "exports", script)((specifier) => {
    if (specifier === "@/lib/articles") return { SITE_URL: "https://recomvia.test", articles: mockedArticles };
    throw new Error("Unexpected dependency: " + specifier);
  }, loadedModule, loadedModule.exports);
  const urls = loadedModule.exports.default().map((entry) => entry.url);
  assert.ok(urls.includes("https://recomvia.test/blog"));
  assert.ok(urls.includes("https://recomvia.test/ar/blog"));
  for (const article of mockedArticles) {
    assert.ok(urls.includes(`https://recomvia.test/blog/${article.slug}`));
    assert.ok(urls.includes(`https://recomvia.test/ar/blog/${article.slug}`));
  }
  assert.equal(new Set(urls).size, urls.length);
});

test("every public Arabic page has its own route and reciprocal metadata", () => {
  const pages = ["", "pricing", "blog", "contact", "faq", "methodology", "privacy", "terms", "billing-policy"];
  for (const page of pages) {
    const arabic = source(`app/ar/${page ? page + "/" : ""}page.tsx`);
    assert.match(arabic, /canonical:/, page);
    assert.match(arabic, /languages:/, page);
    assert.match(arabic, /"ar":/, page);
    assert.match(arabic, /"en":/, page);
  }
  // Assert actual generated sitemap entries, not a particular source-code representation.
  const script = ts.transpileModule(source("app/sitemap.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  new Function("require", "module", "exports", script)((specifier) => {
    if (specifier === "@/lib/articles") return { SITE_URL: "https://recomvia.test", articles: [] };
    throw new Error("Unexpected dependency: " + specifier);
  }, loadedModule, loadedModule.exports);
  const sitemapUrls = new Set(loadedModule.exports.default().map((entry) => entry.url));
  for (const page of pages) {
    assert.ok(sitemapUrls.has(`https://recomvia.test/ar${page ? `/${page}` : ""}`), page);
  }
  assert.match(source("app/page.tsx"), /languages:/);
  assert.match(source("app/faq/page.tsx"), /FaqPageContent/);
});

test("blog navigation and breadcrumb links preserve canonical locale and identify each guide", () => {
  const base = "https://recomvia.test";
  const element = (type, props) => ({ type, props });
  const stub = () => null;
  const Link = () => null;
  const PublicShell = () => null;
  const articles = Array.from({ length: 8 }, (_, index) => ({
    slug: "guide-" + index, category: "Technical", title: "Guide " + index,
    seoTitle: "Guide " + index, description: "Description", excerpt: "Excerpt",
    readingTime: "5 min", published: "2026-09-13", modified: "2026-09-13",
    keywords: [], directAnswer: "Answer", keyPoints: [], sections: [], faqs: [], sources: [],
  }));
  const localized = (locale) => articles.map((article, index) => ({
    ...article, title: locale === "ar" ? "الدليل " + index : article.title,
  }));
  const dependencies = {
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: Symbol.for("react.fragment") },
    "lucide-react": Object.fromEntries(["ArrowLeft", "ArrowRight", "BookOpen", "CalendarDays", "Check", "Clock3", "ExternalLink", "Radar", "RefreshCw"].map((name) => [name, stub])),
    "@/app/components/navigation-link": { NavigationLink: Link },
    "@/app/components/public-shell": { PublicShell },
    "@/app/components/app-shell": { StatusPill: stub },
    "@/components/ui/card": { Card: stub, CardContent: stub },
    "@/lib/articles": { SITE_URL: base, articles },
    "@/lib/articles-ar": { getLocalizedArticles: localized, getLocalizedArticle: (slug, locale) => localized(locale).find((article) => article.slug === slug) },
  };
  function load(path) {
    const js = ts.transpileModule(source(path), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    const mod = { exports: {} };
    new Function("require", "module", "exports", js)((name) => {
      if (Object.hasOwn(dependencies, name)) return dependencies[name];
      throw new Error("Unexpected dependency: " + name);
    }, mod, mod.exports);
    return mod.exports;
  }
  function nodes(node) {
    if (Array.isArray(node)) return node.flatMap(nodes);
    if (!node || typeof node !== "object" || !node.props) return [];
    return [node, ...nodes(node.props.children)];
  }
  const { BlogContent } = load("app/blog/blog-content.tsx");
  const { ArticleContent } = load("app/blog/[slug]/article-content.tsx");
  for (const locale of ["en", "ar"]) {
    const prefix = locale === "ar" ? "/ar" : "";
    const root = prefix + "/blog";
    const home = prefix || "/";
    const guides = localized(locale);
    const listNodes = nodes(BlogContent({ initialLocale: locale }).props.children(locale));
    const links = listNodes.filter((node) => node.type === Link).map((node) => node.props);
    assert.deepEqual(links.map((link) => link.href), [...guides.map((guide) => root + "/" + guide.slug), home]);
    for (const guide of guides.slice(1)) {
      const link = links.find((item) => item.href === root + "/" + guide.slug);
      assert.equal(link["aria-label"], (locale === "ar" ? "اقرأ: " : "Read: ") + guide.title);
    }
    const articleNodes = nodes(ArticleContent({ slug: "guide-0", initialLocale: locale }).props.children(locale));
    const schema = JSON.parse(articleNodes.find((node) => node.type === "script").props.dangerouslySetInnerHTML.__html);
    const breadcrumbs = schema.find((item) => item["@type"] === "BreadcrumbList");
    assert.deepEqual(breadcrumbs.itemListElement.map((item) => item.item), [base + prefix, base + root, base + root + "/guide-0"]);
    const relatedLinks = articleNodes.filter((node) => node.type === Link && node.props.href.startsWith(root + "/")).map((node) => node.props);
    assert.equal(relatedLinks.length, 3);
    for (const [link, index] of relatedLinks.map((link, index) => [link, [1, 4, 7][index]])) {
      assert.equal(link.href, root + "/" + guides[index].slug);
      assert.equal(link["aria-label"], (locale === "ar" ? "اقرأ الدليل: " : "Read guide: ") + guides[index].title);
    }
  }
});
