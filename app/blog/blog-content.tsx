"use client";

import { NavigationLink as Link } from "@/app/components/navigation-link";
import { ArrowRight, BookOpen, CalendarDays, Clock3, Radar } from "lucide-react";
import { PublicShell, type LocalizedMetadata } from "@/app/components/public-shell";
import { StatusPill } from "@/app/components/app-shell";
import { Card, CardContent } from "@/components/ui/card";
import { SITE_URL, type Article } from "@/lib/articles";
import { getLocalizedArticles } from "@/lib/articles-ar";
import type { SiteLocale } from "@/lib/site-locale";

const pageMetadata: LocalizedMetadata = {
  en: { title: "AI Visibility Research & Guides | Recomvia", description: "Evidence-led guides to AI visibility optimization, AEO, GEO, technical discovery, content extractability, entity clarity, citations, and measurement." },
  ar: { title: "أبحاث وأدلة AI Visibility | Recomvia", description: "أدلة قائمة على الأدلة لتحسين AI Visibility وAEO وGEO والاكتشاف التقني وقابلية استخراج المحتوى ووضوح الكيان والاستشهادات والقياس." },
};

const copy = {
  en: { research: "Recomvia Research", title: <>AI visibility,<br /><span className="gradient-text">without the myths.</span></>, intro: "Original, practical guidance for teams that need to understand how AI systems discover, describe, cite, and recommend brands.", guides: "in-depth guides", evidence: "Evidence-first methodology", reviewed: "Reviewed September 2026", featured: "Featured guide", readGuide: "Read the guide", library: "Knowledge library", libraryTitle: "Built to answer real questions.", libraryIntro: "Every guide includes a direct answer, implementation detail, limitations, FAQs, source links, and related reading.", date: "Sep 13, 2026", read: "Read", ctaTitle: "Measure your own AI visibility.", ctaIntro: "Turn the concepts in these guides into a prioritized, evidence-linked report.", cta: "Run a free score" },
  ar: { research: "أبحاث Recomvia", title: <>AI Visibility،<br /><span className="gradient-text">من دون خرافات.</span></>, intro: "إرشادات أصلية وعملية للفرق التي تحتاج إلى فهم كيفية اكتشاف أنظمة الذكاء الاصطناعي للعلامات ووصفها والاستشهاد بها والتوصية بها.", guides: "دليلًا متعمقًا", evidence: "منهجية تبدأ بالأدلة", reviewed: "رُوجع في سبتمبر 2026", featured: "الدليل المميز", readGuide: "اقرأ الدليل", library: "مكتبة المعرفة", libraryTitle: "مصممة للإجابة عن أسئلة حقيقية.", libraryIntro: "يتضمن كل دليل إجابة مباشرة وتفاصيل تنفيذ وقيودًا وأسئلة شائعة وروابط مصادر وقراءات ذات صلة.", date: "13 سبتمبر 2026", read: "اقرأ", ctaTitle: "قِس AI Visibility لعلامتك.", ctaIntro: "حوّل مفاهيم هذه الأدلة إلى تقرير مرتب بحسب الأولوية ومرتبط بالأدلة.", cta: "ابدأ الفحص المجاني" },
} as const;

const categoryLabels: Record<SiteLocale, Record<Article["category"], string>> = {
  en: { Strategy: "Strategy", Measurement: "Measurement", Technical: "Technical", Content: "Content", Authority: "Authority", International: "International" },
  ar: { Strategy: "الاستراتيجية", Measurement: "القياس", Technical: "تقني", Content: "المحتوى", Authority: "السلطة", International: "دولي" },
};

function categoryTone(category: Article["category"]) { return category === "Technical" ? "info" : category === "Authority" ? "warn" : "good"; }

export function BlogContent({ initialLocale = "en" }: { initialLocale?: SiteLocale }) {
  return <PublicShell pageMetadata={pageMetadata} initialLocale={initialLocale}>{locale => {
    const t = copy[locale];
    const localizedArticles = getLocalizedArticles(locale);
    const blogRoot = locale === "ar" ? "/ar/blog" : "/blog";
    const [featured, ...rest] = localizedArticles;
    const collectionSchema = { "@context": "https://schema.org", "@type": "CollectionPage", name: locale === "ar" ? "أبحاث Recomvia في AI Visibility" : "Recomvia AI Visibility Research", description: pageMetadata[locale].description, url: `${SITE_URL}${blogRoot}`, inLanguage: locale, mainEntity: { "@type": "ItemList", itemListElement: localizedArticles.map((article, index) => ({ "@type": "ListItem", position: index + 1, url: `${SITE_URL}${blogRoot}/${article.slug}`, name: article.title })) } };
    return <main>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(collectionSchema).replace(/</g, "\\u003c") }} />
      <section className="relative overflow-hidden border-b border-slate-200"><div className="signal-grid absolute inset-0" /><div className="relative mx-auto max-w-[1240px] px-5 py-16 sm:px-8 sm:py-24"><div className="grid gap-10 lg:grid-cols-[.78fr_1.22fr] lg:items-end"><div><p className="flex items-center gap-2 text-sm font-bold uppercase tracking-[.16em] text-blue-600"><Radar className="size-4" />{t.research}</p><h1 className="mt-4 text-4xl font-extrabold tracking-[-.05em] sm:text-6xl">{t.title}</h1><p className="mt-6 max-w-xl text-lg leading-8 text-slate-600">{t.intro}</p><div className="mt-7 flex flex-wrap gap-3 text-sm font-semibold text-slate-500"><span>{localizedArticles.length} {t.guides}</span><span>•</span><span>{t.evidence}</span><span>•</span><span>{t.reviewed}</span></div></div>
        <Link href={`${blogRoot}/${featured.slug}`} className="group rounded-[28px] border border-blue-200 bg-[#07111f] p-7 text-white shadow-[0_28px_70px_rgba(7,17,31,.15)] transition hover:-translate-y-1 sm:p-9"><div className="flex items-center justify-between"><StatusPill tone="info">{t.featured}</StatusPill><BookOpen className="size-5 text-cyan-300" /></div><p className="mt-10 text-sm font-bold text-cyan-300">{categoryLabels[locale][featured.category]}</p><h2 className="mt-3 text-2xl font-extrabold leading-tight tracking-[-.025em] sm:text-3xl">{featured.title}</h2><p className="mt-4 leading-7 text-slate-300">{featured.excerpt}</p><div className="mt-7 flex items-center justify-between border-t border-white/10 pt-5 text-sm"><span className="text-slate-400">{featured.readingTime}</span><span className="flex items-center gap-2 font-bold">{t.readGuide}<ArrowRight className="size-4 transition group-hover:translate-x-1 rtl:rotate-180 rtl:group-hover:-translate-x-1" /></span></div></Link></div></div></section>
      <section className="mx-auto max-w-[1240px] px-5 py-20 sm:px-8"><div className="mb-9 flex flex-col justify-between gap-3 sm:flex-row sm:items-end"><div><p className="text-sm font-bold uppercase tracking-[.14em] text-blue-600">{t.library}</p><h2 className="mt-2 text-3xl font-extrabold tracking-tight">{t.libraryTitle}</h2></div><p className="max-w-md text-sm leading-6 text-slate-500">{t.libraryIntro}</p></div><div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">{rest.map(article => <Card key={article.slug} className="group rounded-[22px] border-slate-200 py-0 shadow-none transition hover:-translate-y-1 hover:border-blue-200 hover:shadow-xl"><CardContent className="flex h-full flex-col p-6"><div className="flex items-center justify-between gap-3"><StatusPill tone={categoryTone(article.category)}>{categoryLabels[locale][article.category]}</StatusPill><span className="flex items-center gap-1.5 text-xs text-slate-400"><Clock3 className="size-3.5" />{article.readingTime}</span></div><h3 className="mt-7 text-xl font-extrabold leading-7 tracking-[-.02em]">{article.title}</h3><p className="mt-3 flex-1 text-sm leading-6 text-slate-600">{article.excerpt}</p><div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-5"><span className="flex items-center gap-1.5 text-xs text-slate-400"><CalendarDays className="size-3.5" />{t.date}</span><Link href={`${blogRoot}/${article.slug}`} aria-label={`${t.read}: ${article.title}`} className="flex items-center gap-2 text-sm font-bold text-blue-700">{t.read}<ArrowRight className="size-4 transition group-hover:translate-x-1 rtl:rotate-180 rtl:group-hover:-translate-x-1" /></Link></div></CardContent></Card>)}</div></section>
      <section className="border-t border-slate-200 bg-white"><div className="mx-auto flex max-w-[1240px] flex-col gap-5 px-5 py-12 sm:flex-row sm:items-center sm:justify-between sm:px-8"><div><h2 className="text-2xl font-extrabold">{t.ctaTitle}</h2><p className="mt-2 text-sm text-slate-600">{t.ctaIntro}</p></div><Link href={locale === "ar" ? "/ar" : "/"} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 text-sm font-bold text-white">{t.cta}<ArrowRight className="size-4 rtl:rotate-180" /></Link></div></section>
    </main>;
  }}</PublicShell>;
}
