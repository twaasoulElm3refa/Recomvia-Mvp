import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const source = (path) => readFileSync(resolve(path), "utf8");
let locale = "en";
const wrap = ({ children }) => React.createElement(React.Fragment, null, children);
const Link = ({ href, children }) => React.createElement("a", { href }, children);
const Button = ({ asChild, children, disabled }) => asChild ? children : React.createElement("button", { disabled }, children);
const icons = new Proxy({}, { get: () => () => null });
function load(path, mocks = {}) {
  const js = ts.transpileModule(source(path), { fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const loadedModule = { exports: {} };
  new Function("require", "module", "exports", js)((id) => mocks[id] ?? require(id), loadedModule, loadedModule.exports);
  return loadedModule.exports;
}
const plans = load("lib/plans.ts");
const mocks = {
  "lucide-react": icons,
  "@/lib/plans": plans,
  "@/lib/site-locale": load("lib/site-locale.ts"),
  "@/app/components/navigation-link": { NavigationLink: Link },
  "@/app/components/public-shell": { PublicShell: ({ children }) => children(locale) },
  "@/components/ui/button": { Button },
  "@/components/ui/dialog": Object.fromEntries(["Dialog", "DialogClose", "DialogContent", "DialogDescription", "DialogHeader", "DialogTitle", "DialogTrigger"].map((key) => [key, wrap])),
  "@/components/ui/tabs": Object.fromEntries(["Tabs", "TabsContent", "TabsList", "TabsTrigger"].map((key) => [key, wrap])),
};
const { PricingContent } = load("app/pricing/pricing-content.tsx", mocks);
const { PlansPreviewDialog } = load("app/components/plans-preview-dialog.tsx", mocks);
for (const lang of ["en", "ar"]) {
  for (const enabled of [false, true]) {
    test(`${lang}: marketing plans with payments ${enabled ? "enabled" : "disabled"}`, () => {
      locale = lang;
      for (const component of [PricingContent, PlansPreviewDialog]) {
        const html = renderToStaticMarkup(React.createElement(component, { paymentsEnabled: enabled, locale: lang }));
        if (!enabled) {
          assert.equal((html.match(/<button disabled=""/g) || []).length, 4);
          assert.ok(html.includes(`href="${lang === "ar" ? "/ar" : "/"}"`));
          assert.doesNotMatch(html, /href="\/subscriptions\?/);
          assert.ok(html.includes(lang === "ar" ? "الدفع الإلكتروني غير متاح مؤقتًا." : "Online payments are temporarily unavailable."));
        } else {
          assert.doesNotMatch(html, /<button disabled=""/);
          for (const plan of ["essential", "growth", "pro"]) assert.ok(html.includes(`/subscriptions?plan=${plan}`));
          assert.ok(html.includes(`href="${lang === "ar" ? "/ar" : "/"}"`));
          assert.doesNotMatch(html, /Online payments are temporarily unavailable\.|الدفع الإلكتروني غير متاح مؤقتًا\./);
        }
      }
    });
  }
}
test("plan preview preserves canonical locale and keyboard direction without changing checkout gates", () => {
  const Tabs = mocks["@/components/ui/tabs"].Tabs;
  for (const [language, direction, home] of [["ar", "rtl", "/ar"], ["en", "ltr", "/"]]) {
    for (const enabled of [false, true]) {
      const tree = PlansPreviewDialog({ locale: language, paymentsEnabled: enabled, scanId: "scan-123" });
      // The wrapper forwards dir to the underlying Radix Tabs Root, which
      // uses it for arrow-key navigation independently of inherited CSS.
      const tabs = findAssistantElement(tree, (node) => node.type === Tabs && node.props.defaultValue === "free");
      assert.ok(tabs);
      assert.equal(tabs.props.dir, direction);
      const html = renderToStaticMarkup(tree);
      assert.ok(html.includes(`href="${home}"`));
      assert.ok(!html.includes(`href="${home === "/" ? "/ar" : "/"}"`));
      if (enabled) {
        assert.ok(html.includes("/subscriptions?flow=starter&amp;scan=scan-123#starter"));
        for (const plan of ["essential", "growth", "pro"]) assert.ok(html.includes(`/subscriptions?plan=${plan}`));
      } else {
        assert.doesNotMatch(html, /href="\/subscriptions/);
        assert.equal((html.match(/<button disabled=""/g) || []).length, 4);
      }
    }
  }
});

test("workspace navigation and public report labels are accurate", () => {
  const shell = source("app/components/app-shell.tsx");
  assert.doesNotMatch(shell, /Private beta|engine activation|نسخة تجريبية خاصة/);
  assert.match(shell, /href: "\/subscriptions",\s*label: "Subscriptions & billing"/);
  for (const path of ["app/components/public-shell.tsx", "app/scan-experience.tsx"]) {
    const text = source(path);
    assert.doesNotMatch(text, /Sample report|نموذج التقرير/);
    assert.match(text, /signedIn && <Link href="\/report"/);
    assert.match(text, /My reports/);
    assert.match(text, /\/dashboard/);
    assert.match(text, /\/auth\/start/);
  }
});

test("workspace navigation preserves canonical public locale and private active routes", () => {
  let language = "en";
  let pathname = "/dashboard";
  const { AppShell } = load("app/components/app-shell.tsx", {
    ...mocks,
    "next/navigation": { usePathname: () => pathname },
    "@/hooks/use-site-locale": { useSiteLocale: () => language },
    "@/app/components/navigation-link": { NavigationLink: (props) => React.createElement("a", props) },
    "@/app/scan-experience": { BrandMark: () => null },
    "@/app/components/knowledge-assistant": { KnowledgeAssistant: () => null },
    "@/components/ui/dropdown-menu": Object.fromEntries(["DropdownMenu", "DropdownMenuContent", "DropdownMenuItem", "DropdownMenuTrigger"].map((key) => [key, wrap])),
    "@/components/ui/sheet": Object.fromEntries(["Sheet", "SheetContent", "SheetDescription", "SheetHeader", "SheetTitle", "SheetTrigger"].map((key) => [key, wrap])),
  });
  for (language of ["ar", "en"]) {
    for (pathname of ["/dashboard", "/report", "/fix-center", "/subscriptions"]) {
      const html = renderToStaticMarkup(React.createElement(AppShell, { title: "Workspace", description: "Test" }));
      const prefix = language === "ar" ? "/ar" : "";
      for (const route of ["/blog", "/faq", "/methodology", "/contact"]) {
        assert.ok(html.includes(`href="${prefix}${route}"`));
        assert.ok(!html.includes(`href="${language === "ar" ? "" : "/ar"}${route}"`));
      }
      assert.ok(html.includes(`href="${prefix || "/"}"`));
      assert.ok(!html.includes(`href="${prefix ? "/" : "/ar"}"`));
      for (const route of ["/dashboard", "/report", "/fix-center", "/subscriptions"]) {
        assert.ok(html.includes(`href="${route}"`));
        assert.ok(!html.includes(`href="/ar${route}"`));
        assert.equal(html.includes(`href="${route}" aria-current="page"`), route === pathname);
      }
      assert.ok(html.includes(`aria-label="${language === "ar" ? "مساحة العمل" : "Workspace"}"`));
    }
  }
});

test("workspace mobile menu exposes a localized name, description and portal direction", () => {
  let language = "en";
  const sheet = Object.fromEntries(
    ["Sheet", "SheetContent", "SheetDescription", "SheetHeader", "SheetTitle", "SheetTrigger"].map((key) => [key, (props) => wrap(props)]),
  );
  const { AppShell } = load("app/components/app-shell.tsx", {
    ...mocks,
    "next/navigation": { usePathname: () => "/dashboard" },
    "@/hooks/use-site-locale": { useSiteLocale: () => language },
    "@/app/scan-experience": { BrandMark: () => null },
    "@/app/components/knowledge-assistant": { KnowledgeAssistant: () => null },
    "@/components/ui/dropdown-menu": Object.fromEntries(["DropdownMenu", "DropdownMenuContent", "DropdownMenuItem", "DropdownMenuTrigger"].map((key) => [key, wrap])),
    "@/components/ui/sheet": sheet,
  });
  for (const [lang, dir, side, open, close, title, description] of [
    ["en", "ltr", "left", "Open workspace menu", "Close menu", "Workspace navigation", "Navigate between workspace and help pages."],
    ["ar", "rtl", "right", "فتح قائمة مساحة العمل", "إغلاق القائمة", "قائمة مساحة العمل", "انتقل بين صفحات مساحة العمل والمساعدة."],
  ]) {
    language = lang;
    const tree = AppShell({ title: "Workspace", description: "Test" });
    const trigger = findAssistantElement(tree, (node) => node.type === sheet.SheetTrigger);
    assert.equal(trigger.props.children.props["aria-label"], open);
    assert.equal(trigger.props.children.props.children.props["aria-hidden"], "true");
    const content = findAssistantElement(tree, (node) => node.type === sheet.SheetContent);
    assert.equal(content.props.lang, lang);
    assert.equal(content.props.dir, dir);
    assert.equal(content.props.side, side);
    assert.equal(content.props.closeLabel, close);
    assert.match(content.props.className, /\boverflow-y-auto\b/);
    assert.match(content.props.className, /\bmax-w-full\b/);
    assert.equal(findAssistantElement(content, (node) => node.type === sheet.SheetTitle).props.children, title);
    assert.equal(findAssistantElement(content, (node) => node.type === sheet.SheetDescription).props.children, description);
  }
});

test("workspace account menu retains locale across its portal and preserves sign-out navigation", () => {
  let language = "en";
  const dropdown = Object.fromEntries(
    ["DropdownMenu", "DropdownMenuContent", "DropdownMenuItem", "DropdownMenuTrigger"].map((key) => [key, (props) => wrap(props)]),
  );
  const { AppShell } = load("app/components/app-shell.tsx", {
    ...mocks,
    "next/navigation": { usePathname: () => "/dashboard" },
    "@/hooks/use-site-locale": { useSiteLocale: () => language },
    "@/app/scan-experience": { BrandMark: () => null },
    "@/app/components/knowledge-assistant": { KnowledgeAssistant: () => null },
    "@/components/ui/dropdown-menu": dropdown,
    "@/components/ui/sheet": Object.fromEntries(["Sheet", "SheetContent", "SheetDescription", "SheetHeader", "SheetTitle", "SheetTrigger"].map((key) => [key, wrap])),
  });
  for (const [lang, dir, label, signOut] of [
    ["en", "ltr", "Open account menu", "Sign out"],
    ["ar", "rtl", "فتح قائمة الحساب", "تسجيل الخروج"],
  ]) {
    language = lang;
    const tree = AppShell({ title: "Workspace", description: "Test" });
    const root = findAssistantElement(tree, (node) => node.type === dropdown.DropdownMenu);
    assert.equal(root.props.dir, dir);
    const trigger = findAssistantElement(root, (node) => node.type === dropdown.DropdownMenuTrigger);
    assert.equal(trigger.props.children.props["aria-label"], label);
    assert.equal(trigger.props.children.props.children[1].props["aria-hidden"], "true");
    const content = findAssistantElement(root, (node) => node.type === dropdown.DropdownMenuContent);
    // Radix supplies the portal direction from the root; Content does not accept dir.
    assert.equal(content.props.dir, undefined);
    assert.equal(content.props.lang, lang);
    assert.equal(content.props.align, "end");
    const item = findAssistantElement(content, (node) => node.type === dropdown.DropdownMenuItem);
    assert.equal(item.props.asChild, true);
    assert.equal(item.props.children.type, "a");
    assert.equal(item.props.children.props.href, "/auth/signout");
    assert.equal(item.props.children.props.children[0].props["aria-hidden"], "true");
    assert.equal(item.props.children.props.children[1], signOut);
  }
});

test("Fix Center shows report-owned evidence, not fabricated brands or credit prices", () => {
  const page = source("app/fix-center/page.tsx");
  const ui = source("app/fix-center/fix-center-experience.tsx");
  assert.match(page, /getLatestWebsiteReportForUser/);
  assert.match(page, /canViewFullReport/);
  assert.match(page, /finding.status !== "pass"/);
  assert.match(ui, /selected.evidence/);
  assert.match(ui, /applicationEnabled: false/);
  assert.doesNotMatch(ui, /Acme|provisional credits|Illustrative confidence|const issues:/);
  const report = source("app/report/report-content.tsx");
  assert.match(report, /canUseFixCredits && report\.entitlement\.canViewFullReport/);
  assert.match(report, /\/fix-center\?scan=/);
});


test("report offers Fix Center only for completed eligible saved website audits", () => {
  const reportMocks = {
    ...mocks,
    "./analysis-insights-view": { AnalysisInsightsView: () => null },
    "@/app/components/app-shell": { AppShell: wrap, StatusPill: wrap },
    "@/app/components/safe-markdown": { SafeMarkdown: () => null },
    "@/hooks/use-site-locale": { useSiteLocale: () => locale },
    "@/lib/analysis-target": { safeSourceUrl: () => null },
    "@/lib/answer-text": { normalizeDisplayText: (value) => value },
    "@/lib/report-copy": { REPORT_PAYWALL_COPY: {} },
    "@/lib/report-print": { printReportHref: () => "/report/print" },
  };
  const { ReportContent } = load("app/report/report-content.tsx", reportMocks);
  const scan = {
    id: "scan-1", displayName: "Example", status: "completed", siteId: "site-1",
    readinessScore: 0, issueCount: 2, criticalCount: 1, engineRunCount: 0,
    engineRuns: [], findings: [], categoryScores: {}, methodologyVersion: "entity-v1",
    language: "en", country: "US",
  };
  const entitlement = { canViewStarterReport: true, canViewFullReport: true,
    canUseFixCredits: true, reportLevel: "full" };
  const render = (scanChanges = {}, entitlementChanges = {}) =>
    renderToStaticMarkup(React.createElement(ReportContent, {
      displayName: "Tester",
      report: { scan: { ...scan, ...scanChanges }, entitlement: { ...entitlement, ...entitlementChanges } },
    }));
  for (const language of ["en", "ar"]) {
    locale = language;
    for (const changes of [{ siteId: null }, { siteId: "" }, { status: "failed" },
      { status: "awaiting_identity" }, { readinessScore: null }, { issueCount: 0 }]) {
      assert.doesNotMatch(render(changes), /href="\/fix-center\?/);
    }
    for (const changes of [{ canUseFixCredits: false }, { canViewFullReport: false, reportLevel: "starter" }]) {
      assert.doesNotMatch(render({}, changes), /href="\/fix-center\?/);
    }
    assert.match(render(), /href="\/fix-center\?scan=scan-1"/, "zero readiness is still a valid audit score");
    let active = "summary";
    const interactive = load("app/report/report-content.tsx", {
      ...reportMocks, react: { ...React, useState: () => [active, (value) => { active = value; }] },
    }).ReportContent;
    for (const kind of ["website", "topic"]) {
      active = "summary";
      const renderTabs = () => {
        const tree = interactive({ displayName: "Tester", report: { scan: { ...scan, target: { kind } }, entitlement } });
        const list = findAssistantElement(tree, (node) => node.props.role === "tablist");
        assert.equal(list.props.dir, language === "ar" ? "rtl" : "ltr");
        return React.Children.toArray(list.props.children);
      };
      const ids = kind === "topic" ? ["summary", "answers", "technical"] : ["summary", "identity", "answers", "technical"];
      const check = () => {
        const tabs = renderTabs();
        assert.deepEqual(tabs.map((tab) => tab.props.id), ids.map((id) => "tab-" + id));
        assert.deepEqual(tabs.filter((tab) => tab.props.tabIndex === 0).map((tab) => tab.props.id), ["tab-" + active]);
        assert.deepEqual(tabs.filter((tab) => tab.props["aria-selected"]).map((tab) => tab.props.id), ["tab-" + active]);
        return tabs;
      };
      const press = (key, expected, modifiers = {}, handled = true) => {
        const tabs = check();
        const current = tabs.find((tab) => tab.props.id === "tab-" + active);
        let prevented = false, focused = null;
        const buttons = ids.map((id) => ({ focus: () => { focused = id; } }));
        current.props.onKeyDown({ key, ...modifiers, preventDefault: () => { prevented = true; },
          currentTarget: { parentElement: { querySelectorAll: () => buttons } } });
        assert.equal(prevented, handled);
        assert.equal(focused, handled ? expected : null);
        assert.equal(active, expected);
        check();
      };
      const forward = language === "ar" ? "ArrowLeft" : "ArrowRight";
      const back = language === "ar" ? "ArrowRight" : "ArrowLeft";
      press(forward, ids[1]);
      press(back, "summary");
      press(back, "technical");
      press(forward, "summary");
      press("End", "technical");
      press("Home", "summary");
      press(forward, "summary", { ctrlKey: true }, false);
      press("Tab", "summary", {}, false);
    }
    active = "summary";
    const reportWithInsights = { scan: { ...scan, insights: {} }, entitlement };
    const renderPlan = (report = reportWithInsights) => interactive({ displayName: "Tester", report });
    const label = language === "ar" ? "عرض خطة التحسين والمقارنات المستندة إلى الأدلة" : "View the evidence-based action plan and comparisons";
    const findPlan = (tree) => findAssistantElement(tree, (node) => node.props.children === label && typeof node.props.onClick === "function");
    let tree = renderPlan();
    const panel = findAssistantElement(tree, (node) => node.props.role === "tabpanel");
    assert.equal(panel.props.tabIndex, 0, "keyboard users can reach static panel content");
    assert.equal(panel.props.id, "panel-summary");
    let focused = null;
    const action = findPlan(tree);
    assert.ok(action);
    action.props.onClick({ currentTarget: { ownerDocument: { getElementById: (id) => ({ focus: () => { focused = id; } }) } } });
    assert.equal(active, "insights");
    assert.equal(focused, "tab-insights", "focus survives removal of the summary action");
    tree = renderPlan();
    const selected = findAssistantElement(tree, (node) => node.props.id === "tab-insights");
    assert.equal(selected.props["aria-selected"], true);
    assert.equal(selected.props.tabIndex, 0);
    const insightsPanel = findAssistantElement(tree, (node) => node.props.role === "tabpanel");
    assert.equal(insightsPanel.props.id, "panel-insights");
    assert.equal(insightsPanel.props["aria-labelledby"], "tab-insights");
    assert.equal(insightsPanel.props.tabIndex, 0);
    assert.equal(findPlan(tree), undefined);
    active = "summary";
    for (const unavailable of [
      { scan, entitlement },
      { scan: reportWithInsights.scan, entitlement: { ...entitlement, reportLevel: "starter" } },
    ]) assert.equal(findPlan(renderPlan(unavailable)), undefined);
  }
});

test("Fix Center exposes immutable proposal history only through scoped data", () => {
  const page = source("app/fix-center/page.tsx");
  const staff = source("app/support/fix-reviews/page.tsx");
  const history = source("app/components/fix-proposal-history.tsx");
  assert.match(page, /listFixProposalHistoryForScan\(user.userId, scan.id\)/);
  assert.match(staff, /listFixProposalHistoryForStaff\(user.userId\)/);
  assert.match(history, /Rollback plan/);
  assert.match(history, /Accepted for planning only/);
  assert.doesNotMatch(history, /fetch\(|creditsCharged/);
});


test("private report and print selectors are bounded before database lookups", async () => {
  const calls = [];
  const report = {
    scan: { id: "scan-1", engineRuns: [], language: "en" },
    entitlement: { canViewStarterReport: true, reportLevel: "full", planId: "growth" },
  };
  let latestReport = report;
  const routeMocks = {
    "@/app/auth": { requireAuthenticatedUser: async () => ({ userId: "account-1", displayName: "Tester" }) },
    "@/db/product": {
      getReportForUser: async (userId, scanId) => {
        calls.push(["scan", userId, scanId]);
        return scanId === "missing-scan" || scanId === "other-account-scan" ? null : report;
      },
      getLatestReportForUser: async (userId) => {
        calls.push(["latest", userId]);
        return latestReport;
      },
    },
    "next/navigation": { notFound: () => { throw new Error("not_found"); } },
    "./report-content": { ReportContent: () => null },
    "../printable-report": { PrintableReport: () => null },
    "./print-controls": { PrintControls: () => null },
    "./print.css": {},
  };
  const { default: ReportPage, metadata: reportMetadata } = load("app/report/page.tsx", routeMocks);
  const { default: PrintReportPage, metadata: printMetadata } = load("app/report/print/page.tsx", routeMocks);

  // Both documents must suppress private scan selectors even on same-origin requests.
  for (const metadata of [reportMetadata, printMetadata]) {
    assert.equal(metadata.referrer, "origin");
    assert.deepEqual(metadata.robots, { index: false, follow: false });
  }

  for (const scan of ["", "../other-account", "bad?query", "a".repeat(101), ["scan-1", "scan-2"], 123]) {
    await assert.rejects(
      () => ReportPage({ searchParams: Promise.resolve({ scan }) }),
      /not_found/,
    );
    await assert.rejects(
      () => PrintReportPage({ searchParams: Promise.resolve({ scan }) }),
      /not_found/,
    );
    assert.deepEqual(calls, [], "invalid selectors must not reach private report queries");
  }

  await assert.rejects(
    () => PrintReportPage({ searchParams: Promise.resolve({}) }),
    /not_found/,
  );
  await ReportPage({ searchParams: Promise.resolve({}) });
  assert.deepEqual(calls, [["latest", "account-1"]], "missing selector preserves latest-report UX");
  calls.length = 0;

  await ReportPage({ searchParams: Promise.resolve({ scan: "scan-1" }) });
  await PrintReportPage({ searchParams: Promise.resolve({ scan: "scan-1" }) });
  assert.deepEqual(calls, [
    ["scan", "account-1", "scan-1"],
    ["scan", "account-1", "scan-1"],
  ], "valid selectors still request only the authenticated user's report");

  calls.length = 0;
  // An absent or inaccessible explicit report must not look like an empty account.
  for (const scan of ["missing-scan", "other-account-scan"]) {
    for (const page of [ReportPage, PrintReportPage]) {
      await assert.rejects(() => page({ searchParams: Promise.resolve({ scan }) }), /not_found/);
    }
  }
  assert.deepEqual(calls, [
    ["scan", "account-1", "missing-scan"], ["scan", "account-1", "missing-scan"],
    ["scan", "account-1", "other-account-scan"], ["scan", "account-1", "other-account-scan"],
  ], "explicit unavailable selectors never fall back to the latest report");
  calls.length = 0;
  latestReport = null;
  await ReportPage({ searchParams: Promise.resolve({}) });
  assert.deepEqual(calls, [["latest", "account-1"]], "a new account can still open the empty report view");
  latestReport = report;

  // A store returning a different ID must never render its private contents.
  report.scan.id = "another-scan";
  for (const page of [ReportPage, PrintReportPage]) {
    await assert.rejects(
      () => page({ searchParams: Promise.resolve({ scan: "scan-1" }) }),
      /not_found/,
    );
  }
  report.scan.id = "scan-1";
  await ReportPage({ searchParams: Promise.resolve({ scan: "scan-1" }) });
  await PrintReportPage({ searchParams: Promise.resolve({ scan: "scan-1" }) });

  // The entire print view, including navigation and print controls, must
  // announce the selected language rather than inherit the root's English.
  for (const [stored, requested, expected] of [
    ["en", "ar", "ar"], ["ar-SA", "en", "en"],
    ["ar-SA", undefined, "ar"], ["en", undefined, "en"],
    ["ar-SA", "unsupported", "ar"],
  ]) {
    report.scan.language = stored;
    calls.length = 0;
    const page = await PrintReportPage({ searchParams: Promise.resolve({ scan: "scan-1", lang: requested }) });
    assert.equal(page.type, "main");
    assert.equal(page.props.lang, expected);
    assert.equal(page.props.dir, expected === "ar" ? "rtl" : "ltr");
    const [controls, printable] = page.props.children;
    assert.equal(controls.props.ar, expected === "ar");
    assert.equal(printable.props.ar, expected === "ar");
    assert.equal(controls.props.scanId, "scan-1");
    assert.deepEqual(calls, [["scan", "account-1", "scan-1"]]);
  }
});

test("print controls retain their report link and can wrap on narrow screens", () => {
  const { PrintControls } = load("app/report/print/print-controls.tsx");
  for (const ar of [true, false]) {
    const tree = PrintControls({ scanId: "scan-1", ar });
    assert.equal(tree.props.dir, ar ? "rtl" : "ltr");
    const [back, print] = tree.props.children;
    assert.equal(back.props.href, "/report?scan=scan-1");
    assert.equal(print.props.type, "button");
    assert.equal(print.props.children, ar ? "طباعة / حفظ PDF" : "Print / save PDF");
    assert.equal(typeof print.props.onClick, "function");
  }
  const css = source("app/report/print/print.css");
  const rule = css.match(/\.print-controls\s*\{([^}]+)\}/);
  assert.ok(rule);
  assert.match(rule[1], /flex-wrap:\s*wrap\s*;/);
});

test("report tab state is scoped to the selected report and available insights", async () => {
  const baseScan = { id: "scan-1", engineRuns: [], insights: {}, language: "en" };
  const baseEntitlement = { canViewStarterReport: true, reportLevel: "advanced" };
  let report = { scan: baseScan, entitlement: baseEntitlement };
  const { default: ReportPage } = load("app/report/page.tsx", {
    "@/app/auth": { requireAuthenticatedUser: async () => ({ userId: "account-1", displayName: "Tester" }) },
    "@/db/product": {
      getReportForUser: async () => report,
      getLatestReportForUser: async () => report,
    },
    "next/navigation": { notFound: () => { throw new Error("not_found"); } },
    "./report-content": { ReportContent: () => null },
  });
  const render = (scan) => ReportPage({ searchParams: Promise.resolve(scan === undefined ? {} : { scan }) });
  const original = await render("scan-1");
  assert.equal(original.props.report, report);
  assert.equal((await render()).key, original.key, "latest and explicit links to the same report share state");
  report = { scan: { ...baseScan, language: "ar" }, entitlement: { ...baseEntitlement } };
  assert.equal((await render("scan-1")).key, original.key, "ordinary refresh preserves the selected tab");
  report = { scan: { ...baseScan, id: "scan-2" }, entitlement: baseEntitlement };
  assert.notEqual((await render("scan-2")).key, original.key, "another report starts on the summary tab");
  report = { scan: { ...baseScan, insights: undefined }, entitlement: baseEntitlement };
  assert.notEqual((await render("scan-1")).key, original.key, "removed insights cannot leave an invisible active tab");
  report = { scan: baseScan, entitlement: { ...baseEntitlement, reportLevel: "starter" } };
  assert.notEqual((await render("scan-1")).key, original.key, "downgrade resets conditional tabs");
  report = { scan: { id: "scan-1" }, entitlement: { canViewStarterReport: false, reportLevel: "summary" } };
  assert.notEqual((await render("scan-1")).key, original.key, "summary-only access resets prior tab state");
  report = null;
  const empty = await render();
  assert.notEqual(empty.key, original.key);
  assert.equal(empty.props.report, null);
  assert.equal((await render()).key, empty.key);
});

test("Fix Center rejects malformed and repeated report IDs without private report reads", async () => {
  const calls = [];
  const reviewCalls = [];
  let report = null;
  const routeMocks = {
    "@/app/auth": { requireAuthenticatedUser: async () => ({ userId: "account-1" }) },
    "@/db/product": {
      getEntitlementForUser: async () => ({ canUseFixCredits: true }),
      getLatestWebsiteReportForUser: async (userId) => {
        calls.push(["latest", userId]);
        return report;
      },
      getReportForUser: async (userId, scanId) => {
        calls.push(["scan", userId, scanId]);
        return report;
      },
    },
    "@/db/fix-review": {
      listFixReviewRequests: async (...args) => { reviewCalls.push(["requests", ...args]); return []; },
      listFixProposalHistoryForScan: async (...args) => { reviewCalls.push(["history", ...args]); return []; },
    },
    "./fix-access-gate": { FixAccessGate: () => null },
    "./fix-center-experience": { FixCenterExperience: () => null },
  };
  const { default: FixCenterPage, metadata } = load("app/fix-center/page.tsx", routeMocks);
  // A private scan ID can be present in the page URL even on invalid requests.
  assert.equal(metadata.referrer, "origin");
  assert.deepEqual(metadata.robots, { index: false, follow: false });

  for (const scan of ["", "../another-account", "bad?query", "a".repeat(101),
    ["scan-1", "scan-2"], ["scan-1"], 123, null]) {
    const invalid = await FixCenterPage({ searchParams: Promise.resolve({ scan }) });
    assert.equal(invalid.props.selectedAuditUnavailable, true);
    assert.equal(invalid.props.scanId, null);
    assert.deepEqual(calls, [], "invalid report IDs must never reach the private report query");
  }

  const emptyAccount = await FixCenterPage({ searchParams: Promise.resolve({}) });
  assert.equal(emptyAccount.props.selectedAuditUnavailable, false);
  assert.deepEqual(calls, [["latest", "account-1"]],
    "only an absent selector can request the latest website report");
  calls.length = 0;
  const missing = await FixCenterPage({ searchParams: Promise.resolve({ scan: "scan-1" }) });
  assert.equal(missing.props.selectedAuditUnavailable, true);
  assert.deepEqual(calls, [["scan", "account-1", "scan-1"]],
    "a valid selector must remain scoped to the authenticated account");

  report = {
    entitlement: { canViewFullReport: true, canUseFixCredits: true },
    scan: { id: "other-scan", status: "completed", readinessScore: 42, siteId: "site-1",
      displayName: "Private target", findings: [{ status: "fail" }] },
  };
  const rejected = await FixCenterPage({ searchParams: Promise.resolve({ scan: "scan-1" }) });
  assert.equal(rejected.props.scanId, null);
  assert.equal(rejected.key, "no-scan");
  assert.equal(rejected.props.targetName, null);
  assert.equal(rejected.props.hasWebsiteAudit, false);
  assert.equal(rejected.props.selectedAuditUnavailable, true);
  assert.deepEqual(rejected.props.findings, []);
  assert.deepEqual(reviewCalls, [], "mismatched report must not trigger review history reads");

  report.scan.id = "scan-1";
  // Account-level permission alone is insufficient: the report itself must
  // permit Fix Center access and be tied to an actual saved website.
  for (const [canUseFixCredits, siteId] of [[false, "site-1"], [true, null], [true, ""]]) {
    report.entitlement.canUseFixCredits = canUseFixCredits;
    report.scan.siteId = siteId;
    for (const params of [{ scan: "scan-1" }, {}]) {
      const unavailable = await FixCenterPage({ searchParams: Promise.resolve(params) });
      assert.equal(unavailable.props.scanId, null);
      assert.equal(unavailable.key, rejected.key);
      assert.equal(unavailable.props.targetName, null);
      assert.equal(unavailable.props.hasWebsiteAudit, false);
      assert.equal(unavailable.props.selectedAuditUnavailable, "scan" in params);
      assert.deepEqual(unavailable.props.findings, []);
      assert.deepEqual(unavailable.props.proposalHistory, []);
      assert.deepEqual(reviewCalls, [], "ineligible reports must not load private review history");
    }
  }
  report.entitlement.canUseFixCredits = true;
  report.scan.siteId = "site-1";
  const accepted = await FixCenterPage({ searchParams: Promise.resolve({ scan: "scan-1" }) });
  assert.equal(accepted.props.scanId, "scan-1");
  assert.equal(accepted.key, "scan:scan-1");
  assert.notEqual(accepted.key, rejected.key);
  assert.equal(accepted.props.hasWebsiteAudit, true);
  assert.equal(accepted.props.selectedAuditUnavailable, false);
  assert.deepEqual(accepted.props.findings, report.scan.findings);
  assert.deepEqual(reviewCalls, [["requests", "account-1", "scan-1"], ["history", "account-1", "scan-1"]]);
  reviewCalls.length = 0;
  const latest = await FixCenterPage({ searchParams: Promise.resolve({}) });
  assert.equal(latest.props.scanId, "scan-1");
  assert.equal(latest.key, accepted.key, "same audit preserves client identity");
  assert.deepEqual(latest.props.findings, report.scan.findings);
  assert.deepEqual(reviewCalls, [["requests", "account-1", "scan-1"], ["history", "account-1", "scan-1"]]);
  reviewCalls.length = 0;
  report.scan.id = "scan-2";
  const switched = await FixCenterPage({ searchParams: Promise.resolve({ scan: "scan-2" }) });
  assert.equal(switched.props.scanId, "scan-2");
  assert.equal(switched.key, "scan:scan-2");
  assert.notEqual(switched.key, accepted.key, "different audit must remount client review state");
  assert.deepEqual(reviewCalls, [["requests", "account-1", "scan-2"], ["history", "account-1", "scan-2"]]);
});


test("staff inbox never renders legacy non-local support source links", () => {
  const inboxMocks = {
    ...mocks,
    "@/components/ui/badge": { Badge: wrap },
    "@/components/ui/table": Object.fromEntries(["Table", "TableBody", "TableCell", "TableHead", "TableHeader", "TableRow"].map((key) => [key, wrap])),
    "@/components/ui/dialog": { ...mocks["@/components/ui/dialog"], DialogFooter: wrap },
    "@/components/ui/textarea": { Textarea: () => null },
  };
  const { SupportInbox } = load("app/support/inbox/support-inbox.tsx", inboxMocks);
  const render = (pageUrl) => renderToStaticMarkup(React.createElement(SupportInbox, {
    initialTickets: [{ id: "ticket", publicId: "RCV-TEST", requesterName: "Test",
      requesterEmail: "test@example.org", question: "Help with this report", status: "open",
      createdAt: "2026-11-25T00:00:00Z", pageUrl }],
  }));
  for (const value of ["//evil.example/path", "/\\evil.example/path", "https://evil.example/path", "/\t/evil.example/path", "javascript:alert(1)"]) {
    assert.doesNotMatch(render(value), /Source page/, value);
  }
  const localMarkup = render("/ar/contact?from=help");
  assert.match(localMarkup, /href="\/ar\/contact"/);
  assert.doesNotMatch(localMarkup, /from=help/);
});


function assistantHarness(savedTicket, modelContext, { storageFails = () => false, search = "" } = {}) {
  const listeners = new Map();
  const effects = [];
  const timers = [];
  const writes = [];
  const pending = [];
  const stored = [];
  const state = [];
  const refs = [];
  let stateIndex = 0;
  let refIndex = 0;
  let ask;
  const fakeReact = {
    ...React,
    useState: (initial) => {
      const index = stateIndex++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => { state[index] = value; writes.push(value); }];
    },
    useRef: (initial) => refs[refIndex++] ??= { current: initial },
    useEffect: (effect) => { effects.push(effect); },
    useCallback: (callback) => { ask = callback; return callback; },
  };
  const js = ts.transpileModule(source("app/components/knowledge-assistant.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  const fakeFetch = (url, options) => {
    assert.ok(["/api/assistant", "/api/support/tickets", "/api/support/tickets/status"].includes(url));
    const body = JSON.parse(options.body);
    return new Promise((resolve, reject) => pending.push({
      url, body, question: body.question, referrerPolicy: options.referrerPolicy, redirect: options.redirect, signal: options.signal,
      finishResponse: resolve,
      fail: reject,
      finish: (payload, status = 200) => resolve(Response.json(payload, { status })),
    }));
  };
  const localStorage = { getItem: () => savedTicket ?? null, setItem: (key, value) => {
    if (storageFails()) throw new Error("Storage blocked");
    savedTicket = value;
    stored.push([key, JSON.parse(value)]);
  } };
  new Function("require", "module", "exports", "fetch", "window", "document", js)((id) => {
    if (id === "react") return fakeReact;
    if (id === "@/lib/site-locale") return {};
    if (id === "@/components/ui/input") return { Input: wrap };
    if (id === "@/components/ui/textarea") return { Textarea: wrap };
    if (id === "@/components/ui/sheet") return Object.fromEntries(
      ["Sheet", "SheetContent", "SheetDescription", "SheetHeader", "SheetTitle", "SheetTrigger"].map((key) => [key, wrap]),
    );
    return mocks[id] ?? require(id);
  }, loadedModule, loadedModule.exports, fakeFetch, {
    location: { pathname: "/ar/contact", search },
    localStorage,
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name, callback) => { if (listeners.get(name) === callback) listeners.delete(name); },
    setTimeout: (callback) => { timers.push(callback); return timers.length; },
    clearTimeout: () => {},
  }, { modelContext });
  const render = () => {
    stateIndex = 0;
    refIndex = 0;
    effects.length = 0;
    return loadedModule.exports.KnowledgeAssistant();
  };
  render();
  const restoreTicket = () => {
    const cleanup = effects[1]();
    timers.shift()();
    return cleanup;
  };
  const contactTicket = (value) => {
    savedTicket = value;
    listeners.get("recomvia-support-ticket-created")?.();
  };
  const storageTicket = (value, { key = "recomvia-support-ticket", notify = true, local = true } = {}) => {
    if ((key === "recomvia-support-ticket" || key === null) && local) savedTicket = value;
    if (notify) listeners.get("storage")?.({ key, storageArea: local ? localStorage : {} });
  };
  return { ask, writes, pending, stored, render, restoreTicket, contactTicket, storageTicket, registerTool: () => effects[2]() };
}

test("optional browser tool registration failures leave the ordinary assistant working", async () => {
  for (const reject of [
    () => { throw new Error("registration unavailable"); },
    () => Promise.reject(new Error("registration denied")),
  ]) {
    let signal;
    const h = assistantHarness(undefined, { registerTool: (_tool, options) => {
      signal = options.signal;
      return reject();
    } });
    const cleanup = h.registerTool();
    await Promise.resolve();
    assert.equal(signal.aborted, true);
    const answer = h.ask("What is Recomvia?");
    assert.equal(h.pending.length, 1);
    const result = { answered: true, answer: "Approved answer", confidence: 90, language: "en", sourceUrl: "/faq#what-is-recomvia" };
    h.pending[0].finish(result);
    assert.deepEqual(await answer, result);
    cleanup();
  }
});

test("successful optional browser tool registration is cleaned up on unmount", () => {
  let signal;
  const h = assistantHarness(undefined, { registerTool: (tool, options) => {
    assert.equal(tool.name, "ask_recomvia_knowledge");
    signal = options.signal;
  } });
  const cleanup = h.registerTool();
  assert.equal(signal.aborted, false);
  cleanup();
  assert.equal(signal.aborted, true);
  assert.equal(assistantHarness().registerTool(), undefined);
});

test("retired knowledge tools cannot start requests after cleanup or failed registration", async () => {
  for (const mode of ["cleanup", "throw", "reject"]) {
    let tool;
    let signal;
    const h = assistantHarness(undefined, { registerTool: (registered, options) => {
      tool = registered;
      signal = options.signal;
      if (mode === "throw") throw new Error("Registration failed");
      if (mode === "reject") return Promise.reject(new Error("Registration failed"));
    } });
    const cleanup = h.registerTool();
    if (mode === "cleanup") {
      const active = tool.execute({ question: "What is Recomvia?" });
      assert.equal(h.pending.length, 1);
      const result = { answered: true, answer: "Approved answer", confidence: 90, language: "en", sourceUrl: "/faq#what-is-recomvia" };
      h.pending[0].finish(result);
      assert.deepEqual(await active, result);
      cleanup();
    }
    await Promise.resolve();
    assert.equal(signal.aborted, true);
    const count = h.pending.length;
    const writes = h.writes.length;
    await assert.rejects(tool.execute({ question: "Obsolete callback" }), /no longer active/);
    assert.equal(h.pending.length, count);
    assert.equal(h.writes.length, writes);
    const manual = h.ask("ما هو Recomvia؟");
    assert.equal(h.pending.length, count + 1);
    const reply = { answered: false, confidence: 0, language: "ar" };
    h.pending.at(-1).finish(reply);
    assert.deepEqual(await manual, reply);
    cleanup();
  }
});

test("knowledge browser tool enforces its question-only schema before network or UI changes", async () => {
  let tool;
  const h = assistantHarness(undefined, { registerTool: (registered) => { tool = registered; } });
  const cleanup = h.registerTool();
  try {
    const count = h.writes.length;
    for (const input of [
      null, undefined, "question", [], {}, { question: 123 },
      { question: "Valid question", model: "unexpected" },
      { question: "Valid question", privateMetadata: "not allowed" },
      Object.create({ question: "Inherited question" }),
      Object.assign([], { question: "Array question" }),
    ]) {
      await assert.rejects(tool.execute(input), /Only a question is accepted|question is required/);
      assert.equal(h.pending.length, 0);
      assert.equal(h.writes.length, count);
    }
    const question = "ما هو Recomvia؟";
    const active = tool.execute({ question });
    assert.equal(h.pending.length, 1);
    assert.deepEqual(h.pending[0].body, { question });
    const reply = { answered: false, confidence: 0, language: "ar" };
    h.pending[0].finish(reply);
    assert.deepEqual(await active, reply);
  } finally {
    cleanup();
  }
});

test("assistant ignores an older unsupported answer after a newer supported Arabic answer", async () => {
  const { ask, writes, pending } = assistantHarness();
  const older = ask("An older question");
  const newer = ask("ما الفرق بين الباقات؟");
  assert.deepEqual(pending.map((entry) => entry.question), ["An older question", "ما الفرق بين الباقات؟"]);
  const recent = { answered: true, answer: "إجابة موثقة", confidence: 90, language: "ar", sourceUrl: "/ar/faq#what-is-recomvia" };
  pending[1].finish(recent);
  assert.deepEqual(await newer, recent);
  assert.ok(writes.includes(false));
  assert.ok(writes.some((value) => value?.answer === recent.answer));
  const count = writes.length;
  const stale = { answered: false, confidence: 0, language: "en" };
  pending[0].finish(stale);
  assert.deepEqual(await older, stale, "each tool caller still receives its own answer");
  assert.equal(writes.length, count, "an older response must not reopen escalation or replace the result");
});

test("assistant ignores stale failure while latest question is still pending", async () => {
  const { ask, writes, pending } = assistantHarness();
  const older = ask("Old question");
  const newer = ask("New question");
  const count = writes.length;
  pending[0].finish({ error: "old failure" }, 500);
  assert.equal(await older, null);
  assert.equal(writes.length, count, "stale errors must not clear the latest loading state");
  pending[1].finish({ error: "new failure" }, 500);
  assert.equal(await newer, null);
  assert.deepEqual(writes.slice(count), ["The assistant could not answer right now.", false]);
});

test("assistant question failures use controlled bilingual messages and permit manual recovery", async () => {
  for (const [question, language, expected] of [
    ["What is Recomvia?", "en", "The assistant could not answer right now."],
    ["ما هي Recomvia؟", "ar", "تعذر على المساعد الإجابة الآن، حاول مرة أخرى."],
  ]) {
    const h = assistantHarness();
    const cases = [
      (request) => request.finish({ error: "Internal upstream diagnostic" }, 503),
      (request) => request.finish({ error: "Unexpected validation diagnostic" }, 400),
      (request) => request.fail(new TypeError("Redirect blocked: private destination")),
      (request) => request.finishResponse({ ok: false, json: async () => { throw new Error("Private parser diagnostic"); } }),
      (request) => request.finish({ answered: true, confidence: 90, language }),
    ];
    for (const [index, complete] of cases.entries()) {
      const asking = h.ask(question);
      complete(h.pending.at(-1));
      assert.equal(await asking, null);
      assert.deepEqual(h.writes.slice(-2), [expected, false]);
      assert.ok(findAssistantElement(h.render(), (node) =>
        node.props.role === "alert" && node.props.children === expected));
      assert.equal(h.pending.length, index + 1, "failure must not retry automatically");
      assert.equal(h.stored.length, 0);
    }
    const retry = h.ask(question);
    const good = { answered: true, answer: "Approved answer", confidence: 90, language,
      sourceUrl: language === "ar" ? "/ar/faq#what-is-recomvia" : "/faq#what-is-recomvia" };
    h.pending.at(-1).finish(good);
    assert.deepEqual(await retry, good);
    assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert"), undefined);
  }
});

test("manual assistant submits once before rerender and permits deliberate retry in both languages", async () => {
  for (const [question, language] of [
    ["Please explain the report", "en"],
    ["أحتاج إلى شرح التقرير", "ar"],
  ]) {
    const h = assistantHarness();
    const input = findAssistantElement(h.render(), (node) => node.props.maxLength === 600);
    input.props.onChange({ target: { value: question } });
    const getForm = () => findAssistantElement(h.render(), (node) =>
      node.type === "form" && node.props.className.includes("border-t border-slate-200 bg-white p-4"));
    const form = getForm();
    const event = { preventDefault() {} };
    const first = form.props.onSubmit(event);
    await form.props.onSubmit(event);
    await getForm().props.onSubmit(event);
    assert.equal(h.pending.length, 1, "duplicate manual events must not send a new request");
    assert.equal(h.pending[0].question, question);
    h.pending[0].finish({ error: "unavailable" }, 503);
    await first;
    assert.equal(getForm().props["aria-busy"], false);
    assert.equal(findAssistantElement(h.render(), (node) => node.props.maxLength === 600).props.value, question);
    const retry = getForm().props.onSubmit(event);
    assert.equal(h.pending.length, 2, "a deliberate retry must remain available");
    h.pending[1].finish({ answered: false, confidence: 0, language });
    await retry;
    assert.equal(getForm().props["aria-busy"], false);
    assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert"), undefined);
  }
});

test("invalid manual assistant drafts show accessible bilingual feedback without replacing an answer", async () => {
  for (const [question, language, expected] of [
    ["Please explain the report", "en", "Please enter a question of 2 to 600 characters with valid text."],
    ["أحتاج إلى شرح التقرير", "ar", "يرجى كتابة سؤال من 2 إلى 600 حرف والتأكد من سلامة الأحرف."],
  ]) {
    const h = assistantHarness();
    const previous = h.ask(question);
    const answer = { answered: true, answer: "Approved answer", confidence: 90, language,
      sourceUrl: language === "ar" ? "/ar/faq#what-is-recomvia" : "/faq#what-is-recomvia" };
    h.pending[0].finish(answer);
    assert.deepEqual(await previous, answer);
    const input = () => findAssistantElement(h.render(), (node) => node.props.maxLength === 600);
    const form = () => findAssistantElement(h.render(), (node) =>
      node.type === "form" && node.props.className.includes("border-t border-slate-200 bg-white p-4"));
    const alert = () => findAssistantElement(h.render(), (node) => node.props.id === "assistant-question-validation-error");
    const event = { preventDefault() {} };
    for (const invalid of [question + "\ud800", question.padEnd(601, "x")]) {
      input().props.onChange({ target: { value: invalid } });
      await form().props.onSubmit(event);
      assert.equal(h.pending.length, 1);
      assert.equal(input().props.value, invalid);
      assert.equal(input().props["aria-invalid"], true);
      assert.equal(input().props["aria-describedby"], alert().props.id);
      assert.equal(alert().props.role, "alert");
      assert.equal(alert().props.children, expected);
      assert.ok(findAssistantElement(h.render(), (node) => node.props.children === answer.answer));
      assert.equal(form().props["aria-busy"], false);
      const count = h.writes.length;
      assert.equal(await h.ask(invalid), null);
      assert.equal(h.writes.length, count, "invalid tool calls must not modify the manual draft or feedback");
    }
    const corrected = question + " 📊";
    input().props.onChange({ target: { value: corrected } });
    assert.equal(alert(), undefined);
    assert.equal(input().props["aria-invalid"], undefined);
    const retry = form().props.onSubmit(event);
    assert.equal(h.pending.length, 2);
    assert.equal(h.pending[1].question, corrected);
    h.pending[1].finish(answer);
    await retry;
    assert.equal(alert(), undefined);
  }
});

test("initial assistant suggestions cannot submit twice or replace a newer conversation", async () => {
  const h = assistantHarness();
  const firstQuestion = "What does the free score include?";
  const secondQuestion = "Can you guarantee an AI recommendation?";
  // React.Children.toArray rewrites keys while traversing nested children.
  // Locate the actual visible button label rather than its traversal key.
  const suggestion = (label) => findAssistantElement(h.render(), (node) =>
    node.type === "button" && !!findAssistantElement(node,
      (child) => child.type === "span" && child.props.children === label));
  const first = suggestion(firstQuestion);
  const second = suggestion(secondQuestion);
  assert.ok(first && second);
  const input = () => findAssistantElement(h.render(), (node) => node.props.maxLength === 600);
  input().props.onChange({ target: { value: "My own question" } });
  const form = findAssistantElement(h.render(), (node) =>
    node.type === "form" && node.props.className.includes("border-t border-slate-200 bg-white p-4"));
  const asking = first.props.onClick();
  await second.props.onClick();
  await form.props.onSubmit({ preventDefault() {} });
  assert.equal(h.pending.length, 1);
  assert.equal(h.pending[0].question, firstQuestion);
  assert.equal(input().props.value, firstQuestion);
  h.pending[0].finish({ answered: false, confidence: 0, language: "en" });
  await asking;
  await second.props.onClick();
  assert.equal(h.pending.length, 1, "hidden suggestions cannot replace an active conversation");
  assert.equal(input().props.value, firstQuestion);
  const toolQuestion = h.ask("أحتاج إلى شرح التقرير");
  assert.equal(h.pending.length, 2, "independent tool questions remain available");
  h.pending[1].finish({ answered: false, confidence: 0, language: "ar" });
  await toolQuestion;
  await first.props.onClick();
  assert.equal(h.pending.length, 2);
  assert.equal(input().props.value, firstQuestion);
});

test("assistant rejects oversized tool questions before fetch or UI changes", async () => {
  const { ask, writes, pending } = assistantHarness();
  assert.equal(await ask("س".repeat(601)), null);
  assert.equal(pending.length, 0);
  assert.equal(writes.length, 0);
});


test("assistant rejects malformed Unicode before fetch but preserves valid supplementary characters", async () => {
  for (const [language, question] of [
    ["en", "What is Recomvia?"],
    ["ar", "ما هي Recomvia؟"],
  ]) {
    const h = assistantHarness();
    const active = h.ask(question);
    const count = h.writes.length;
    for (const invalid of ["\ud800" + question, question + "\udfff", question + "\ud800x"]) {
      assert.equal(await h.ask(invalid), null);
      assert.equal(h.pending.length, 1);
      assert.equal(h.writes.length, count);
    }
    const answer = { answered: false, confidence: 0, language };
    h.pending[0].finish(answer);
    assert.deepEqual(await active, answer);
    const valid = question + " 📊 𐐀";
    const next = h.ask(valid);
    assert.equal(h.pending[1].body.question, valid);
    h.pending[1].finish(answer);
    assert.deepEqual(await next, answer);
  }
});

test("assistant deadline releases a stalled question and ignores late headers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = assistantHarness();
  let bodyReads = 0;
  try {
    const answer = h.ask("What is Recomvia?");
    assert.equal(h.pending.length, 1);
    t.mock.timers.tick(9_999);
    assert.equal(h.pending[0].signal.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(await answer, null);
    assert.equal(h.pending[0].signal.aborted, true);
    assert.deepEqual(h.writes.slice(-2), ["The assistant timed out. Please try again.", false]);
    const retry = h.ask("What is the free score?");
    const good = { answered: true, answer: "Approved answer", confidence: 90, language: "en", sourceUrl: "/faq#what-is-recomvia" };
    h.pending[1].finish(good);
    assert.deepEqual(await retry, good);
    const count = h.writes.length;
    h.pending[0].finishResponse({ ok: true, json: async () => { bodyReads++; return good; } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(bodyReads, 0);
    assert.equal(h.writes.length, count);
    t.mock.timers.tick(10_000);
    assert.equal(h.pending[1].signal.aborted, false, "success clears its deadline");
  } finally {
    t.mock.timers.reset();
  }
});

test("assistant deadline includes the response body without overwriting a newer question", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = assistantHarness();
  let finishBody;
  let bodyReads = 0;
  const stalledBody = new Promise((resolve) => { finishBody = resolve; });
  try {
    const old = h.ask("ما هي Recomvia؟");
    h.pending[0].finishResponse({ ok: true, json: () => { bodyReads++; return stalledBody; } });
    await Promise.resolve();
    assert.equal(bodyReads, 1);
    t.mock.timers.tick(9_999);
    const latest = h.ask("ما الباقات؟");
    const count = h.writes.length;
    t.mock.timers.tick(1);
    assert.equal(await old, null);
    assert.equal(h.pending[0].signal.aborted, true);
    assert.equal(h.pending[1].signal.aborted, false);
    assert.equal(h.writes.length, count, "stale timeout must not end the latest loading state");
    const good = { answered: true, answer: "إجابة موثقة", confidence: 90, language: "ar", sourceUrl: "/ar/faq#what-is-recomvia" };
    h.pending[1].finish(good);
    assert.deepEqual(await latest, good);
    const recentCount = h.writes.length;
    finishBody({ answered: false, confidence: 0, language: "ar" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.writes.length, recentCount, "late body cannot reopen escalation");
  } finally {
    finishBody();
    t.mock.timers.reset();
  }
});


function contactHarness({ locale = "ar", storageFails = () => false, dispatchFails = false, search } = {}) {
  const events = [];
  const writes = [];
  const pending = [];
  const stored = [];
  const state = [];
  const refs = [];
  let stateIndex = 0;
  let refIndex = 0;
  let effectRan = false;
  const fakeReact = {
    ...React,
    useState: (initial) => {
      const index = stateIndex++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => { state[index] = value; writes.push(value); }];
    },
    useRef: (initial) => {
      const index = refIndex++;
      return refs[index] ??= { current: initial };
    },
    useEffect: (effect) => {
      if (search !== undefined && !effectRan) {
        effectRan = true;
        effect();
      }
    },
  };
  const js = ts.transpileModule(source("app/contact/contact-form.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  const fakeFetch = (url, options) => {
    assert.equal(url, "/api/support/tickets");
    assert.equal(options.method, "POST");
    return new Promise((resolve, reject) => pending.push({
      body: JSON.parse(options.body), referrerPolicy: options.referrerPolicy, redirect: options.redirect, signal: options.signal,
      finishResponse: resolve,
      finish: (payload, status = 201) => resolve(Response.json(payload, { status })),
      finishRaw: (body, status) => resolve(new Response(body, { status })),
      fail: (error) => reject(error),
    }));
  };
  new Function("require", "module", "exports", "fetch", "window", js)((id) => {
    if (id === "react") return fakeReact;
    if (id === "@/components/ui/input") return { Input: wrap };
    if (id === "@/components/ui/textarea") return { Textarea: wrap };
    if (id === "@/components/ui/select") return Object.fromEntries(
      ["Select", "SelectContent", "SelectItem", "SelectTrigger", "SelectValue"].map((key) => [key, wrap]),
    );
    return mocks[id] ?? require(id);
  }, loadedModule, loadedModule.exports, fakeFetch, {
    location: { search },
    setTimeout: (callback) => { callback(); return 1; },
    clearTimeout: () => {},
    localStorage: { setItem: (key, value) => {
      if (storageFails()) throw new Error("Storage blocked");
      stored.push([key, JSON.parse(value)]);
    } },
    dispatchEvent: (event) => {
      if (dispatchFails) throw new Error("Event unavailable");
      events.push({ type: event.type, saved: stored.at(-1)?.[1] }); return true;
    },
  });
  const render = () => {
    stateIndex = 0;
    refIndex = 0;
    return loadedModule.exports.ContactForm({ locale });
  };
  const editMessage = (value) => {
    const field = findAssistantElement(render(), (node) => node.props.maxLength === 1800);
    assert.ok(field);
    field.props.onChange({ target: { value } });
  };
  // Model valid identity and draft for tests that directly invoke onSubmit.
  findAssistantElement(render(), (node) => node.props.maxLength === 80).props.onChange({ target: { value: "Test Customer" } });
  findAssistantElement(render(), (node) => node.props.type === "email").props.onChange({ target: { value: "user@example.test" } });
  editMessage("A valid support message");
  writes.length = 0;
  return { render, pending, stored, writes, events, editMessage };
}


test("contact enquiries never attach an ambiguous plan, product or report selector", async () => {
  for (const locale of ["ar", "en"]) {
    for (const search of [
      "?plan=starter&scan=report-one&scan=report-two",
      "?plan=starter&plan=growth&scan=report-one",
      "?product=fix-credits&product=other",
      "?plan=starter&scan=report-one&scan=report-one",
    ]) {
      const h = contactHarness({ locale, search });
      const draft = "A valid support message";
      const sent = h.render().props.onSubmit({ preventDefault() {} });
      assert.equal(h.pending.length, 1);
      assert.equal(h.pending[0].body.question, "[Product & sales] " + draft);
      h.pending[0].finish({ reference: "RCV-VALID-ABCDEF", accessKey: "a".repeat(36), status: "open" });
      await sent;
      assert.equal(h.stored.length, 1);
    }
    for (const [search, expected] of [
      ["?plan=starter&scan=report-one", /report-one/],
      ["?product=fix-credits", locale === "ar" ? /نقاط الإصلاح/ : /Fix Credits/],
    ]) {
      const h = contactHarness({ locale, search });
      const sent = h.render().props.onSubmit({ preventDefault() {} });
      assert.equal(h.pending.length, 1);
      assert.match(h.pending[0].body.question, /\[Plan enquiry:/);
      assert.match(h.pending[0].body.question, expected);
      h.pending[0].finish({ reference: "RCV-VALID-ABCDEF", accessKey: "a".repeat(36), status: "open" });
      await sent;
    }
  }
});


test("contact mixed plan and product selectors remain ordinary enquiries", async () => {
  for (const locale of ["ar", "en"]) {
    for (const search of [
      "?plan=starter&product=fix-credits&scan=report-one",
      "?product=fix-credits&plan=growth",
      "?plan=free&product=fix-credits",
      "?plan=starter&product=",
    ]) {
      const h = contactHarness({ locale, search });
      const event = { preventDefault() {} };
      h.editMessage("");
      await h.render().props.onSubmit(event);
      assert.equal(h.pending.length, 0);
      assert.equal(h.stored.length, 0);
      assert.match(findAssistantElement(h.render(), (node) => node.props.role === "alert").props.children,
        locale === "ar" ? /10 أحرف/ : /at least 10 characters/);
      const draft = "A valid support message";
      h.editMessage(draft);
      const sent = h.render().props.onSubmit(event);
      assert.equal(h.pending.length, 1);
      assert.equal(h.pending[0].body.question, "[Product & sales] " + draft);
      h.pending[0].finish({ reference: "RCV-VALID-ABCDEF", accessKey: "a".repeat(36), status: "open" });
      await sent;
      assert.equal(h.stored.length, 1);
    }
  }
});

test("contact submission deadline covers headers and body without retrying or accepting late credentials", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    for (const locale of ["ar", "en"]) {
      for (const stallBody of [false, true]) {
        const h = contactHarness({ locale });
        const draft = "A preserved contact message";
        h.editMessage(draft);
        const event = { preventDefault() {} };
        const submitted = h.render().props.onSubmit(event);
        const request = h.pending[0];
        assert.ok(request.signal);
        let finishBody;
        const body = new Promise((resolve) => { finishBody = resolve; });
        const credentials = { reference: "RCV-LATE-ABCDEF", accessKey: "a".repeat(36), status: "open" };
        if (stallBody) {
          request.finishResponse({ status: 201, ok: true, json: () => body });
          await Promise.resolve();
        }
        t.mock.timers.tick(9_999);
        assert.equal(h.render().props["aria-busy"], true);
        assert.equal(request.signal.aborted, false);
        t.mock.timers.tick(1);
        await submitted;
        assert.equal(request.signal.aborted, true);
        assert.equal(h.render().props["aria-busy"], false);
        assert.equal(h.pending.length, 1, "no automatic retry");
        assert.equal(h.stored.length, 0);
        assert.equal(h.events.length, 0);
        const alert = findAssistantElement(h.render(), (node) => node.props.role === "alert");
        assert.match(alert.props.children, locale === "ar" ? /قد تكون أُرسلت بالفعل/ : /may already have been sent/);
        assert.equal(findAssistantElement(h.render(), (node) => node.props.maxLength === 1800).props.value, draft);
        const retry = h.render().props.onSubmit(event);
        assert.equal(h.pending.length, 2);
        h.pending[1].finish({ ...credentials, reference: "RCV-NEW-ABCDEF" });
        await retry;
        if (stallBody) finishBody(credentials);
        else request.finish(credentials);
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(h.stored.length, 1);
        assert.equal(h.stored[0][1].reference, "RCV-NEW-ABCDEF");
        assert.equal(h.events.length, 1);
      }
    }
  } finally {
    t.mock.timers.reset();
  }
});

test("contact form rejects whitespace and short actual messages before sending prefixed tickets", async () => {
  for (const locale of ["ar", "en"]) {
    const { render, pending, stored, editMessage } = contactHarness({ locale });
    const event = { preventDefault() {} };
    for (const draft of ["", "          ", "\t  \n     ", "   short   ", "   مرحبا     "]) {
      editMessage(draft);
      await render().props.onSubmit(event);
      assert.equal(pending.length, 0);
      assert.equal(stored.length, 0);
      const tree = render();
      assert.equal(tree.props["aria-busy"], false);
      const alert = findAssistantElement(tree, (node) => node.props.role === "alert");
      assert.match(alert.props.children, locale === "ar" ? /10 أحرف/ : /at least 10 characters/);
      const field = findAssistantElement(tree, (node) => node.props.maxLength === 1800);
      assert.equal(field.props.value, draft);
    }
    const valid = locale === "ar" ? "رسالة دعم صالحة" : "0123456789";
    editMessage("  " + valid + "  ");
    const sent = render().props.onSubmit(event);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].body.question, "[Product & sales] " + valid);
    pending[0].finish({ reference: "RCV-VALID-ABCDEF", accessKey: "a".repeat(36), status: "open" });
    await sent;
    assert.equal(stored.length, 1);
  }
});

test("contact draft preflight rejects oversized and hidden control text before network activity", async () => {
  for (const locale of ["ar", "en"]) {
    const h = contactHarness({ locale });
    const event = { preventDefault() {} };
    const normal = locale === "ar" ? "رسالة دعم صالحة" : "A valid support message";
    const expected = locale === "ar" ? "يرجى التحقق من طول الرسالة والأحرف المستخدمة." : "Please check your message length and characters.";
    for (const draft of ["x".repeat(1801), "\ufeff" + normal, normal + "\u202e", normal + "\u0000", "\u061c" + normal, "\ud800" + normal, normal + "\udfff"]) {
      h.editMessage(draft);
      await h.render().props.onSubmit(event);
      assert.equal(h.pending.length, 0);
      assert.equal(h.stored.length, 0);
      const tree = h.render();
      assert.equal(tree.props["aria-busy"], false);
      assert.equal(findAssistantElement(tree, (node) => node.props.role === "alert").props.children, expected);
      assert.equal(findAssistantElement(tree, (node) => node.props.maxLength === 1800).props.value, draft);
    }
    const valid = (normal + " 📊\n").padEnd(1800, locale === "ar" ? "ع" : "x");
    h.editMessage(valid);
    const submitted = h.render().props.onSubmit(event);
    assert.equal(h.pending.length, 1);
    assert.equal(h.pending[0].body.question, "[Product & sales] " + valid);
    h.pending[0].finish({ reference: "RCV-VALID-ABCDEF", accessKey: "a".repeat(36), status: "open" });
    await submitted;
    assert.equal(h.stored.length, 1);
  }
});

test("contact preflight rejects malformed Unicode and hidden controls in identity fields without losing the draft", async () => {
  for (const locale of ["ar", "en"]) {
    const h = contactHarness({ locale });
    const event = { preventDefault() {} };
    const name = () => findAssistantElement(h.render(), (node) => node.props.maxLength === 80);
    const email = () => findAssistantElement(h.render(), (node) => node.props.type === "email");
    const set = (field, value) => field().props.onChange({ target: { value } });
    const goodName = "أحمد 𐐀";
    const goodEmail = "user@example.test";
    set(name, goodName);
    set(email, goodEmail);
    for (const [field, good, expected] of [
      [name, goodName, locale === "ar" ? "يرجى إدخال اسم صالح." : "Please enter a valid name."],
      [email, goodEmail, locale === "ar" ? "يرجى إدخال بريد إلكتروني صالح." : "Please enter a valid email address."],
    ]) {
      for (const invalid of ["\ud800" + good, good + "\udfff", "\ufeff" + good, good + "\u202e", good + "\n"]) {
        set(field, invalid);
        await h.render().props.onSubmit(event);
        assert.equal(h.pending.length, 0);
        assert.equal(h.stored.length, 0);
        assert.equal(h.render().props["aria-busy"], false);
        assert.equal(field().props.value, invalid);
        assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert").props.children, expected);
        assert.equal(findAssistantElement(h.render(), (node) => node.props.maxLength === 1800).props.value, "A valid support message");
      }
      set(field, good);
    }
    const submitted = h.render().props.onSubmit(event);
    assert.equal(h.pending.length, 1);
    assert.equal(h.pending[0].body.name, goodName);
    assert.equal(h.pending[0].body.email, goodEmail);
    h.pending[0].finish({ reference: "RCV-VALID-ABCDEF", accessKey: "a".repeat(36), status: "open" });
    await submitted;
    assert.equal(h.stored.length, 1);
  }
});

test("contact validates trimmed identity and single mailbox shape before network activity", async () => {
  for (const locale of ["ar", "en"]) {
    const h = contactHarness({ locale });
    const event = { preventDefault() {} };
    const name = () => findAssistantElement(h.render(), (node) => node.props.maxLength === 80);
    const email = () => findAssistantElement(h.render(), (node) => node.props.type === "email");
    const set = (field, value) => field().props.onChange({ target: { value } });
    const goodName = "  أحمد  ";
    const goodEmail = "User+tag@example.test";
    set(name, goodName);
    set(email, goodEmail);
    for (const [field, good, invalids, expected] of [
      [name, goodName, ["", "  ", "  أ  ", "ع".repeat(81)], locale === "ar" ? "يرجى إدخال اسم صالح." : "Please enter a valid name."],
      [email, goodEmail, ["", "a@localhost", "a@-example.test", "a@example-.test", "a..b@example.test", ".a@example.test", "a.@example.test", "a@b@example.test", "a@example..test", "a".repeat(65) + "@example.test", "a@" + "b".repeat(64) + ".test", "a,b@example.test"], locale === "ar" ? "يرجى إدخال بريد إلكتروني صالح." : "Please enter a valid email address."],
    ]) {
      for (const invalid of invalids) {
        set(field, invalid);
        await h.render().props.onSubmit(event);
        assert.equal(h.pending.length, 0);
        assert.equal(h.stored.length, 0);
        assert.equal(h.render().props["aria-busy"], false);
        assert.equal(field().props.value, invalid);
        assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert").props.children, expected);
        assert.equal(findAssistantElement(h.render(), (node) => node.props.maxLength === 1800).props.value, "A valid support message");
      }
      set(field, good);
    }
    // The server permits Unicode mailboxes and plus tags; keep the raw draft.
    set(email, "مستخدم+tag@مثال.اختبار");
    const submitted = h.render().props.onSubmit(event);
    assert.equal(h.pending.length, 1);
    assert.equal(h.pending[0].body.name, goodName);
    assert.equal(h.pending[0].body.email, "مستخدم+tag@مثال.اختبار");
    h.pending[0].finish({ reference: "RCV-VALID-ABCDEF", accessKey: "a".repeat(36), status: "open" });
    await submitted;
    assert.equal(h.stored.length, 1);
  }
});

test("contact form submits only once even before rerender and after success", async () => {
  const { render, pending, stored, editMessage } = contactHarness();
  const submit = render().props.onSubmit;
  const event = { preventDefault() {} };
  const first = submit(event);
  await submit(event);
  assert.equal(pending.length, 1);
  pending[0].finish({ reference: "RCV-TEST-ABCDEF", accessKey: "a".repeat(36), status: "open" });
  await first;
  await submit(event);
  assert.equal(pending.length, 1, "a completed ticket remains locked until send another");
  assert.equal(stored.length, 1);
  const success = render();
  const again = React.Children.toArray(success.props.children).find((child) => child.props?.onClick);
  assert.ok(again);
  again.props.onClick();
  editMessage("Another valid support message");
  const second = render().props.onSubmit(event);
  assert.equal(pending.length, 2);
  pending[1].finish({ reference: "RCV-SECOND-ABCDEF", accessKey: "b".repeat(36), status: "open" });
  await second;
  assert.equal(stored.length, 2);
});

test("contact form confirms submission but warns when private tracking cannot be saved", async () => {
  for (const locale of ["ar", "en"]) {
    let blocked = true;
    const { render, pending, stored, events, editMessage } = contactHarness({ locale, storageFails: () => blocked });
    const event = { preventDefault() {} };
    const submit = render().props.onSubmit;
    const sent = submit(event);
    pending[0].finish({ reference: "RCV-TEST-ABCDEF", accessKey: "a".repeat(36), status: "open" });
    await sent;
    const success = render();
    const status = findAssistantElement(success, (node) => node.props.role === "status");
    assert.match(status.props.children, locale === "ar" ? /لم يتمكن من حفظ بيانات المتابعة/ : /could not save the private tracking credentials/);
    assert.ok(findAssistantElement(success, (node) => node.props.children === "RCV-TEST-ABCDEF"));
    assert.equal(stored.length, 0);
    assert.equal(events.length, 0);
    await submit(event);
    assert.equal(pending.length, 1, "do not resend a confirmed ticket after storage failure");

    blocked = false;
    const again = React.Children.toArray(success.props.children).find((child) => child.props?.onClick);
    again.props.onClick();
    editMessage("Another valid support message");
    const next = render().props.onSubmit(event);
    pending[1].finish({ reference: "RCV-NEXT-ABCDEF", accessKey: "b".repeat(36), status: "open" });
    await next;
    const recovered = findAssistantElement(render(), (node) => node.props.role === "status");
    assert.match(recovered.props.children, locale === "ar" ? /يمكنك متابعة الرد البشري/ : /follow the human reply/);
    assert.equal(stored.length, 1);
    assert.equal(events.length, 1);
  }
});

test("contact form does not misreport saved credentials when only assistant notification fails", async () => {
  const { render, pending, stored } = contactHarness({ locale: "en", dispatchFails: true });
  const sent = render().props.onSubmit({ preventDefault() {} });
  pending[0].finish({ reference: "RCV-TEST-ABCDEF", accessKey: "a".repeat(36), status: "open" });
  await sent;
  assert.equal(stored.length, 1);
  const status = findAssistantElement(render(), (node) => node.props.role === "status");
  assert.match(status.props.children, /follow the human reply/);
});

test("contact form unlocks after a rejected submission for deliberate retry", async () => {
  const { render, pending, stored, writes } = contactHarness();
  const event = { preventDefault() {} };
  const submit = render().props.onSubmit;
  const first = submit(event);
  await submit(event);
  assert.equal(pending.length, 1);
  pending[0].finish({ error: "unavailable" }, 503);
  await first;
  assert.equal(stored.length, 0);
  assert.ok(writes.includes("تعذر تأكيد وصول رسالتك، وقد تكون أُرسلت بالفعل. يرجى التحقق قبل إرسالها مرة أخرى."));
  const retry = render().props.onSubmit(event);
  assert.equal(pending.length, 2);
  pending[1].finish({ reference: "RCV-RETRY-ABCDEF", accessKey: "c".repeat(36), status: "open" });
  await retry;
  assert.equal(stored.length, 1);
});


test("contact form explains rate limits in either language and preserves drafts for later retry", async () => {
  for (const locale of ["ar", "en"]) {
    const { render, pending, stored, editMessage } = contactHarness({ locale });
    const event = { preventDefault() {} };
    const draft = locale === "ar" ? "رسالة دعم صالحة" : "A valid support message";
    editMessage(draft);
    for (const raw of [false, true]) {
      const request = render().props.onSubmit(event);
      const response = pending.at(-1);
      if (raw) response.finishRaw("Upstream rate limit", 429);
      else response.finish({ error: "Too many requests.", code: "rate_limited" }, 429);
      await request;
      const tree = render();
      const alert = findAssistantElement(tree, (node) => node.props.role === "alert");
      assert.match(alert.props.children, locale === "ar" ? /يرجى الانتظار قبل إعادة المحاولة/ : /Please wait before trying again/);
      assert.equal(tree.props["aria-busy"], false);
      assert.equal(findAssistantElement(tree, (node) => node.props.maxLength === 1800).props.value, draft);
      assert.equal(stored.length, 0);
    }
    assert.equal(pending.length, 2, "no automatic retry");
    const retry = render().props.onSubmit(event);
    assert.equal(pending.length, 3);
    pending[2].finish({ reference: "RCV-RETRY-ABCDEF", accessKey: "a".repeat(36), status: "open" });
    await retry;
    assert.equal(stored.length, 1);
  }
});

test("contact errors localize known validation and never expose upstream or transport diagnostics", async () => {
  for (const locale of ["ar", "en"]) {
    const { render, pending, stored, editMessage } = contactHarness({ locale });
    const draft = locale === "ar" ? "رسالة دعم صالحة" : "A valid support message";
    editMessage(draft);
    const fallback = locale === "ar" ? "تعذر إرسال رسالتك." : "Your message could not be sent.";
    const uncertain = locale === "ar" ? "تعذر تأكيد وصول رسالتك، وقد تكون أُرسلت بالفعل. يرجى التحقق قبل إرسالها مرة أخرى." : "We could not confirm whether your message was received. It may already have been sent. Check before sending it again.";
    const cases = [
      [(r) => r.finish({ error: "Please enter a valid name." }, 400), locale === "ar" ? "يرجى إدخال اسم صالح." : "Please enter a valid name."],
      [(r) => r.finish({ error: "Please enter a valid email address." }, 400), locale === "ar" ? "يرجى إدخال بريد إلكتروني صالح." : "Please enter a valid email address."],
      [(r) => r.finish({ error: "Question must be between 10 and 2,000 characters." }, 400), locale === "ar" ? "يرجى التحقق من طول الرسالة والأحرف المستخدمة." : "Please check your message length and characters."],
      [(r) => r.finish({ error: "private upstream diagnostic" }, 400), fallback],
      [(r) => r.finish({ error: "private upstream timeout" }, 408), uncertain],
      [(r) => r.finishRaw("<html>private upstream timeout</html>", 408), uncertain],
      [(r) => r.finish({ error: "Please enter a valid name." }, 503), uncertain],
      [(r) => r.finishRaw("<html>private upstream diagnostic</html>", 502), uncertain],
      [(r) => r.finishRaw("<html>private upstream diagnostic</html>", 201), uncertain],
      [(r) => r.finishRaw(null, 204), uncertain],
      [(r) => r.finishRaw("<html>private upstream diagnostic</html>", 400), fallback],
      [(r) => r.fail(new Error("private transport diagnostic")), uncertain],
    ];
    for (const [finish, expected] of cases) {
      const sent = render().props.onSubmit({ preventDefault() {} });
      finish(pending.at(-1));
      await sent;
      const tree = render();
      assert.equal(findAssistantElement(tree, (node) => node.props.role === "alert").props.children, expected);
      assert.equal(tree.props["aria-busy"], false);
      assert.equal(findAssistantElement(tree, (node) => node.props.maxLength === 1800).props.value, draft);
      assert.equal(stored.length, 0);
    }
    assert.equal(pending.length, cases.length, "no automatic retries");
    const retry = render().props.onSubmit({ preventDefault() {} });
    pending.at(-1).finish({ reference: "RCV-RETRY-ABCDEF", accessKey: "a".repeat(36), status: "open" });
    await retry;
    assert.equal(stored.length, 1);
  }
});

test("contact form warns about uncertain delivery without saving unconfirmed or malformed credentials", async () => {
  const { render, pending, stored, writes } = contactHarness();
  const event = { preventDefault() {} };
  const valid = { reference: "RCV-CONTACT-ABCDEF", accessKey: "a".repeat(36), status: "open" };
  for (const [payload, status] of [
    [null, 201],
    [{ ...valid, reference: { id: "RCV-CONTACT-ABCDEF" } }, 201],
    [{ ...valid, reference: "RCV-CONTACT" }, 201],
    [{ ...valid, accessKey: "short" }, 201],
    [{ ...valid, accessKey: 123 }, 201],
    [{ ...valid, status: "answered" }, 201],
    [{ reference: valid.reference, accessKey: valid.accessKey }, 201],
    [valid, 200],
    [null, 503],
  ]) {
    const submit = render().props.onSubmit;
    const before = writes.length;
    const request = submit(event);
    pending.at(-1).finish(payload, status);
    await request;
    assert.equal(stored.length, 0);
    assert.ok(writes.slice(before).includes("تعذر تأكيد وصول رسالتك، وقد تكون أُرسلت بالفعل. يرجى التحقق قبل إرسالها مرة أخرى."));
    assert.equal(typeof render().props.onSubmit, "function");
  }
  const retry = render().props.onSubmit(event);
  pending.at(-1).finish(valid, 201);
  await retry;
  assert.equal(stored.length, 1);
  assert.equal(stored[0][1].reference, valid.reference);
  assert.equal(stored[0][1].accessKey, valid.accessKey);
  assert.equal(stored[0][1].status, "open");
  assert.equal(render().props.onSubmit, undefined);
});

test("contact form protects every editable field during a pending ticket and preserves it on failure", async () => {
  const { render, pending, stored } = contactHarness();
  const event = { preventDefault() {} };
  const find = (tree, predicate) => {
    const node = findAssistantElement(tree, predicate);
    assert.ok(node);
    return node.props;
  };
  const fields = (tree) => [
    find(tree, (node) => node.props.placeholder === "اكتب اسمك"),
    find(tree, (node) => node.props.type === "email"),
    find(tree, (node) => typeof node.props.onValueChange === "function"),
    find(tree, (node) => node.props.placeholder === "اكتب ما تحتاج إليه"),
    find(tree, (node) => node.type === "input" && node.props.tabIndex === -1),
  ];
  const edit = (field, value) => field.onValueChange
    ? field.onValueChange(value)
    : field.onChange({ target: { value } });
  const values = ["Test Sender", "test@example.org", "Technical support", "My original support message", ""];
  fields(render()).forEach((field, i) => edit(field, values[i]));
  const before = render();
  const staleFields = fields(before);
  const submission = before.props.onSubmit(event);
  // Even queued callbacks from before the disabled rerender cannot mutate the draft.
  staleFields.forEach((field) => edit(field, "changed"));
  const busy = render();
  assert.equal(busy.props["aria-busy"], true);
  assert.ok(fields(busy).every((field) => field.disabled === true));
  assert.deepEqual(fields(busy).map((field) => field.value), values);
  assert.equal(pending[0].body.question, "[Technical support] My original support message");
  pending[0].finish({ error: "unavailable" }, 503);
  await submission;
  const failed = render();
  assert.equal(failed.props["aria-busy"], false);
  assert.ok(fields(failed).every((field) => field.disabled === false));
  assert.deepEqual(fields(failed).map((field) => field.value), values);
  assert.equal(stored.length, 0);
  edit(fields(failed)[3], "My revised support message");
  const retry = render().props.onSubmit(event);
  assert.equal(pending[1].body.question, "[Technical support] My revised support message");
  pending[1].finish({ reference: "RCV-RETRY-ABCDEF", accessKey: "c".repeat(36), status: "open" });
  await retry;
  assert.equal(stored[0][1].question, "[Technical support] My revised support message");
});

function findAssistantElement(node, predicate) {
  if (!React.isValidElement(node)) return undefined;
  if (predicate(node)) return node;
  for (const child of React.Children.toArray(node.props.children)) {
    const found = findAssistantElement(child, predicate);
    if (found) return found;
  }
}

async function createAssistantTicket(harness, reference) {
  const question = harness.ask("أحتاج مساعدة بشأن التقرير");
  harness.pending.at(-1).finish({ answered: false, confidence: 0, language: "ar" });
  await question;
  const form = findAssistantElement(harness.render(), (node) =>
    node.type === "form" && node.props.className.includes("space-y-3"));
  assert.ok(form);
  const sending = form.props.onSubmit({ preventDefault() {} });
  assert.equal(harness.pending.at(-1).url, "/api/support/tickets");
  harness.pending.at(-1).finish({ reference, accessKey: "a".repeat(36), status: "open" }, 201);
  await sending;
}

function startAssistantTicketCheck(harness, reference, accessKey = "a".repeat(36)) {
  const button = findAssistantElement(harness.render(), (node) =>
    node.props.variant === "outline" && typeof node.props.onClick === "function");
  assert.ok(button);
  button.props.onClick();
  const request = harness.pending.at(-1);
  assert.equal(request.url, "/api/support/tickets/status");
  assert.deepEqual(request.body, { reference, accessKey });
  return request;
}

const settleAssistantFetch = () => new Promise((resolve) => setImmediate(resolve));

test("assistant sends only the source path and origin-only referrers for private support requests", async () => {
  const h = assistantHarness(undefined, undefined, { search: "?scan=private-report&token=private-token" });
  const reference = "RCV-PRIVATE-ABCDEF";
  await createAssistantTicket(h, reference);
  assert.equal(h.pending[1].body.pageUrl, "/ar/contact");
  assert.doesNotMatch(JSON.stringify(h.pending[1].body), /private-report|private-token/);
  startAssistantTicketCheck(h, reference).finish({ publicId: reference, status: "open", humanReply: null, updatedAt: "2026-12-02 10:00:00" });
  await settleAssistantFetch();
  assert.deepEqual(h.pending.map(({ url, referrerPolicy, redirect }) => [url, referrerPolicy, redirect]), [
    ["/api/assistant", "origin", "error"],
    ["/api/support/tickets", "origin", "error"],
    ["/api/support/tickets/status", "origin", "error"],
  ]);
});

test("contact submissions preserve their canonical language source with an origin-only referrer", async () => {
  for (const locale of ["ar", "en"]) {
    const h = contactHarness({ locale });
    const submitted = h.render().props.onSubmit({ preventDefault() {} });
    assert.equal(h.pending[0].referrerPolicy, "origin");
    assert.equal(h.pending[0].redirect, "error");
    assert.equal(h.pending[0].body.pageUrl, locale === "ar" ? "/ar/contact" : "/contact");
    assert.equal(h.pending[0].body.question, "[Product & sales] A valid support message");
    h.pending[0].finish({ reference: "RCV-PRIVATE-ABCDEF", accessKey: "a".repeat(36), status: "open" });
    await submitted;
    assert.equal(h.stored.length, 1);
  }
});

test("contact form rejects redirected private submissions without automatic retry", async () => {
  for (const locale of ["ar", "en"]) {
    const h = contactHarness({ locale });
    const event = { preventDefault() {} };
    const submitted = h.render().props.onSubmit(event);
    assert.equal(h.pending[0].redirect, "error");
    h.pending[0].fail(new TypeError("Unexpected redirect to private.example"));
    await submitted;
    assert.equal(h.pending.length, 1);
    assert.equal(h.stored.length, 0);
    assert.ok(h.writes.includes(locale === "ar"
      ? "تعذر تأكيد وصول رسالتك، وقد تكون أُرسلت بالفعل. يرجى التحقق قبل إرسالها مرة أخرى."
      : "We could not confirm whether your message was received. It may already have been sent. Check before sending it again."));
    assert.doesNotMatch(JSON.stringify(h.writes), /private\.example/);
    const retry = h.render().props.onSubmit(event);
    assert.equal(h.pending.length, 2);
    assert.deepEqual(h.pending[1].body, h.pending[0].body);
    h.pending[1].finish({ reference: "RCV-RETRY-ABCDEF", accessKey: "a".repeat(36), status: "open" });
    await retry;
    assert.equal(h.stored.length, 1);
  }
});

test("assistant does not restore an old ticket after a newer ticket is created", async () => {
  const harness = assistantHarness();
  await createAssistantTicket(harness, "RCV-OLD-AAAAAA");
  const old = startAssistantTicketCheck(harness, "RCV-OLD-AAAAAA");
  await createAssistantTicket(harness, "RCV-NEW-BBBBBB");
  const count = harness.writes.length;
  old.finish({ publicId: "RCV-OLD-AAAAAA", status: "answered", humanReply: "رد قديم", updatedAt: "2026-11-26 09:00:00" });
  await settleAssistantFetch();
  assert.equal(harness.writes.length, count);
  assert.equal(harness.stored.length, 2);
  assert.equal(harness.stored.at(-1)[1].reference, "RCV-NEW-BBBBBB");
  const current = startAssistantTicketCheck(harness, "RCV-NEW-BBBBBB");
  current.finish({ publicId: "RCV-NEW-BBBBBB", status: "answered", humanReply: "رد جديد", updatedAt: "2026-11-26 09:00:00" });
  await settleAssistantFetch();
  assert.equal(harness.stored.at(-1)[1].humanReply, "رد جديد");
  assert.equal(harness.stored.at(-1)[1].reference, "RCV-NEW-BBBBBB");
});

test("contact form notifies the mounted assistant only after saving confirmed credentials", async () => {
  const { render, pending, events } = contactHarness();
  const event = { preventDefault() {} };
  const invalid = render().props.onSubmit(event);
  pending.at(-1).finish({ reference: "RCV-CONTACT-ABCDEF", accessKey: "invalid", status: "open" });
  await invalid;
  assert.equal(events.length, 0);
  const valid = render().props.onSubmit(event);
  pending.at(-1).finish({ reference: "RCV-CONTACT-ABCDEF", accessKey: "a".repeat(36), status: "open" });
  await valid;
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "recomvia-support-ticket-created");
  assert.equal(events[0].saved.reference, "RCV-CONTACT-ABCDEF");
});

test("mounted assistant replaces a ticket from contact and ignores its old pending reply", async () => {
  const harness = assistantHarness();
  const cleanup = harness.restoreTicket();
  await createAssistantTicket(harness, "RCV-OLD-AAAAAA");
  const old = startAssistantTicketCheck(harness, "RCV-OLD-AAAAAA");
  const before = harness.writes.length;
  harness.contactTicket("{invalid json");
  assert.equal(harness.writes.length, before);
  const contact = { reference: "RCV-CONTACT-BBBBBB", accessKey: "a".repeat(36), question: "Contact question", status: "open" };
  harness.contactTicket(JSON.stringify(contact));
  const current = startAssistantTicketCheck(harness, contact.reference);
  const count = harness.writes.length;
  old.finish({ publicId: "RCV-OLD-AAAAAA", status: "answered", humanReply: "Old reply", updatedAt: "2026-11-29 09:00:00" });
  await settleAssistantFetch();
  assert.equal(harness.writes.length, count);
  assert.equal(harness.stored.length, 1, "stale reply must not overwrite the contact ticket");
  current.finish({ publicId: contact.reference, status: "answered", humanReply: "New reply", updatedAt: "2026-11-29 09:00:00" });
  await settleAssistantFetch();
  assert.equal(harness.stored.at(-1)[1].reference, contact.reference);
  assert.equal(harness.stored.at(-1)[1].humanReply, "New reply");
  cleanup();
  const after = harness.writes.length;
  harness.contactTicket(JSON.stringify({ ...contact, reference: "RCV-OTHER-CCCCCC" }));
  assert.equal(harness.writes.length, after);
});

test("assistant ignores obsolete ticket status errors and preserves the latest loading state", async () => {
  const harness = assistantHarness();
  await createAssistantTicket(harness, "RCV-OLD-AAAAAA");
  const old = startAssistantTicketCheck(harness, "RCV-OLD-AAAAAA");
  await createAssistantTicket(harness, "RCV-NEW-BBBBBB");
  const current = startAssistantTicketCheck(harness, "RCV-NEW-BBBBBB");
  const count = harness.writes.length;
  old.finish({ error: "obsolete failure" }, 503);
  await settleAssistantFetch();
  assert.equal(harness.writes.length, count);
  current.finish({ error: "current failure" }, 503);
  await settleAssistantFetch();
  assert.deepEqual(harness.writes.slice(count), ["unavailable", false]);
  assert.equal(harness.stored.at(-1)[1].reference, "RCV-NEW-BBBBBB");
});


test("assistant escalation sends one ticket even before rerender and after success", async () => {
  const harness = assistantHarness();
  const question = harness.ask("أحتاج مساعدة بشأن التقرير");
  harness.pending.at(-1).finish({ answered: false, confidence: 0, language: "ar" });
  await question;
  const form = findAssistantElement(harness.render(), (node) =>
    node.type === "form" && node.props.className.includes("space-y-3"));
  assert.ok(form);
  const event = { preventDefault() {} };
  const first = form.props.onSubmit(event);
  await form.props.onSubmit(event);
  assert.equal(harness.pending.filter((entry) => entry.url === "/api/support/tickets").length, 1);
  harness.pending.at(-1).finish({ reference: "RCV-ONE-CCCCCC", accessKey: "a".repeat(36), status: "open" }, 201);
  await first;
  await form.props.onSubmit(event);
  assert.equal(harness.pending.filter((entry) => entry.url === "/api/support/tickets").length, 1);
  assert.equal(harness.stored.length, 1);
  await createAssistantTicket(harness, "RCV-NEXT-DDDDDD");
  assert.equal(harness.stored.length, 2, "a new question may create a new ticket");
});

test("assistant confirms a ticket and keeps session tracking available when storage fails", async () => {
  let blocked = true;
  const h = assistantHarness(undefined, undefined, { storageFails: () => blocked });
  const reference = "RCV-SESSION-ABCDEF";
  const status = () => findAssistantElement(h.render(), (node) =>
    node.props.role === "status" && typeof node.props.children === "string");
  await createAssistantTicket(h, reference);
  assert.equal(h.stored.length, 0);
  assert.match(status().props.children, /could not save the latest ticket details/);
  assert.ok(findAssistantElement(h.render(), (node) => node.props.children === reference));
  assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert"), undefined);
  assert.equal(findAssistantElement(h.render(), (node) => node.props.children === "a".repeat(36)), undefined);
  assert.equal(findAssistantElement(h.render(), (node) =>
    node.type === "form" && node.props.className.includes("space-y-3")), undefined);

  startAssistantTicketCheck(h, reference).finish({ publicId: reference, status: "answered", humanReply: "Verified reply", updatedAt: "2026-12-02 10:00:00" });
  await settleAssistantFetch();
  assert.ok(findAssistantElement(h.render(), (node) => node.props.children === "Verified reply"));
  assert.match(status().props.children, /could not save/);
  assert.equal(h.stored.length, 0);

  blocked = false;
  startAssistantTicketCheck(h, reference).finish({ publicId: reference, status: "answered", humanReply: "Verified reply", updatedAt: "2026-12-02 10:00:00" });
  await settleAssistantFetch();
  assert.equal(h.stored.length, 1);
  assert.match(status().props.children, /private access key is stored/);
  assert.equal(h.pending.filter((entry) => entry.url === "/api/support/tickets").length, 1);
});

test("assistant clears a failed storage warning when a new stored ticket replaces the session ticket", async () => {
  const h = assistantHarness(undefined, undefined, { storageFails: () => true });
  const cleanup = h.restoreTicket();
  await createAssistantTicket(h, "RCV-SESSION-ABCDEF");
  const status = () => findAssistantElement(h.render(), (node) =>
    node.props.role === "status" && typeof node.props.children === "string");
  assert.match(status().props.children, /could not save/);
  h.contactTicket(JSON.stringify({ reference: "RCV-CONTACT-ABCDEF", accessKey: "b".repeat(36), question: "New support request", status: "open" }));
  assert.match(status().props.children, /private access key is stored/);
  assert.ok(findAssistantElement(h.render(), (node) => node.props.children === "RCV-CONTACT-ABCDEF"));
  cleanup();
});

test("assistant escalation releases its lock after a rejected request", async () => {
  const harness = assistantHarness();
  const question = harness.ask("أحتاج مساعدة بشأن التقرير");
  harness.pending.at(-1).finish({ answered: false, confidence: 0, language: "ar" });
  await question;
  const form = findAssistantElement(harness.render(), (node) =>
    node.type === "form" && node.props.className.includes("space-y-3"));
  assert.ok(form);
  const event = { preventDefault() {} };
  const first = form.props.onSubmit(event);
  harness.pending.at(-1).finish({ error: "temporarily unavailable" }, 503);
  await first;
  assert.equal(harness.stored.length, 0);
  const retry = form.props.onSubmit(event);
  assert.equal(harness.pending.filter((entry) => entry.url === "/api/support/tickets").length, 2);
  harness.pending.at(-1).finish({ reference: "RCV-RETRY-EEEEEE", accessKey: "a".repeat(36), status: "open" }, 201);
  await retry;
  assert.equal(harness.stored.length, 1);
});

test("assistant escalation localizes safe failures without leaking diagnostics or losing drafts", async () => {
  for (const [language, question] of [
    ["en", "Please help with my report"],
    ["ar", "أحتاج مساعدة بشأن التقرير"],
  ]) {
    const h = assistantHarness();
    const asking = h.ask(question);
    h.pending.at(-1).finish({ answered: false, confidence: 0, language });
    await asking;
    const arabic = language === "ar";
    const fallback = arabic ? "تعذر إرسال طلب الدعم." : "The support request could not be sent.";
    const uncertain = arabic ? "تعذر تأكيد وصول طلب الدعم، وربما تم تسجيله بالفعل؛ تحقق قبل إعادة الإرسال." : "We could not confirm whether your support request was received. It may already have been saved; check before resending.";
    const limited = arabic ? "تم تجاوز حد طلبات الدعم، يرجى الانتظار قبل إعادة المحاولة." : "Too many support requests. Please wait before trying again.";
    const cases = [
      [(r) => r.finish({ error: "Please enter a valid name." }, 400), arabic ? "يرجى إدخال اسم صالح." : "Please enter a valid name."],
      [(r) => r.finish({ error: "Please enter a valid email address." }, 400), arabic ? "يرجى إدخال بريد إلكتروني صالح." : "Please enter a valid email address."],
      [(r) => r.finish({ error: "Question must be between 10 and 2,000 characters." }, 400), arabic ? "يرجى التحقق من طول السؤال والأحرف المستخدمة." : "Please check your question length and characters."],
      [(r) => r.finish({ error: "private upstream diagnostic" }, 400), fallback],
      [(r) => r.finish({ error: "Please enter a valid name." }, 408), uncertain],
      [(r) => r.finishResponse(new Response("private proxy timeout", { status: 408 })), uncertain],
      [(r) => r.finish({ error: "Please enter a valid name." }, 503), uncertain],
      [(r) => r.finishResponse(new Response("private proxy diagnostic", { status: 502 })), uncertain],
      [(r) => r.finishResponse(new Response("private malformed body", { status: 201 })), uncertain],
      [(r) => r.fail(new Error("private transport diagnostic")), uncertain],
      [(r) => r.finishResponse(new Response(null, { status: 204 })), uncertain],
      [(r) => r.finishResponse(new Response("private malformed rejection", { status: 400 })), fallback],
      [(r) => r.finish({ error: "private rate diagnostic" }, 429), limited],
      [(r) => r.finishResponse(new Response("private proxy diagnostic", { status: 429 })), limited],
      [(r) => r.finish({ reference: "invalid", accessKey: "a".repeat(36), status: "open" }, 201), uncertain],
    ];
    const find = (predicate) => findAssistantElement(h.render(), predicate);
    const form = () => find((node) => node.type === "form" && node.props.className.includes("space-y-3"));
    const draft = () => find((node) => node.props.maxLength === 2000);
    const edited = question + "!";
    draft().props.onChange({ target: { value: edited } });
    for (const [finish, expected] of cases) {
      const send = form().props.onSubmit({ preventDefault() {} });
      finish(h.pending.at(-1));
      await send;
      assert.equal(find((node) => node.props.role === "alert").props.children, expected);
      assert.equal(form().props["aria-busy"], false);
      assert.equal(draft().props.value, edited);
      assert.equal(h.stored.length, 0);
    }
    assert.equal(h.pending.filter((entry) => entry.url === "/api/support/tickets").length, cases.length);
    const retry = form().props.onSubmit({ preventDefault() {} });
    assert.equal(h.pending.at(-1).body.question, edited);
    h.pending.at(-1).finish({ reference: "RCV-RETRY-ABCDEF", accessKey: "a".repeat(36), status: "open" }, 201);
    await retry;
    assert.equal(h.stored.length, 1);
    assert.equal(find((node) => node.props.role === "alert"), undefined);
    assert.equal(form(), undefined);
  }
});

test("assistant escalation rejects invalid drafts locally and permits bilingual boundary recovery", async () => {
  for (const [language, question] of [
    ["en", "Please help with my report"],
    ["ar", "أحتاج مساعدة بشأن التقرير"],
  ]) {
    const h = assistantHarness();
    const asking = h.ask(question);
    h.pending.at(-1).finish({ answered: false, confidence: 0, language });
    await asking;
    const find = (predicate) => findAssistantElement(h.render(), predicate);
    const form = () => find((node) => node.type === "form" && node.props.className.includes("space-y-3"));
    const draft = () => find((node) => node.props.maxLength === 2000);
    const expected = language === "ar" ? "يرجى التحقق من طول السؤال والأحرف المستخدمة." : "Please check your question length and characters.";
    const event = { preventDefault() {} };
    for (const invalid of [" ".repeat(20), "  123456789  ", "x".repeat(2001), "\ufeff" + question, question + "\u202e", question + "\u0000", "\u061c" + question, "\ud800" + question, question + "\udfff", question + "\ud800x"]) {
      draft().props.onChange({ target: { value: invalid } });
      await form().props.onSubmit(event);
      assert.equal(h.pending.filter((entry) => entry.url === "/api/support/tickets").length, 0);
      assert.equal(h.stored.length, 0);
      assert.equal(form().props["aria-busy"], false);
      assert.equal(draft().props.value, invalid);
      assert.equal(find((node) => node.props.role === "alert").props.children, expected);
    }
    const valid = (question + " 📊 𐐀\n").padEnd(2000, language === "ar" ? "ع" : "x");
    draft().props.onChange({ target: { value: valid } });
    const send = form().props.onSubmit(event);
    assert.equal(h.pending.filter((entry) => entry.url === "/api/support/tickets").length, 1);
    assert.equal(h.pending.at(-1).body.question, valid);
    h.pending.at(-1).finish({ reference: "RCV-VALID-ABCDEF", accessKey: "a".repeat(36), status: "open" }, 201);
    await send;
    assert.equal(h.stored.length, 1);
    assert.equal(form(), undefined);
    assert.equal(find((node) => node.props.role === "alert"), undefined);
  }
});

test("assistant escalation deadline releases stalled headers and body without losing the draft or storing late tickets", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    for (const [language, question] of [
      ["en", "Please help with my report"],
      ["ar", "أحتاج مساعدة بشأن التقرير"],
    ]) {
      for (const phase of ["headers", "body"]) {
        const h = assistantHarness();
        const asking = h.ask(question);
        h.pending.at(-1).finish({ answered: false, confidence: 0, language });
        await asking;
        const find = (predicate) => findAssistantElement(h.render(), predicate);
        const form = () => find((node) => node.type === "form" && node.props.className.includes("space-y-3"));
        const draft = () => find((node) => node.props.maxLength === 2000);
        const edited = question + "!";
        draft().props.onChange({ target: { value: edited } });
        const event = { preventDefault() {} };
        const send = form().props.onSubmit(event);
        const request = h.pending.at(-1);
        let finishBody;
        let bodyReads = 0;
        const late = { reference: "RCV-LATE-ABCDEF", accessKey: "a".repeat(36), status: "open" };
        const response = { ok: true, status: 201, json: () => {
          bodyReads++;
          return new Promise((resolve) => { finishBody = resolve; });
        } };
        if (phase === "body") {
          request.finishResponse(response);
          await Promise.resolve();
          assert.equal(bodyReads, 1);
        }
        t.mock.timers.tick(9_999);
        assert.equal(request.signal.aborted, false);
        assert.equal(form().props["aria-busy"], true);
        t.mock.timers.tick(1);
        await send;
        assert.equal(request.signal.aborted, true);
        assert.equal(form().props["aria-busy"], false);
        assert.equal(draft().props.value, edited);
        assert.match(find((node) => node.props.role === "alert").props.children,
          language === "ar" ? /ربما تم تسجيله بالفعل/ : /may already have been saved/);
        assert.equal(h.stored.length, 0);
        assert.equal(h.pending.filter((entry) => entry.url === "/api/support/tickets").length, 1);
        const retry = form().props.onSubmit(event);
        const current = h.pending.at(-1);
        assert.equal(current.body.question, edited);
        current.finish({ reference: "RCV-NEW-ABCDEF", accessKey: "b".repeat(36), status: "open" }, 201);
        await retry;
        if (phase === "body") finishBody(late);
        else request.finishResponse(response);
        await settleAssistantFetch();
        assert.equal(bodyReads, phase === "body" ? 1 : 0);
        assert.equal(h.stored.length, 1);
        assert.equal(h.stored[0][1].reference, "RCV-NEW-ABCDEF");
        t.mock.timers.tick(10_000);
        assert.equal(current.signal.aborted, false, "confirmed submission clears its deadline");
      }
    }
  } finally {
    t.mock.timers.reset();
  }
});

test("completed escalation does not dismiss a newer unanswered question", async () => {
  const harness = assistantHarness();
  const question = harness.ask("أحتاج مساعدة بشأن التقرير");
  harness.pending.at(-1).finish({ answered: false, confidence: 0, language: "ar" });
  await question;
  const form = findAssistantElement(harness.render(), (node) =>
    node.type === "form" && node.props.className.includes("space-y-3"));
  const first = form.props.onSubmit({ preventDefault() {} });
  const request = harness.pending.at(-1);
  const newer = harness.ask("لدي سؤال آخر حول حسابي");
  harness.pending.at(-1).finish({ answered: false, confidence: 0, language: "ar" });
  await newer;
  request.finish({ reference: "RCV-OLD-AAAAAA", accessKey: "a".repeat(36), status: "open" }, 201);
  await first;
  assert.ok(findAssistantElement(harness.render(), (node) =>
    node.type === "form" && node.props.className.includes("space-y-3")));
  assert.equal(harness.stored.at(-1)[1].reference, "RCV-OLD-AAAAAA");
});


function staffReplyHarness(questionForTicket = (id) => "Question " + id, ticketRows = [{ id: 1 }, { id: 2 }]) {
  const state = [];
  const refs = [];
  const pending = [];
  let stateIndex = 0;
  let refIndex = 0;
  const fakeReact = {
    ...React,
    useState: (initial) => {
      const index = stateIndex++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => {
        state[index] = typeof value === "function" ? value(state[index]) : value;
      }];
    },
    useRef: (initial) => refs[refIndex++] ??= { current: initial },
    useMemo: (calculate) => calculate(),
  };
  const js = ts.transpileModule(source("app/support/inbox/support-inbox.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  const fakeFetch = (url, options) => new Promise((resolve, reject) => pending.push({
    url, body: JSON.parse(options.body), signal: options.signal,
    redirect: options.redirect, referrerPolicy: options.referrerPolicy,
    finish: (payload, status = 200) => resolve(Response.json(payload, { status })),
    finishResponse: (response) => resolve(response),
    raw: (body, status = 200) => resolve(new Response(body, { status })),
    fail: (error) => reject(error),
  }));
  const inboxMocks = {
    ...mocks,
    react: fakeReact,
    "@/components/ui/badge": { Badge: wrap },
    "@/components/ui/table": Object.fromEntries(["Table", "TableBody", "TableCell", "TableHead", "TableHeader", "TableRow"].map((key) => [key, wrap])),
    "@/components/ui/dialog": { ...mocks["@/components/ui/dialog"], DialogFooter: wrap },
    "@/components/ui/textarea": { Textarea: wrap },
  };
  new Function("require", "module", "exports", "fetch", js)((id) =>
    inboxMocks[id] ?? require(id), loadedModule, loadedModule.exports, fakeFetch);
  const initialTickets = ticketRows.map((row) => ({
    id: row.id, publicId: "RCV-" + row.id, requesterName: "Test", requesterEmail: "test@example.org",
    question: questionForTicket(row.id), status: "open", pageUrl: "/contact",
    createdAt: "2026-11-25T00:00:00Z",
    ...row,
  }));
  const render = () => {
    stateIndex = 0;
    refIndex = 0;
    return loadedModule.exports.SupportInbox({ initialTickets });
  };
  const element = (predicate) => {
    const found = findAssistantElement(render(), predicate);
    assert.ok(found);
    return found.props;
  };
  // Ticket buttons appear in the same order as the two open tickets.
  const ticketButton = (index) => {
    const buttons = [];
    function walk(node) {
      if (!React.isValidElement(node)) return;
      if (node.type === Button && node.props.className?.includes("rounded-xl font-bold")) buttons.push(node.props);
      React.Children.toArray(node.props.children).forEach(walk);
    }
    walk(render());
    assert.ok(buttons[index]);
    return buttons[index];
  };
  const editor = () => element((node) => node.props.placeholder === "Write a clear, complete human reply…");
  const dialog = () => element((node) => typeof node.props.onOpenChange === "function");
  const publish = () => element((node) => node.type === Button && node.props.className === "rounded-xl bg-blue-600 font-bold");
  const cancel = () => element((node) => node.type === Button && node.props.children === "Cancel");
  const filterButton = (value) => element((node) => node.type === Button && node.props.children === value);
  const summary = () => element((node) => node.props.role === "status");
  const ticketOrder = () => {
    const ids = [];
    function walk(node) {
      if (!React.isValidElement(node)) return;
      if (node.type === "p" && node.props.className === "font-mono text-xs font-bold text-blue-700") ids.push(node.props.children);
      React.Children.toArray(node.props.children).forEach(walk);
    }
    walk(render());
    return ids;
  };
  return { pending, ticketButton, editor, dialog, publish, cancel, filterButton, summary, element, ticketOrder };
}

test("staff reply saves only once and keeps the selected draft while the request is pending", async () => {
  const harness = staffReplyHarness();
  harness.ticketButton(0).onClick();
  harness.editor().onChange({ target: { value: "رد واضح للعميل" } });
  const submit = harness.publish().onClick;
  submit();
  submit();
  assert.equal(harness.pending.length, 1);
  assert.deepEqual(harness.pending[0].body, { reply: "رد واضح للعميل" });
  assert.equal(harness.pending[0].url, "/api/support/tickets/1/reply");
  assert.equal(harness.editor().disabled, true);
  harness.cancel().onClick();
  harness.dialog().onOpenChange(false);
  harness.ticketButton(1).onClick();
  harness.editor().onChange({ target: { value: "Unintended edit" } });
  assert.equal(harness.dialog().open, true);
  assert.equal(harness.editor().value, "رد واضح للعميل");
  harness.pending[0].finish({ ok: true, status: "answered", ticketId: 1 });
  await settleAssistantFetch();
  assert.equal(harness.dialog().open, false);
  submit();
  assert.equal(harness.pending.length, 1, "a stale callback cannot republish a completed reply");
});

test("staff reply blocks redirects and preserves confidential drafts on transport rejection", async () => {
  for (const draft of ["رد خاص للعميل", "Confidential customer reply"]) {
    const h = staffReplyHarness();
    h.ticketButton(0).onClick();
    h.editor().onChange({ target: { value: draft } });
    h.publish().onClick();
    const request = h.pending[0];
    assert.equal(request.redirect, "error");
    assert.equal(request.referrerPolicy, "origin");
    assert.deepEqual(request.body, { reply: draft });
    request.fail(new TypeError("Unexpected redirect to private proxy"));
    await settleAssistantFetch();
    assert.equal(h.pending.length, 1, "no automatic retry");
    assert.equal(h.dialog().open, true);
    assert.equal(h.editor().value, draft);
    assert.equal(h.editor().disabled, false);
    assert.doesNotMatch(h.element((node) => node.props.role === "alert").children, /private proxy/);
    h.publish().onClick();
    assert.equal(h.pending.length, 2);
    h.pending[1].finish({ ok: true, status: "answered", ticketId: 1 });
    await settleAssistantFetch();
    assert.equal(h.dialog().open, false);
  }
});

test("staff reply preserves the draft on failure and permits a deliberate retry", async () => {
  const harness = staffReplyHarness();
  harness.ticketButton(0).onClick();
  harness.editor().onChange({ target: { value: "  " } });
  harness.publish().onClick();
  assert.equal(harness.pending.length, 0);
  harness.editor().onChange({ target: { value: "A valid human reply" } });
  harness.publish().onClick();
  harness.pending[0].finish({ error: "temporary failure" }, 503);
  await settleAssistantFetch();
  assert.equal(harness.dialog().open, true);
  assert.equal(harness.editor().value, "A valid human reply");
  assert.equal(harness.editor().disabled, false);
  harness.publish().onClick();
  assert.equal(harness.pending.length, 2);
  harness.pending[1].finish({ ok: true, status: "answered", ticketId: 1 });
  await settleAssistantFetch();
  assert.equal(harness.dialog().open, false);
});

test("staff reply requires explicit confirmation and retains the draft for unconfirmed responses", async () => {
  const harness = staffReplyHarness();
  harness.ticketButton(0).onClick();
  const draft = "رد موثق للعميل";
  harness.editor().onChange({ target: { value: draft } });
  for (const [payload, status] of [
    [{}, 200], [null, 200], [{ ok: false, status: "answered" }, 200],
    [{ ok: true, status: "open", ticketId: 1 }, 200], [{ ok: true, status: "answered", ticketId: 1 }, 202],
    [{ ok: true, status: "answered" }, 200], [{ ok: true, status: "answered", ticketId: 2 }, 200],
    [{ ok: true, status: "answered", ticketId: "1" }, 200], [{ ok: true, status: "answered", ticketId: null }, 200],
    [{ error: { detail: "unexpected" } }, 503], [null, 503],
  ]) {
    harness.publish().onClick();
    harness.pending.at(-1).finish(payload, status);
    await settleAssistantFetch();
    assert.equal(harness.dialog().open, true);
    assert.equal(harness.editor().value, draft);
    assert.equal(harness.editor().disabled, false);
  }
  harness.publish().onClick();
  harness.pending.at(-1).finish({ ok: true, status: "answered", ticketId: 1 });
  await settleAssistantFetch();
  assert.equal(harness.dialog().open, false);
});

test("assistant rejects stale escalation forms even when the new question has the same text", async () => {
  const harness = assistantHarness();
  const question = "أحتاج مساعدة بشأن التقرير";
  const first = harness.ask(question);
  harness.pending.at(-1).finish({ answered: false, confidence: 0, language: "ar" });
  await first;
  const form = findAssistantElement(harness.render(), (node) =>
    node.type === "form" && node.props.className.includes("space-y-3"));
  assert.ok(form);
  const newer = harness.ask(question);
  const before = harness.pending.length;
  await form.props.onSubmit({ preventDefault() {} });
  assert.equal(harness.pending.length, before, "a stale form cannot send during a newer question");
  harness.pending.at(-1).finish({ answered: false, confidence: 0, language: "ar" });
  await newer;
  await form.props.onSubmit({ preventDefault() {} });
  assert.equal(harness.pending.length, before, "a stale form cannot send for a later result");
  const current = findAssistantElement(harness.render(), (node) =>
    node.type === "form" && node.props.className.includes("space-y-3"));
  assert.ok(current);
  const send = current.props.onSubmit({ preventDefault() {} });
  assert.equal(harness.pending.at(-1).url, "/api/support/tickets");
  harness.pending.at(-1).finish({ reference: "RCV-CURRENT-FFFFFF", accessKey: "a".repeat(36), status: "open" }, 201);
  await send;
  assert.equal(harness.stored.at(-1)[1].reference, "RCV-CURRENT-FFFFFF");
});

test("obsolete escalation failures do not overwrite a newer question and its support form", async () => {
  const harness = assistantHarness();
  const first = harness.ask("أحتاج مساعدة بشأن التقرير");
  harness.pending.at(-1).finish({ answered: false, confidence: 0, language: "ar" });
  await first;
  const form = findAssistantElement(harness.render(), (node) =>
    node.type === "form" && node.props.className.includes("space-y-3"));
  assert.ok(form);
  const send = form.props.onSubmit({ preventDefault() {} });
  const old = harness.pending.at(-1);
  const newer = harness.ask("سؤال آخر حول الحساب");
  harness.pending.at(-1).finish({ answered: false, confidence: 0, language: "ar" });
  await newer;
  const count = harness.writes.length;
  old.finish({ error: "obsolete escalation failure" }, 503);
  await send;
  assert.deepEqual(harness.writes.slice(count), [false]);
  const current = findAssistantElement(harness.render(), (node) =>
    node.type === "form" && node.props.className.includes("space-y-3"));
  assert.ok(current);
  const retry = current.props.onSubmit({ preventDefault() {} });
  assert.equal(harness.pending.at(-1).body.question, "سؤال آخر حول الحساب");
  harness.pending.at(-1).finish({ reference: "RCV-NEW-BBBBBB", accessKey: "a".repeat(36), status: "open" }, 201);
  await retry;
  assert.equal(harness.stored.length, 1);
});


function projectRenameHarness(language = "ar") {
  const state = [];
  const refs = [];
  const pending = [];
  let stateIndex = 0;
  let refIndex = 0;
  let refreshes = 0;
  const fakeReact = {
    ...React,
    useState: (initial) => {
      const index = stateIndex++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => {
        state[index] = typeof value === "function" ? value(state[index]) : value;
      }];
    },
    useRef: (initial) => refs[refIndex++] ??= { current: initial },
    useLayoutEffect: (effect) => effect(),
  };
  const js = ts.transpileModule(source("app/dashboard/project-slot-controls.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  const fakeFetch = (url, options) => {
    assert.equal(url, "/api/projects/rename");
    assert.equal(options.method, "POST");
    return new Promise((resolve, reject) => pending.push({
      body: JSON.parse(options.body),
      signal: options.signal,
      redirect: options.redirect,
      referrerPolicy: options.referrerPolicy,
      fail: reject,
      finishResponse: resolve,
      finish: (payload, status = 200) => resolve(Response.json(payload, { status })),
    }));
  };
  const projectMocks = {
    ...mocks, react: fakeReact,
    "next/navigation": { useRouter: () => ({ refresh: () => { refreshes++; } }) },
    "@/components/ui/input": { Input: wrap },
    "@/hooks/use-site-locale": { useSiteLocale: () => language },
  };
  new Function("require", "module", "exports", "fetch", js)((id) =>
    projectMocks[id] ?? require(id), loadedModule, loadedModule.exports, fakeFetch);
  let initialProjects = ["one", "two"].map((id) => ({
    id, displayName: id, withinPlanLimit: true, canRename: true, completedScans: 1,
    createdAt: "2026-11-25T00:00:00Z",
  }));
  const render = () => {
    stateIndex = 0;
    refIndex = 0;
    return loadedModule.exports.ProjectSlotControls({ initialProjects, projectLimit: 3, canMonitor: true });
  };
  const props = (predicate) => {
    const node = findAssistantElement(render(), predicate);
    assert.ok(node);
    return node.props;
  };
  const rename = (index = 0) => {
    const buttons = [];
    function walk(node) {
      if (!React.isValidElement(node)) return;
      if (node.type === Button && node.props.children === (language === "ar" ? "تعديل الاسم" : "Rename")) buttons.push(node.props);
      React.Children.toArray(node.props.children).forEach(walk);
    }
    walk(render());
    assert.ok(buttons[index]);
    return buttons[index];
  };
  return {
    pending, rename, render, refreshes: () => refreshes,
    refreshProjects: (update) => { initialProjects = initialProjects.map(update); },
    editor: () => props((node) => node.props.maxLength === 80),
    form: () => props((node) => node.type === "form"),
    cancel: () => props((node) => node.type === Button && node.props.children === (language === "ar" ? "إلغاء" : "Cancel")),
  };
}

test("project action accessible names identify the current project in both languages", () => {
  for (const language of ["ar", "en"]) {
    const h = projectRenameHarness(language);
    const rename = language === "ar" ? "تعديل الاسم" : "Rename";
    const report = language === "ar" ? "آخر تقرير" : "Latest report";
    const names = ["مشروع أول", "Second project"];
    h.refreshProjects((project) => ({
      ...project, displayName: names[project.id === "one" ? 0 : 1], latestScanId: project.id + "/report",
    }));
    const reportLink = (id) => findAssistantElement(h.render(), (node) =>
      node.props.href === "/report?scan=" + encodeURIComponent(id + "/report"))?.props;
    for (const [index, id] of ["one", "two"].entries()) {
      assert.equal(h.rename(index)["aria-label"], rename + ": " + names[index]);
      assert.equal(h.rename(index).children, rename);
      assert.equal(reportLink(id)["aria-label"], report + ": " + names[index]);
      assert.equal(reportLink(id).children, report);
    }
    h.refreshProjects((project) => project.id === "one"
      ? { ...project, displayName: "Updated مشروع", canRename: false } : project);
    assert.equal(reportLink("one")["aria-label"], report + ": Updated مشروع");
    assert.equal(h.rename()["aria-label"], rename + ": " + names[1]);
    assert.equal(h.pending.length, 0);
    assert.equal(h.refreshes(), 0);
  }
});

test("project slot usage describes occupied rather than available slots in both languages", () => {
  for (const language of ["ar", "en"]) {
    const h = projectRenameHarness(language);
    const expected = (used) => language === "ar"
      ? `الخانات المستخدمة في الباقة: ${used} من 3`
      : `${used} of 3 plan slots used`;
    const usage = () => findAssistantElement(h.render(), (node) =>
      node.type === "span" && node.props.className?.includes("bg-blue-50"))?.props.children;
    assert.equal(usage(), expected(2));
    h.refreshProjects((project) => ({ ...project, withinPlanLimit: project.id === "one" }));
    assert.equal(usage(), expected(1));
    h.refreshProjects((project) => ({ ...project, withinPlanLimit: false }));
    assert.equal(usage(), expected(0));
    assert.equal(h.pending.length, 0, "rendering usage must not send requests");
  }
});

test("project rename deadline preserves the draft and ignores late confirmations", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    for (const language of ["ar", "en"]) {
      for (const stallBody of [false, true]) {
        const h = projectRenameHarness(language);
        const event = { preventDefault() {} };
        const draft = "مشروع جديد";
        const confirmation = { projectId: "one", displayName: draft, projectKeyUnchanged: true, quotasReset: false };
        h.rename().onClick();
        h.editor().onChange({ target: { value: draft } });
        const save = h.form().onSubmit(event);
        const stalled = h.pending[0];
        let finishBody;
        const body = new Promise((resolve) => { finishBody = resolve; });
        let reads = 0;
        const lateResponse = { ok: true, json: () => { reads++; return body; } };
        if (stallBody) {
          stalled.finishResponse(lateResponse);
          await settleAssistantFetch();
          assert.equal(reads, 1);
        }
        t.mock.timers.tick(9_999);
        assert.equal(stalled.signal.aborted, false);
        assert.equal(h.editor().disabled, true);
        t.mock.timers.tick(1);
        await save;
        assert.equal(stalled.signal.aborted, true);
        assert.equal(h.editor().disabled, false);
        assert.equal(h.editor().value, draft);
        assert.equal(h.refreshes(), 0);
        assert.equal(h.pending.length, 1, "no automatic retry");
        const alert = findAssistantElement(h.render(), (node) => node.props.role === "alert");
        assert.match(alert.props.children, language === "ar" ? /ربما حُفظ الاسم بالفعل/ : /may already have been saved/);
        const retry = h.form().onSubmit(event);
        const current = h.pending[1];
        if (stallBody) finishBody(confirmation);
        else stalled.finishResponse(lateResponse);
        await settleAssistantFetch();
        assert.equal(reads, stallBody ? 1 : 0);
        assert.equal(h.refreshes(), 0);
        assert.equal(h.editor().disabled, true);
        current.finish(confirmation);
        await retry;
        assert.equal(h.refreshes(), 1);
        assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert"), undefined);
        assert.match(renderToStaticMarkup(h.render()), /مشروع جديد/);
        t.mock.timers.tick(10_000);
        assert.equal(current.signal.aborted, false, "success clears its deadline");
      }
    }
  } finally {
    t.mock.timers.reset();
  }
});

test("project rename serializes requests and protects the active draft from switching or editing", async () => {
  const h = projectRenameHarness();
  h.rename().onClick();
  h.editor().onChange({ target: { value: "مشروعي الجديد" } });
  const submit = h.form().onSubmit;
  const change = h.editor().onChange;
  const event = { preventDefault() {} };
  const first = submit(event);
  await submit(event);
  assert.equal(h.pending.length, 1);
  assert.deepEqual(h.pending[0].body, { projectId: "one", expectedName: "one", displayName: "مشروعي الجديد" });
  assert.equal(h.editor().disabled, true);
  assert.equal(h.rename().disabled, true);
  h.rename().onClick();
  h.cancel().onClick();
  change({ target: { value: "Unintended change" } });
  assert.equal(h.editor().value, "مشروعي الجديد");
  h.pending[0].finish({ projectId: "one", displayName: "مشروعي الجديد", projectKeyUnchanged: true, quotasReset: false });
  await first;
  assert.equal(h.refreshes(), 1);
  h.rename().onClick();
  assert.equal(h.editor().value, "مشروعي الجديد");
  await submit(event);
  assert.equal(h.pending.length, 1, "old edit callbacks cannot submit after reopening the same project");
});

test("private project rename rejects redirects, limits referrers and preserves the draft on transport failure", async () => {
  for (const language of ["ar", "en"]) {
    const h = projectRenameHarness(language);
    const draft = language === "ar" ? "مشروع خاص" : "Private project";
    h.rename().onClick();
    h.editor().onChange({ target: { value: draft } });
    const event = { preventDefault() {} };
    const first = h.form().onSubmit(event);
    const request = h.pending[0];
    assert.equal(request.redirect, "error");
    assert.equal(request.referrerPolicy, "origin");
    request.fail(new TypeError("Redirect blocked: private destination"));
    await first;
    assert.equal(h.pending.length, 1, "no automatic retry");
    assert.equal(h.refreshes(), 0);
    assert.equal(h.editor().disabled, false);
    assert.equal(h.editor().value, draft);
    const alert = findAssistantElement(h.render(), (node) => node.props.role === "alert");
    assert.match(alert.props.children, language === "ar" ? /تعذّر حفظ الاسم/ : /Could not save the name/);
    assert.doesNotMatch(alert.props.children, /private destination/);
    const retry = h.form().onSubmit(event);
    assert.equal(h.pending.length, 2);
    assert.equal(h.pending[1].redirect, "error");
    assert.equal(h.pending[1].referrerPolicy, "origin");
    h.pending[1].finish({ projectId: "one", displayName: draft, projectKeyUnchanged: true, quotasReset: false });
    await retry;
    assert.equal(h.refreshes(), 1);
  }
});

test("project rename preserves a failed draft and accepts an intentional retry", async () => {
  const h = projectRenameHarness();
  h.rename().onClick();
  h.editor().onChange({ target: { value: "اسم صالح" } });
  const event = { preventDefault() {} };
  const first = h.form().onSubmit(event);
  h.pending[0].finish({ code: "conflict" }, 409);
  await first;
  assert.equal(h.editor().disabled, false);
  assert.equal(h.editor().value, "اسم صالح");
  assert.equal(h.refreshes(), 0);
  const second = h.form().onSubmit(event);
  assert.equal(h.pending.length, 2);
  h.pending[1].finish({ projectId: "one", displayName: "اسم صالح", projectKeyUnchanged: true, quotasReset: false });
  await second;
  assert.equal(h.refreshes(), 1);
});


test("project rename rejects mismatched or malformed saved labels and accepts NFC confirmation", async () => {
  const h = projectRenameHarness();
  const draft = "  مشروع Cafe\u0301  ";
  const requested = draft.trim();
  const normalized = requested.normalize("NFC");
  assert.notEqual(requested, normalized);
  h.rename().onClick();
  h.editor().onChange({ target: { value: draft } });
  const event = { preventDefault() {} };
  const confirmation = { projectId: "one", projectKeyUnchanged: true, quotasReset: false };
  for (const displayName of [undefined, null, 123, {}, [normalized], "Different project", requested]) {
    const pending = h.form().onSubmit(event);
    h.pending.at(-1).finish({ ...confirmation, displayName });
    await pending;
    assert.equal(h.refreshes(), 0);
    assert.equal(h.editor().value, draft);
    assert.equal(h.editor().disabled, false);
  }
  const retry = h.form().onSubmit(event);
  assert.deepEqual(h.pending.at(-1).body, {
    projectId: "one", expectedName: "one", displayName: requested,
  });
  h.pending.at(-1).finish({ ...confirmation, displayName: normalized });
  await retry;
  assert.equal(h.refreshes(), 1);
  h.rename().onClick();
  assert.equal(h.editor().value, normalized);
});


test("project rename ignores obsolete cancel callbacks and preserves the active multilingual draft", () => {
  const h = projectRenameHarness();
  h.rename().onClick();
  const oldCancel = h.cancel().onClick;
  h.rename().onClick();
  h.editor().onChange({ target: { value: "مشروع Two" } });
  oldCancel();
  assert.equal(h.editor().value, "مشروع Two");
  const currentCancel = h.cancel().onClick;
  currentCancel();
  h.rename(1).onClick();
  h.editor().onChange({ target: { value: "مشروع جديد" } });
  currentCancel();
  assert.equal(h.editor().value, "مشروع جديد");
  h.cancel().onClick();
  assert.ok(!findAssistantElement(h.render(), (node) => node.type === "form"));
  assert.equal(h.pending.length, 0);
  assert.equal(h.refreshes(), 0);
});

test("project rename cannot submit an older value from the same edit session", async () => {
  const h = projectRenameHarness();
  const event = { preventDefault() {} };
  h.rename().onClick();
  h.editor().onChange({ target: { value: "Old draft" } });
  const obsoleteSubmit = h.form().onSubmit;
  const draft = "مشروع Cafe\u0301";
  h.editor().onChange({ target: { value: draft } });
  await obsoleteSubmit(event);
  assert.equal(h.pending.length, 0);
  assert.equal(h.editor().value, draft);
  assert.equal(h.refreshes(), 0);

  const submit = h.form().onSubmit(event);
  assert.equal(h.pending.length, 1);
  assert.deepEqual(h.pending[0].body, {
    projectId: "one", expectedName: "one", displayName: draft,
  });
  h.pending[0].finish({
    projectId: "one", displayName: draft.normalize("NFC"),
    projectKeyUnchanged: true, quotasReset: false,
  });
  await submit;
  assert.equal(h.refreshes(), 1);
});

test("project summaries adopt server refreshes after a confirmed rename", async () => {
  const h = projectRenameHarness();
  h.rename().onClick();
  h.editor().onChange({ target: { value: "Local saved name" } });
  const submit = h.form().onSubmit({ preventDefault() {} });
  h.pending[0].finish({ projectId: "one", displayName: "Local saved name", projectKeyUnchanged: true, quotasReset: false });
  await submit;
  assert.match(renderToStaticMarkup(h.render()), /Local saved name/);
  h.refreshProjects((project) => project.id === "one"
    ? { ...project, displayName: "New server name", monitoringState: "paused", completedScans: 7, withinPlanLimit: false }
    : project);
  const html = renderToStaticMarkup(h.render());
  assert.doesNotMatch(html, /Local saved name/);
  assert.match(html, /New server name/);
  assert.match(html, /متوقفة/);
  assert.match(html, /7 فحص مكتمل/);
  assert.match(html, /خارج الخانات النشطة/);
  h.rename().onClick();
  assert.equal(h.editor().value, "New server name");
  assert.equal(h.pending.length, 1);
});

test("project summary refresh keeps the draft but respects revoked rename permission", async () => {
  const h = projectRenameHarness();
  h.rename().onClick();
  h.editor().onChange({ target: { value: "مسودة المشروع" } });
  h.refreshProjects((project) => project.id === "one" ? { ...project, canRename: false } : project);
  assert.equal(h.editor().value, "مسودة المشروع");
  await h.form().onSubmit({ preventDefault() {} });
  assert.equal(h.pending.length, 0);
  h.cancel().onClick();
  assert.equal(h.rename().disabled, false);
});

test("project rename preserves the original baseline across refreshed names and requires explicit reopening", async () => {
  for (const language of ["ar", "en"]) {
    const h = projectRenameHarness(language);
    const event = { preventDefault() {} };
    const save = () => findAssistantElement(h.render(), (item) =>
      item.type === Button && item.props.type === "submit").props;
    h.rename().onClick();
    h.editor().onChange({ target: { value: "My retained draft" } });
    const staleSubmit = h.form().onSubmit;
    h.refreshProjects((project) => project.id === "one"
      ? { ...project, canRename: false, displayName: "Server label" } : project);
    h.render();
    await staleSubmit(event);
    assert.equal(h.pending.length, 0);
    assert.equal(h.editor().value, "My retained draft");
    h.refreshProjects((project) => project.id === "one" ? { ...project, canRename: true } : project);
    assert.equal(save().disabled, true);
    await staleSubmit(event);
    await h.form().onSubmit(event);
    assert.equal(h.pending.length, 0, "a fresh callback cannot silently rebase the draft");
    assert.equal(h.editor().value, "My retained draft");
    const warning = findAssistantElement(h.render(), (node) => node.props.role === "status");
    assert.match(warning.props.children, language === "ar" ? /تغيّر اسم المشروع/ : /name changed since you started/);
    h.cancel().onClick();
    h.rename().onClick();
    assert.equal(h.editor().value, "Server label");
    h.editor().onChange({ target: { value: "My retained draft" } });
    assert.equal(save().disabled, false);
    const retry = h.form().onSubmit(event);
    assert.deepEqual(h.pending.at(-1).body, {
      projectId: "one", expectedName: "Server label", displayName: "My retained draft",
    });
    h.pending.at(-1).finish({
      projectId: "one", displayName: "My retained draft", projectKeyUnchanged: true, quotasReset: false,
    });
    await retry;
    assert.equal(h.refreshes(), 1);
  }
});

test("project rename allows an unrelated refresh without changing the draft baseline", async () => {
  const h = projectRenameHarness();
  h.rename().onClick();
  h.editor().onChange({ target: { value: "New name" } });
  h.refreshProjects((project) => ({ ...project, completedScans: 2 }));
  const submit = h.form().onSubmit({ preventDefault() {} });
  assert.deepEqual(h.pending[0].body, { projectId: "one", expectedName: "one", displayName: "New name" });
  h.pending[0].finish({ projectId: "one", displayName: "New name", projectKeyUnchanged: true, quotasReset: false });
  await submit;
  assert.equal(h.refreshes(), 1);
});

test("obsolete rename buttons cannot reopen or replace a draft after refresh", () => {
  const h = projectRenameHarness();
  const stale = h.rename().onClick;
  h.refreshProjects((project) => project.id === "one" ? { ...project, displayName: "Fresh label" } : project);
  h.render();
  stale();
  assert.ok(!findAssistantElement(h.render(), (node) => node.type === "form"));
  h.rename().onClick();
  assert.equal(h.editor().value, "Fresh label");
  h.editor().onChange({ target: { value: "Active draft" } });
  stale();
  assert.equal(h.editor().value, "Active draft");
  assert.equal(h.pending.length, 0);
});

test("late project rename confirmation does not replace a refreshed server snapshot", async () => {
  const h = projectRenameHarness();
  h.rename().onClick();
  h.editor().onChange({ target: { value: "Saved draft" } });
  const submit = h.form().onSubmit({ preventDefault() {} });
  h.refreshProjects((project) => project.id === "one"
    ? { ...project, displayName: "Newer server label", canRename: false } : project);
  h.render();
  h.pending[0].finish({ projectId: "one", displayName: "Saved draft", projectKeyUnchanged: true, quotasReset: false });
  await submit;
  const html = renderToStaticMarkup(h.render());
  assert.match(html, /Newer server label/);
  assert.doesNotMatch(html, /Saved draft/);
  assert.equal(h.refreshes(), 1);
});

test("project rename rejects hidden controls and invalid normalized lengths before network requests", async () => {
  const h = projectRenameHarness();
  h.rename().onClick();
  const event = { preventDefault() {} };
  const save = () => {
    const node = findAssistantElement(h.render(), (item) => item.type === Button && item.props.type === "submit");
    assert.ok(node);
    return node.props;
  };
  for (const draft of [" ", "a", "e\u0301", "a".repeat(81), "Project\u202e", "\nProject", "A\u0000B", "اسم\u2067", "Name\uD800", "\uDC00اسم", "New\uDFFF name"]) {
    h.editor().onChange({ target: { value: draft } });
    assert.equal(save().disabled, true);
    assert.equal(h.editor().value, draft);
    await h.form().onSubmit(event);
    assert.equal(h.pending.length, 0);
  }
  const draft = "مشروع 🌐 Cafe\u0301";
  h.editor().onChange({ target: { value: draft } });
  assert.equal(save().disabled, false);
  const submit = h.form().onSubmit(event);
  assert.equal(h.pending.length, 1);
  assert.equal(h.pending[0].body.displayName, draft);
  h.pending[0].finish({
    projectId: "one", displayName: draft.normalize("NFC"), projectKeyUnchanged: true, quotasReset: false,
  });
  await submit;
  assert.equal(h.refreshes(), 1);
});

test("project rename visibly disables save while refreshed permissions are revoked", async () => {
  const h = projectRenameHarness();
  h.rename().onClick();
  h.editor().onChange({ target: { value: "Retained draft" } });
  const save = () => findAssistantElement(h.render(), (item) =>
    item.type === Button && item.props.type === "submit").props;
  assert.equal(save().disabled, false);
  h.refreshProjects((project) => project.id === "one" ? { ...project, canRename: false } : project);
  assert.equal(save().disabled, true);
  await h.form().onSubmit({ preventDefault() {} });
  assert.equal(h.pending.length, 0);
  assert.equal(h.editor().value, "Retained draft");
  h.refreshProjects((project) => project.id === "one" ? { ...project, canRename: true } : project);
  assert.equal(save().disabled, false);
  h.cancel().onClick();
  assert.equal(h.pending.length, 0);
});

test("project rename explains revoked permission without losing the draft in either language", async () => {
  for (const language of ["ar", "en"]) {
    const h = projectRenameHarness(language);
    h.rename().onClick();
    const draft = "Retained مسودة";
    h.editor().onChange({ target: { value: draft } });
    const message = language === "ar"
      ? "لم يعد تعديل اسم هذا المشروع متاحًا بصلاحياتك الحالية. يمكنك نسخ مسودتك قبل إلغاء التعديل."
      : "Your current permissions no longer allow renaming this project. You can copy your draft before cancelling.";
    const notice = () => findAssistantElement(h.render(), (node) =>
      node.props.role === "status" && node.props.children === message);
    const save = () => findAssistantElement(h.render(), (node) =>
      node.type === Button && node.props.type === "submit").props;
    assert.ok(!notice());
    h.refreshProjects((project) => project.id === "two" ? { ...project, canRename: false } : project);
    assert.ok(!notice());
    h.refreshProjects((project) => project.id === "one" ? { ...project, canRename: false } : project);
    assert.ok(notice());
    assert.equal(save().disabled, true);
    assert.equal(h.editor().disabled, false);
    assert.equal(h.editor().value, draft);
    await h.form().onSubmit({ preventDefault() {} });
    assert.equal(h.pending.length, 0);
    h.refreshProjects((project) => project.id === "one" ? { ...project, canRename: true } : project);
    assert.ok(!notice());
    assert.equal(save().disabled, false);
    assert.equal(h.editor().value, draft);
    h.cancel().onClick();
    assert.equal(h.pending.length, 0);
  }
});

function monitoringControlHarness(canMonitor = true, language = "ar") {
  const state = [];
  const refs = [];
  const pending = [];
  let stateIndex = 0;
  let refIndex = 0;
  let refreshes = 0;
  const fakeReact = {
    ...React,
    useState: (initial) => {
      const index = stateIndex++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => {
        state[index] = typeof value === "function" ? value(state[index]) : value;
      }];
    },
    useRef: (initial) => refs[refIndex++] ??= { current: initial },
    useLayoutEffect: (effect) => effect(),
  };
  const js = ts.transpileModule(source("app/dashboard/monitoring-controls.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  const fakeFetch = (url, options) => {
    assert.equal(url, "/api/monitoring/control");
    assert.equal(options.method, "POST");
    return new Promise((resolve, reject) => pending.push({
      body: JSON.parse(options.body),
      signal: options.signal,
      redirect: options.redirect,
      referrerPolicy: options.referrerPolicy,
      finishResponse: resolve,
      reject,
      finish: (payload, status = 200) => resolve(Response.json(payload, { status })),
    }));
  };
  const controlMocks = {
    ...mocks, react: fakeReact,
    "next/navigation": { useRouter: () => ({ refresh: () => { refreshes++; } }) },
    "@/hooks/use-site-locale": { useSiteLocale: () => language },
  };
  new Function("require", "module", "exports", "fetch", js)((id) =>
    controlMocks[id] ?? require(id), loadedModule, loadedModule.exports, fakeFetch);
  let initialSchedules = ["one", "two"].map((id, index) => ({
    id, targetName: id, state: index === 0 ? "active" : "paused",
    nextRunAt: "2026-11-27 00:00:00", lastStatus: null, lastScanId: null, leaseUntil: null,
  }));
  const render = () => {
    stateIndex = 0;
    refIndex = 0;
    return loadedModule.exports.MonitoringControls({ initialSchedules, canMonitor });
  };
  const button = (index) => {
    const buttons = [];
    function walk(node) {
      if (!React.isValidElement(node)) return;
      if (node.type === Button) buttons.push(node.props);
      React.Children.toArray(node.props.children).forEach(walk);
    }
    walk(render());
    assert.ok(buttons[index]);
    return buttons[index];
  };
  return { pending, button, render, refreshes: () => refreshes,
    update: (transform, entitled = canMonitor) => {
      initialSchedules = transform(initialSchedules);
      canMonitor = entitled;
      render();
    },
  };
}

test("monitoring requests reject redirects and preserve saved state on transport failure", async () => {
  for (const language of ["ar", "en"]) {
    for (const [index, action, expectedState] of [[0, "pause", "paused"], [1, "resume", "active"]]) {
      const h = monitoringControlHarness(true, language);
      const initialLabel = h.button(index).children;
      h.button(index).onClick();
      const request = h.pending[0];
      assert.equal(request.redirect, "error");
      assert.equal(request.referrerPolicy, "origin");
      assert.equal(request.body.action, action);
      request.reject(new TypeError("Unexpected redirect to private.example"));
      await settleAssistantFetch();
      assert.equal(h.pending.length, 1);
      assert.equal(h.refreshes(), 0);
      assert.equal(h.button(index).disabled, false);
      assert.equal(h.button(index).children, initialLabel);
      const alert = findAssistantElement(h.render(), (node) => node.props.role === "alert");
      assert.match(alert.props.children, language === "ar" ? /تعذّر تأكيد/ : /Could not confirm/);
      assert.doesNotMatch(alert.props.children, /private\.example/);
      h.button(index).onClick();
      assert.equal(h.pending.length, 2);
      assert.deepEqual(h.pending[1].body, request.body);
      h.pending[1].finish({ scheduleId: request.body.scheduleId, state: expectedState, nextRunAt: "2026-11-28 00:00:00", scanStarted: false });
      await settleAssistantFetch();
      assert.equal(h.refreshes(), 1);
      assert.notEqual(h.button(index).children, initialLabel);
    }
  }
});

test("monitoring action accessible names identify the selected project and current action in both languages", async () => {
  for (const language of ["ar", "en"]) {
    const h = monitoringControlHarness(true, language);
    const pause = language === "ar" ? "إيقاف المتابعة" : "Pause monitoring";
    const resume = language === "ar" ? "استئناف المتابعة" : "Resume monitoring";
    const saving = language === "ar" ? "جارٍ الحفظ…" : "Saving…";
    h.update((rows) => rows.map((row, index) => ({
      ...row, state: "active", targetName: index === 0 ? "مشروع Alpha" : "Project Beta",
    })));
    assert.equal(h.button(0)["aria-label"], pause + ": مشروع Alpha");
    assert.equal(h.button(1)["aria-label"], pause + ": Project Beta");
    assert.equal(h.button(0).children, pause);
    assert.equal(h.pending.length, 0);
    h.button(0).onClick();
    assert.equal(h.button(0)["aria-label"], saving + ": مشروع Alpha");
    assert.equal(h.button(1)["aria-label"], pause + ": Project Beta");
    assert.equal(h.button(1).disabled, true);
    assert.deepEqual(h.pending[0].body, { scheduleId: "one", action: "pause" });
    h.pending[0].finish({ scheduleId: "one", state: "paused", nextRunAt: "2026-11-27 00:00:00", scanStarted: false });
    await settleAssistantFetch();
    assert.equal(h.button(0)["aria-label"], resume + ": مشروع Alpha");
    assert.equal(h.button(0).children, resume);
    h.update((rows) => rows.map((row) => row.id === "one" ? { ...row, state: "paused", targetName: "Renamed" } : row), false);
    assert.equal(h.button(0)["aria-label"], resume + ": Renamed");
    assert.equal(h.button(0).disabled, true);
    assert.equal(h.pending.length, 1, "accessible names must not create requests");
  }
});

test("monitoring controls serialize actions and discard callbacks for a changed schedule", async () => {
  const h = monitoringControlHarness();
  const pause = h.button(0).onClick;
  const resumeOther = h.button(1).onClick;
  pause();
  pause();
  resumeOther();
  assert.equal(h.pending.length, 1);
  assert.deepEqual(h.pending[0].body, { scheduleId: "one", action: "pause" });
  assert.equal(h.button(0).disabled, true);
  assert.equal(h.button(1).disabled, true);
  h.pending[0].finish({ scheduleId: "one", state: "paused", nextRunAt: "2026-11-27 00:00:00", scanStarted: false });
  await settleAssistantFetch();
  assert.equal(h.refreshes(), 1);
  assert.equal(h.button(0).children, "استئناف المتابعة");
  pause();
  assert.equal(h.pending.length, 1, "obsolete pause callback cannot send again");
  h.button(0).onClick();
  assert.deepEqual(h.pending[1].body, { scheduleId: "one", action: "resume" });
  h.pending[1].finish({ scheduleId: "one", state: "active", nextRunAt: "2026-11-28 00:00:00", scanStarted: false });
  await settleAssistantFetch();
  pause();
  assert.equal(h.pending.length, 2, "even a matching state does not revive an old callback");
  assert.equal(h.refreshes(), 2);
});

test("monitoring controls reject inconsistent success payloads and allow deliberate retry", async () => {
  const h = monitoringControlHarness();
  for (const payload of [
    null,
    false,
    42,
    "paused",
    [],
    [{ scheduleId: "one", state: "paused", nextRunAt: "2026-11-27 00:00:00", scanStarted: false }],
    { scheduleId: "two", state: "paused", nextRunAt: "2026-11-27 00:00:00", scanStarted: false },
    { state: "paused", nextRunAt: "2026-11-27 00:00:00", scanStarted: false },
    { scheduleId: "one", state: "active", nextRunAt: "2026-11-27 00:00:00", scanStarted: false },
    { scheduleId: "one", state: "paused", nextRunAt: 123, scanStarted: false },
    { scheduleId: "one", state: "paused", nextRunAt: "not a date", scanStarted: false },
    { scheduleId: "one", state: "paused", nextRunAt: "2026-02-29 00:00:00", scanStarted: false },
    { scheduleId: "one", state: "paused", nextRunAt: "2026-04-31 00:00:00", scanStarted: false },
    { scheduleId: "one", state: "paused", nextRunAt: "2026-11-27 24:00:00", scanStarted: false },
    { scheduleId: "one", state: "paused", nextRunAt: "2026-11-27 00:60:00", scanStarted: false },
    { scheduleId: "one", state: "paused", nextRunAt: "2026-11-27T00:00:00+03:00", scanStarted: false },
    { scheduleId: "one", state: "paused", nextRunAt: "2026-11-27 00:00:00\n", scanStarted: false },
    { scheduleId: "one", state: "paused", nextRunAt: "2026-11-27 00:00:00", scanStarted: true },
  ]) {
    h.button(0).onClick();
    h.pending.at(-1).finish(payload);
    await settleAssistantFetch();
    assert.equal(h.refreshes(), 0);
    assert.equal(h.button(0).disabled, false);
    assert.equal(h.button(0).children, "إيقاف المتابعة");
    assert.ok(findAssistantElement(h.render(), (node) => node.props.role === "alert"));
  }
  h.button(0).onClick();
  h.pending.at(-1).finish({ scheduleId: "one", state: "paused", nextRunAt: "2026-11-27 00:00:00", scanStarted: false });
  await settleAssistantFetch();
  assert.equal(h.refreshes(), 1);
  assert.equal(h.button(0).children, "استئناف المتابعة");
  assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert"), undefined);
});

test("monitoring controls describe lost or invalid confirmations as uncertain in both languages", async () => {
  for (const language of ["ar", "en"]) {
    for (const failure of ["network", "body", "server", "mismatched"]) {
      const h = monitoringControlHarness(true, language);
      h.button(0).onClick();
      const request = h.pending[0];
      if (failure === "network") request.reject(new Error("Connection lost"));
      else if (failure === "body") request.finishResponse({ ok: true, json: async () => { throw new Error("Invalid JSON"); } });
      else if (failure === "server") request.finish({ code: "temporarily_unavailable" }, 503);
      else request.finish({ scheduleId: "two", state: "paused", nextRunAt: "2026-11-27 00:00:00", scanStarted: false });
      await settleAssistantFetch();
      const alert = findAssistantElement(h.render(), (node) => node.props.role === "alert");
      assert.match(alert.props.children, language === "ar" ? /ربما تغيرت الحالة بالفعل؛ حدّث الصفحة للتحقق/ : /may already have changed; refresh to verify/);
      assert.equal(h.button(0).children, language === "ar" ? "إيقاف المتابعة" : "Pause monitoring");
      assert.equal(h.button(0).disabled, false);
      assert.equal(h.pending.length, 1, "uncertain confirmation must not retry automatically");
      assert.equal(h.refreshes(), 0, "do not treat an unverified change as confirmed");
    }
  }
});

test("monitoring controls accept a valid leap-day UTC confirmation", async () => {
  const h = monitoringControlHarness();
  h.button(0).onClick();
  h.pending[0].finish({ scheduleId: "one", state: "paused", nextRunAt: "2028-02-29 23:59:59", scanStarted: false });
  await settleAssistantFetch();
  assert.equal(h.refreshes(), 1);
  assert.equal(h.button(0).children, "استئناف المتابعة");
  assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert"), undefined);
});

test("monitoring controls never request a resume without the plan entitlement", () => {
  const h = monitoringControlHarness(false);
  assert.equal(h.button(1).disabled, true);
  h.button(1).onClick();
  assert.equal(h.pending.length, 0);
});


test("monitoring controls use refreshed schedules and reject stale callbacks after entitlement changes", async () => {
  const h = monitoringControlHarness();
  const stalePause = h.button(0).onClick;
  const staleResume = h.button(1).onClick;
  h.update((rows) => rows.map((row) => ({ ...row, state: "paused" })), false);
  assert.equal(h.button(0).children, "استئناف المتابعة");
  assert.equal(h.button(0).disabled, true);
  stalePause();
  staleResume();
  h.button(0).onClick();
  assert.equal(h.pending.length, 0);
  h.update((rows) => rows, true);
  h.button(0).onClick();
  assert.deepEqual(h.pending[0].body, { scheduleId: "one", action: "resume" });
  h.pending[0].finish({ scheduleId: "one", state: "active", nextRunAt: "2026-11-28 00:00:00", scanStarted: false });
  await settleAssistantFetch();
});

test("a late monitoring confirmation cannot replace a newer server snapshot", async () => {
  const h = monitoringControlHarness();
  h.button(0).onClick();
  h.update((rows) => [{ ...rows[0], state: "active", nextRunAt: "2026-12-12 00:00:00" }]);
  h.pending[0].finish({ scheduleId: "one", state: "paused", nextRunAt: "2026-11-27 00:00:00", scanStarted: false });
  await settleAssistantFetch();
  assert.equal(h.refreshes(), 1);
  assert.equal(h.button(0).children, "إيقاف المتابعة");
  h.button(0).onClick();
  assert.deepEqual(h.pending[1].body, { scheduleId: "one", action: "pause" });
  h.pending[1].finish({ scheduleId: "one", state: "paused", nextRunAt: "2026-12-12 00:00:00", scanStarted: false });
  await settleAssistantFetch();
});

test("monitoring confirmation deadline releases controls without retry or stale updates", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    for (const language of ["ar", "en"]) {
      for (const stallBody of [false, true]) {
        const h = monitoringControlHarness(true, language);
        const confirmation = { scheduleId: "one", state: "paused", nextRunAt: "2026-11-27 00:00:00", scanStarted: false };
        h.button(0).onClick();
        const stalled = h.pending[0];
        let finishBody;
        const body = new Promise((resolve) => { finishBody = resolve; });
        let reads = 0;
        const lateResponse = { ok: true, json: () => { reads++; return body; } };
        if (stallBody) {
          stalled.finishResponse(lateResponse);
          await settleAssistantFetch();
          assert.equal(reads, 1);
        }
        t.mock.timers.tick(9_999);
        assert.equal(stalled.signal.aborted, false);
        assert.equal(h.button(0).disabled, true);
        t.mock.timers.tick(1);
        await settleAssistantFetch();
        assert.equal(stalled.signal.aborted, true);
        assert.equal(h.button(0).disabled, false);
        assert.equal(h.refreshes(), 0);
        assert.equal(h.pending.length, 1, "no automatic retry");
        const alert = findAssistantElement(h.render(), (node) => node.props.role === "alert");
        assert.match(alert.props.children, language === "ar" ? /ربما تغيرت حالة المتابعة بالفعل/ : /may already have changed/);
        h.button(0).onClick();
        const current = h.pending[1];
        if (stallBody) finishBody(confirmation);
        else stalled.finishResponse(lateResponse);
        await settleAssistantFetch();
        assert.equal(reads, stallBody ? 1 : 0);
        assert.equal(h.refreshes(), 0);
        assert.equal(h.button(0).disabled, true);
        current.finish(confirmation);
        await settleAssistantFetch();
        assert.equal(h.refreshes(), 1);
        assert.equal(h.button(0).children, language === "ar" ? "استئناف المتابعة" : "Resume monitoring");
        assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert"), undefined);
        t.mock.timers.tick(10_000);
        assert.equal(current.signal.aborted, false, "success clears the deadline");
      }
    }
  } finally {
    t.mock.timers.reset();
  }
});

function proposalDecisionHarness(requestedFindingIds = ["one", "two"], modelContext, language = "ar", auditState = {}) {
  const effects = [];
  const state = [];
  const refs = [];
  const pending = [];
  let stateIndex = 0;
  let refIndex = 0;
  const fakeReact = {
    ...React,
    useState: (initial) => {
      const index = stateIndex++;
      if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
      return [state[index], (value) => {
        state[index] = typeof value === "function" ? value(state[index]) : value;
      }];
    },
    useRef: (initial) => refs[refIndex++] ??= { current: initial },
    useMemo: (factory) => factory(),
    useCallback: (callback) => callback,
    useEffect: (effect) => { effects.push(effect); },
  };
  const js = ts.transpileModule(source("app/fix-center/fix-center-experience.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  const fakeFetch = (url, options) => {
    assert.ok(["/api/fix-proposals/decision", "/api/fix-reviews"].includes(url));
    assert.equal(options.method, "POST");
    return new Promise((resolve) => pending.push({
      url, body: JSON.parse(options.body), signal: options.signal, finishResponse: resolve,
      finish: (payload, status = 200) => resolve(Response.json(payload, { status })),
    }));
  };
  const localMocks = {
    ...mocks, react: fakeReact,
    "@/app/components/app-shell": { AppShell: wrap, StatusPill: wrap },
    "@/components/ui/card": { Card: wrap, CardContent: wrap },
    "@/components/ui/dialog": { ...mocks["@/components/ui/dialog"], DialogFooter: wrap },
    "@/hooks/use-site-locale": { useSiteLocale: () => language },
    "@/lib/analysis-target": { safeSourceUrl: () => null },
    "@/app/components/fix-proposal-history": { FixProposalHistory: () => null },
  };
  new Function("require", "module", "exports", "fetch", "document", js)((id) =>
    localMocks[id] ?? require(id), loadedModule, loadedModule.exports, fakeFetch, { modelContext });
  const findings = ["one", "two"].map((id) => ({
    id, title: id, code: id, category: "content", severity: "high", status: "fail",
    explanation: "Finding", evidence: "Evidence", sourceUrl: null,
  }));
  const reviewProposals = findings.map(({ id }) => ({
    findingId: id, proposalId: "proposal-" + id, proposalVersion: 1, decision: null,
    decisionComment: null, scope: "Scope", proposedText: "Text", rationale: "Reason", rollbackPlan: "Rollback",
  }));
  const render = () => {
    stateIndex = 0;
    refIndex = 0;
    return loadedModule.exports.FixCenterExperience({
      scanId: "scan-1", targetName: "Example", hasWebsiteAudit: true, findings,
      requestedFindingIds, reviewProposals, proposalHistory: [], selectedAuditUnavailable: false, ...auditState,
    });
  };
  const props = (predicate) => {
    const node = findAssistantElement(render(), predicate);
    assert.ok(node);
    return node.props;
  };
  const open = (index) => {
    const buttons = [];
    function walk(node) {
      if (!React.isValidElement(node)) return;
      if (node.type === Button && React.Children.toArray(node.props.children).includes(language === "ar" ? "راجع الدليل" : "Inspect evidence")) buttons.push(node.props);
      React.Children.toArray(node.props.children).forEach(walk);
    }
    walk(render());
    assert.ok(buttons[index]);
    return buttons[index];
  };
  return {
    pending, render, open,
    registerTool: () => { effects.length = 0; render(); return effects[0](); },
    dialog: () => props((node) => typeof node.props.onOpenChange === "function"),
    comment: () => props((node) => node.type === "textarea"),
    changes: () => props((node) => node.type === Button && node.props.children === "اطلب تعديل المسودة"),
    accept: () => props((node) => node.type === Button && node.props.children === (language === "ar" ? "أقبل المسودة لأغراض التخطيط فقط" : "Accept for planning only")),
    review: () => props((node) => node.type === Button && ["اطلب مراجعة بشرية", "جارٍ إرسال الطلب…", "طُلِبت المراجعة", "Request human review", "Sending request…", "Review requested"].includes(node.props.children)),
    alert: () => findAssistantElement(render(), (node) => node.props.role === "alert")?.props.children,
  };
}

test("Fix Center distinguishes an unavailable explicit audit from an empty account in both languages", () => {
  for (const language of ["ar", "en"]) {
    for (const selectedAuditUnavailable of [false, true]) {
      const h = proposalDecisionHarness([], undefined, language, {
        scanId: null, targetName: null, hasWebsiteAudit: false,
        findings: [], reviewProposals: [], selectedAuditUnavailable,
      });
      const tree = h.render();
      const heading = language === "ar"
        ? selectedAuditUnavailable ? "فحص الموقع المحدد غير متاح" : "لا يوجد فحص موقع مكتمل بعد"
        : selectedAuditUnavailable ? "Selected website audit is unavailable" : "No completed website audit yet";
      assert.ok(findAssistantElement(tree, (node) => node.type === "h2" && node.props.children === heading));
      const href = selectedAuditUnavailable ? "/dashboard" : language === "ar" ? "/ar" : "/";
      assert.ok(findAssistantElement(tree, (node) => node.type === Link && node.props.href === href));
      assert.equal(findAssistantElement(tree, (node) => node.props.download === true), undefined);
      assert.equal(h.pending.length, 0);
    }
  }
});

test("private Fix Center evidence download discloses read limits and backup boundaries before download", () => {
  for (const language of ["ar", "en"]) {
    const h = proposalDecisionHarness(["one"], undefined, language);
    const tree = h.render();
    const link = findAssistantElement(tree, (node) => node.type === "a" && node.props.download === true);
    assert.ok(link);
    assert.equal(link.props.href, "/api/fix-reviews/export?scan=scan-1");
    const notice = findAssistantElement(tree, (node) => node.props.id === link.props["aria-describedby"]);
    assert.ok(notice, "download warning must be visible and associated with the link");
    assert.equal(notice.type, "p");
    assert.equal(notice.props.children, language === "ar"
      ? "أدلة خاصة وليست نسخة احتياطية للموقع. قد لا يشمل الملف كامل السجل المحفوظ عند بلوغ حدود القراءة. احفظه في مكان آمن."
      : "Private evidence only, not a website backup. The file may omit saved history at read limits. Store it securely.");
    assert.equal(h.pending.length, 0, "disclosure must not trigger a network request");
    const empty = proposalDecisionHarness([], undefined, language);
    const emptyTree = empty.render();
    assert.equal(findAssistantElement(emptyTree, (node) => node.type === "a" && node.props.download === true), undefined);
    assert.equal(findAssistantElement(emptyTree, (node) => node.props.id === "fix-evidence-export-notice"), undefined);
    assert.equal(empty.pending.length, 0);
  }
});

test("planning controls never claim a decision was saved before a safe confirmation", async () => {
  for (const language of ["ar", "en"]) {
    const h = proposalDecisionHarness(undefined, undefined, language);
    const success = language === "ar" ? "حُفظ قرارك، وهو لا يسمح بتنفيذ تعديل أو تحصيل رسوم." : "Your decision has been recorded. It does not authorize implementation or a charge.";
    const instructions = language === "ar" ? "اختر قرارًا لأغراض التخطيط فقط، ولا يسمح أي من الخيارين بتنفيذ تعديل أو تحصيل رسوم." : "Choose a planning decision only. Neither option authorizes implementation or a charge.";
    const hasCopy = (value) => Boolean(findAssistantElement(h.render(), (node) => node.props.children === value));
    h.open(0).onClick();
    assert.equal(hasCopy(instructions), true);
    assert.equal(hasCopy(success), false);
    assert.equal(h.comment()["aria-label"], language === "ar" ? "تعليق القرار (مطلوب عند طلب التعديل)" : "Decision comment (required when requesting changes)");
    h.accept().onClick();
    assert.equal(hasCopy(success), false);
    h.pending[0].finish({ code: "temporarily_unavailable" }, 503);
    await settleAssistantFetch();
    assert.equal(hasCopy(success), false);
    assert.equal(hasCopy(instructions), true);
    h.accept().onClick();
    h.pending[1].finish({ decision: { proposalId: "proposal-one", decision: "accepted_for_planning" }, applied: false, approvedForExecution: false, creditsCharged: 0 });
    await settleAssistantFetch();
    assert.equal(hasCopy(success), true);
    assert.equal(hasCopy(instructions), false);
  }
});

test("Fix Center survives optional browser tool registration failure and revokes obsolete previews", async () => {
  for (const fail of [
    () => { throw new Error("registration unavailable"); },
    () => Promise.reject(new Error("registration denied")),
  ]) {
    let tool, signal;
    const h = proposalDecisionHarness([], { registerTool: (registered, options) => {
      tool = registered;
      signal = options.signal;
      return fail();
    } });
    const cleanup = h.registerTool();
    await Promise.resolve();
    assert.equal(signal.aborted, true);
    assert.throws(() => tool.execute({ issueId: "one" }), /no longer available/);
    h.open(0).onClick();
    assert.equal(h.review().disabled, false, "manual evidence review remains usable");
    assert.equal(h.pending.length, 0, "opening evidence cannot trigger a write");
    cleanup();
  }
  let tool, signal;
  const h = proposalDecisionHarness([], { registerTool: (registered, options) => {
    tool = registered;
    signal = options.signal;
  } });
  const cleanup = h.registerTool();
  assert.equal(signal.aborted, false);
  assert.equal(tool.name, "stage_fix_preview");
  assert.throws(() => tool.execute({ issueId: "other" }), /not present/);
  assert.deepEqual(tool.execute({ issueId: "one" }), {
    issueId: "one", scanId: "scan-1", title: "one", status: "evidence_opened",
    applicationEnabled: false, creditsCharged: 0,
  });
  cleanup();
  assert.equal(signal.aborted, true);
  assert.throws(() => tool.execute({ issueId: "two" }), /no longer available/);
  assert.equal(h.pending.length, 0);
  assert.equal(proposalDecisionHarness().registerTool(), undefined);
});

test("planning decision comments never carry across findings or reopened dialogs", () => {
  const h = proposalDecisionHarness();
  h.open(0).onClick();
  h.comment().onChange({ target: { value: "تعليق خاص بالمقترح الأول" } });
  const obsolete = h.changes().onClick;
  const oldEdit = h.comment().onChange;
  h.dialog().onOpenChange(false);
  h.open(1).onClick();
  assert.equal(h.comment().value, "");
  obsolete();
  oldEdit({ target: { value: "تعليق قديم" } });
  assert.equal(h.comment().value, "");
  assert.equal(h.pending.length, 0);
  h.dialog().onOpenChange(false);
  h.open(0).onClick();
  assert.equal(h.comment().value, "");
  obsolete();
  assert.equal(h.pending.length, 0, "reopening the same finding does not revive old callbacks");
});

test("planning decisions block duplicates and conflicting actions, preserve failed drafts and allow retry", async () => {
  const h = proposalDecisionHarness();
  h.open(0).onClick();
  const note = "يرجى مراجعة المقترح قبل اعتماده";
  h.comment().onChange({ target: { value: note } });
  const submit = h.changes().onClick;
  const accept = h.accept().onClick;
  const edit = h.comment().onChange;
  submit();
  submit();
  accept();
  h.dialog().onOpenChange(false);
  h.open(1).onClick();
  edit({ target: { value: "unintended edit" } });
  assert.equal(h.pending.length, 1);
  assert.deepEqual(h.pending[0].body, {
    scanId: "scan-1", proposalId: "proposal-one", decision: "changes_requested", comment: note,
  });
  assert.equal(h.comment().disabled, true);
  assert.equal(h.comment().value, note);
  h.pending[0].finish({ code: "conflict" }, 409);
  await settleAssistantFetch();
  assert.equal(h.comment().disabled, false);
  assert.equal(h.comment().value, note);
  h.changes().onClick();
  assert.equal(h.pending.length, 2);
  const confirmation = { decision: { proposalId: "proposal-one", decision: "changes_requested" }, applied: false, creditsCharged: 0 };
  h.pending[1].finish(confirmation);
  await settleAssistantFetch();
  assert.ok(h.alert(), "missing execution confirmation must not mark a decision saved");
  assert.equal(h.comment().value, note);
  assert.equal(h.changes().disabled, false);
  h.changes().onClick();
  h.pending[2].finish({ ...confirmation, approvedForExecution: true });
  await settleAssistantFetch();
  assert.ok(h.alert(), "execution approval must not be treated as a planning confirmation");
  assert.equal(h.comment().value, note);
  assert.equal(h.changes().disabled, false);
  h.changes().onClick();
  h.pending[3].finish({ ...confirmation, approvedForExecution: false });
  await settleAssistantFetch();
  submit();
  accept();
  assert.equal(h.pending.length, 4, "a confirmed decision cannot be sent again by a stale callback");
  h.dialog().onOpenChange(false);
  h.open(1).onClick();
  assert.equal(h.comment().value, "");
  assert.equal(h.changes().disabled, true);
});


test("a changed planning proposal gives actionable recovery without losing the customer comment", async () => {
  const h = proposalDecisionHarness();
  h.open(0).onClick();
  const note = "يرجى مراجعة المقترح قبل اعتماده";
  h.comment().onChange({ target: { value: note } });
  h.changes().onClick();
  h.pending[0].finish({ code: "proposal_changed" }, 409);
  await settleAssistantFetch();
  assert.match(h.alert(), /أعد تحميل الصفحة وراجع النسخة الأحدث/);
  assert.equal(h.comment().value, note);
  assert.equal(h.comment().disabled, false);
  assert.equal(h.pending.length, 1, "never automatically resubmit a conflicting decision");
  assert.equal(h.accept().disabled, false, "no false confirmation");
  h.dialog().onOpenChange(false);
  h.open(1).onClick();
  assert.equal(h.alert(), undefined);
  assert.equal(h.comment().value, "");
});

test("human review requests serialize submissions and reject callbacks from closed evidence dialogs", async () => {
  const h = proposalDecisionHarness([]);
  h.open(0).onClick();
  const stale = h.review().onClick;
  h.dialog().onOpenChange(false);
  h.open(1).onClick();
  stale();
  assert.equal(h.pending.length, 0);
  h.dialog().onOpenChange(false);
  h.open(0).onClick();
  stale();
  assert.equal(h.pending.length, 0, "reopening the same finding must not revive the old request");
  const submit = h.review().onClick;
  submit();
  submit();
  h.dialog().onOpenChange(false);
  h.open(1).onClick();
  h.accept().onClick();
  assert.equal(h.pending.length, 1);
  assert.equal(h.pending[0].url, "/api/fix-reviews");
  assert.deepEqual(h.pending[0].body, { scanId: "scan-1", findingId: "one" });
  assert.equal(h.review().disabled, true);
  h.pending[0].finish({ request: { findingId: "one" }, executionEnabled: false, approved: false, creditsCharged: 0 }, 201);
  await settleAssistantFetch();
  submit();
  assert.equal(h.pending.length, 1, "successful requests cannot be submitted again using a stale callback");
  assert.equal(h.review().children, "طُلِبت المراجعة");
  h.dialog().onOpenChange(false);
  h.open(1).onClick();
  assert.equal(h.review().disabled, false);
});

test("human review rejects unsafe confirmations, isolates errors and permits an intentional retry", async () => {
  const h = proposalDecisionHarness([]);
  h.open(0).onClick();
  h.review().onClick();
  h.pending[0].finish({ request: { findingId: "one" }, executionEnabled: false, approved: true, creditsCharged: 0 });
  await settleAssistantFetch();
  assert.equal(h.review().disabled, false);
  assert.ok(h.alert());
  h.dialog().onOpenChange(false);
  h.open(1).onClick();
  assert.equal(h.alert(), undefined);
  h.dialog().onOpenChange(false);
  h.open(0).onClick();
  assert.equal(h.alert(), undefined);
  h.review().onClick();
  h.pending[1].finish({ request: { findingId: "one" }, executionEnabled: false, approved: false, creditsCharged: 0 }, 200);
  await settleAssistantFetch();
  assert.equal(h.review().children, "طُلِبت المراجعة");
  assert.equal(h.alert(), undefined);
  assert.equal(h.pending.length, 2);
});


test("human review deadline releases the evidence dialog without accepting late confirmation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    for (const language of ["ar", "en"]) {
      for (const stallBody of [false, true]) {
        const h = proposalDecisionHarness([], undefined, language);
        const requestedLabel = language === "ar" ? "طُلِبت المراجعة" : "Review requested";
        const confirmation = { request: { findingId: "one" }, executionEnabled: false, approved: false, creditsCharged: 0 };
        h.open(0).onClick();
        h.review().onClick();
        const stalled = h.pending[0];
        let finishBody;
        const body = new Promise((resolve) => { finishBody = resolve; });
        let reads = 0;
        const late = { ok: true, json: () => { reads++; return body; } };
        if (stallBody) {
          stalled.finishResponse(late);
          await settleAssistantFetch();
          assert.equal(reads, 1);
        }
        t.mock.timers.tick(9_999);
        assert.equal(h.review().disabled, true);
        assert.equal(stalled.signal.aborted, false);
        t.mock.timers.tick(1);
        await settleAssistantFetch();
        assert.equal(stalled.signal.aborted, true);
        assert.equal(h.review().disabled, false);
        assert.match(h.alert(), language === "ar" ? /ربما حُفظ الطلب بالفعل/ : /may already have been saved/);
        assert.equal(h.pending.length, 1);
        assert.notEqual(h.review().children, requestedLabel);
        h.review().onClick();
        const current = h.pending[1];
        assert.deepEqual(current.body, stalled.body);
        if (stallBody) finishBody(confirmation);
        else stalled.finishResponse(late);
        await settleAssistantFetch();
        assert.equal(reads, stallBody ? 1 : 0);
        assert.equal(h.review().disabled, true);
        assert.notEqual(h.review().children, requestedLabel);
        current.finish(confirmation);
        await settleAssistantFetch();
        assert.equal(h.review().children, requestedLabel);
        assert.equal(h.alert(), undefined);
        t.mock.timers.tick(10_000);
        assert.equal(current.signal.aborted, false, "success clears the deadline");
      }
    }
  } finally {
    t.mock.timers.reset();
  }
});

function staffProposalHarness() {
  const state = [];
  const refs = [];
  const pending = [];
  let stateIndex = 0;
  let refIndex = 0;
  let refreshes = 0;
  const fakeReact = {
    ...React,
    useState: (initial) => {
      const index = stateIndex++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => {
        state[index] = typeof value === "function" ? value(state[index]) : value;
      }];
    },
    useRef: (initial) => refs[refIndex++] ??= { current: initial },
  };
  const Input = () => null;
  const Textarea = () => null;
  const js = ts.transpileModule(source("app/support/fix-reviews/proposal-form.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  const fakeFetch = (url, options) => new Promise((resolve, reject) => pending.push({
    url, body: JSON.parse(options.body), signal: options.signal,
    redirect: options.redirect, referrerPolicy: options.referrerPolicy,
    fail: reject,
    finishResponse: resolve,
    finish: (payload, status = 201) => resolve(Response.json(payload, { status })),
  }));
  const formMocks = {
    ...mocks, react: fakeReact,
    "next/navigation": { useRouter: () => ({ refresh: () => { refreshes++; } }) },
    "@/components/ui/input": { Input },
    "@/components/ui/textarea": { Textarea },
  };
  new Function("require", "module", "exports", "fetch", js)((id) =>
    formMocks[id] ?? require(id), loadedModule, loadedModule.exports, fakeFetch);
  const render = () => {
    stateIndex = 0;
    refIndex = 0;
    return loadedModule.exports.FixProposalForm({ fixId: "review_one", currentVersion: 2 });
  };
  const fields = () => {
    const found = [];
    function walk(node) {
      if (!React.isValidElement(node)) return;
      if (node.type === Input || node.type === Textarea) found.push(node.props);
      React.Children.toArray(node.props.children).forEach(walk);
    }
    walk(render());
    assert.equal(found.length, 4);
    return found;
  };
  const submit = () => render().props.onSubmit;
  const fill = (values) => values.forEach((value, index) => fields()[index].onChange({ target: { value } }));
  const button = () => findAssistantElement(render(), (node) => node.type === Button).props;
  const confirmation = (version = 3) => ({
    proposal: {
      fixId: "review_one", version,
      ...Object.fromEntries(["scope", "proposedText", "rationale", "rollbackPlan"].map(
        (key) => [key, pending.length ? pending.at(-1).body[key].trim() : staffDraftValues[["scope", "proposedText", "rationale", "rollbackPlan"].indexOf(key)]],
      )),
    }, applied: false, approved: false, creditsCharged: 0,
  });
  const alert = () => findAssistantElement(render(), (node) => node.props.role === "alert")?.props.children;
  return { pending, fields, submit, fill, button, alert, confirmation, refreshes: () => refreshes };
}

const staffDraftValues = ["نطاق التغيير", "نص مقترح للتعديل", "سبب واضح للتعديل", "خطة تراجع واضحة"];
const staffSubmitEvent = { preventDefault() {} };

test("staff proposal draft saves once, protects edits and permits a deliberate new version", async () => {
  const h = staffProposalHarness();
  h.fill(staffDraftValues);
  const submit = h.submit();
  const oldEdit = h.fields()[0].onChange;
  const first = submit(staffSubmitEvent);
  await submit(staffSubmitEvent);
  assert.equal(h.pending.length, 1);
  assert.equal(h.pending[0].url, "/api/fix-proposals");
  assert.deepEqual(h.pending[0].body, {
    fixId: "review_one", scope: staffDraftValues[0], proposedText: staffDraftValues[1],
    rationale: staffDraftValues[2], rollbackPlan: staffDraftValues[3],
  });
  assert.ok(h.fields().every((field) => field.disabled));
  assert.equal(h.button().disabled, true);
  oldEdit({ target: { value: "Unintended edit" } });
  assert.deepEqual(h.fields().map((field) => field.value), staffDraftValues);
  h.pending[0].finish(h.confirmation());
  await first;
  assert.equal(h.refreshes(), 1);
  assert.deepEqual(h.fields().map((field) => field.value), ["", "", "", ""]);
  oldEdit({ target: { value: "Stale edit" } });
  await submit(staffSubmitEvent);
  assert.equal(h.pending.length, 1);
  assert.equal(h.fields()[0].value, "");
  h.fill(staffDraftValues);
  const next = h.submit()(staffSubmitEvent);
  assert.equal(h.pending.length, 2);
  h.pending[1].finish(h.confirmation(4));
  await next;
  assert.equal(h.refreshes(), 2);
});

test("staff proposal rejects redirects and retains private planning drafts after transport failure", async () => {
  for (const values of [staffDraftValues, ["Page heading", "A proposed heading change", "Evidence from the private report", "Restore the original heading"]]) {
    const h = staffProposalHarness();
    h.fill(values);
    const save = h.submit()(staffSubmitEvent);
    const request = h.pending[0];
    assert.equal(request.redirect, "error");
    assert.equal(request.referrerPolicy, "origin");
    assert.deepEqual(request.body, {
      fixId: "review_one", scope: values[0], proposedText: values[1],
      rationale: values[2], rollbackPlan: values[3],
    });
    request.fail(new TypeError("Unexpected redirect to private proxy"));
    await save;
    assert.equal(h.pending.length, 1, "no automatic retry");
    assert.equal(h.refreshes(), 0);
    assert.deepEqual(h.fields().map((field) => field.value), values);
    assert.ok(h.fields().every((field) => !field.disabled));
    assert.doesNotMatch(h.alert(), /private proxy/);
    const retry = h.submit()(staffSubmitEvent);
    assert.equal(h.pending.length, 2);
    h.pending[1].finish(h.confirmation());
    await retry;
    assert.equal(h.refreshes(), 1);
    assert.deepEqual(h.fields().map((field) => field.value), ["", "", "", ""]);
  }
});

test("staff proposal validates trimmed fields and invisible controls locally, then permits Arabic retry", async () => {
  const h = staffProposalHarness();
  const names = ["Scope", "Proposed change", "Reason and evidence", "Rollback plan"];
  const max = [200, 3000, 1200, 1200];
  for (let i = 0; i < names.length; i++) {
    for (const [value, expected] of [
      ["    ", /characters/],
      ["م".repeat(max[i] + 1), /characters/],
      [staffDraftValues[i] + "\u202e hidden", /invisible control/],
    ]) {
      const values = staffDraftValues.map((text, index) => index === i ? value : text);
      h.fill(values);
      await h.submit()(staffSubmitEvent);
      assert.equal(h.pending.length, 0);
      assert.equal(h.refreshes(), 0);
      assert.deepEqual(h.fields().map((field) => field.value), values);
      assert.ok(h.alert().includes(names[i]));
      assert.match(h.alert(), expected);
      assert.match(h.alert(), /[\u0600-\u06ff]/);
    }
  }
  const values = [...staffDraftValues];
  values[1] += "\nمراجعة\tالنص";
  h.fill(values);
  const retry = h.submit()(staffSubmitEvent);
  assert.equal(h.pending.length, 1);
  assert.equal(h.pending[0].body.proposedText, values[1]);
  assert.equal(h.alert(), undefined);
  h.pending[0].finish(h.confirmation());
  await retry;
  assert.equal(h.refreshes(), 1);
  assert.deepEqual(h.fields().map((field) => field.value), ["", "", "", ""]);
});

test("staff proposal accepts a confirmed normalized Arabic draft", async () => {
  const h = staffProposalHarness();
  const values = staffDraftValues.map((value) => "  " + value + "  ");
  h.fill(values);
  const save = h.submit()(staffSubmitEvent);
  h.pending.at(-1).finish(h.confirmation());
  await save;
  assert.equal(h.refreshes(), 1);
  assert.deepEqual(h.fields().map((field) => field.value), ["", "", "", ""]);
});

test("staff proposal preserves drafts on failure or unsafe confirmation and permits retry", async () => {
  const h = staffProposalHarness();
  h.fill(["    ", ...staffDraftValues.slice(1)]);
  await h.submit()(staffSubmitEvent);
  assert.equal(h.pending.length, 0);
  h.fill(staffDraftValues);
  const invalid = [
    [{ code: "temporarily_unavailable" }, 503],
    [{ ...h.confirmation(), creditsCharged: 1 }, 201],
    [{ ...h.confirmation(), approved: true }, 201],
    [{ ...h.confirmation(), applied: true }, 201],
    [{ ...h.confirmation(), proposal: { fixId: "review_other", version: 3 } }, 201],
    [h.confirmation(2), 201],
    [h.confirmation(), 200],
    [h.confirmation(), 202],
    ...["scope", "proposedText", "rationale", "rollbackPlan"].flatMap((key) => [
      [{ ...h.confirmation(), proposal: { ...h.confirmation().proposal, [key]: "Different draft content" } }, 201],
      [{ ...h.confirmation(), proposal: { ...h.confirmation().proposal, [key]: undefined } }, 201],
    ]),
  ];
  for (const [payload, status] of invalid) {
    const save = h.submit()(staffSubmitEvent);
    h.pending.at(-1).finish(payload, status);
    await save;
    assert.deepEqual(h.fields().map((field) => field.value), staffDraftValues);
    assert.ok(h.fields().every((field) => !field.disabled));
    assert.equal(h.refreshes(), 0);
  }
  const retry = h.submit()(staffSubmitEvent);
  h.pending.at(-1).finish(h.confirmation());
  await retry;
  assert.equal(h.refreshes(), 1);
  assert.deepEqual(h.fields().map((field) => field.value), ["", "", "", ""]);
});


test("assistant ignores malformed stored tickets without rendering a reply or offering a status lookup", () => {
  const valid = { reference: "RCV-ABC-123ABC", accessKey: "a".repeat(36), question: "A support question", status: "answered", humanReply: "A reply" };
  for (const saved of [
    "{bad json", "null", "[]", "42", JSON.stringify({}),
    JSON.stringify({ ...valid, reference: {} }),
    JSON.stringify({ ...valid, accessKey: "bad-key" }),
    JSON.stringify({ ...valid, status: "unknown" }),
    JSON.stringify({ ...valid, humanReply: { unsafe: true } }),
    JSON.stringify({ ...valid, status: "open" }),
    JSON.stringify({ ...valid, humanReply: null }),
    JSON.stringify({ ...valid, humanReply: undefined }),
    JSON.stringify({ ...valid, humanReply: "" }),
    JSON.stringify({ ...valid, humanReply: "  \n\t" }),
    JSON.stringify({ ...valid, updatedAt: 42 }),
  ]) {
    const h = assistantHarness(saved);
    h.restoreTicket();
    assert.equal(findAssistantElement(h.render(), (node) =>
      node.props.variant === "outline" && typeof node.props.onClick === "function"), undefined);
    assert.equal(h.pending.length, 0);
    assert.equal(h.stored.length, 0, "do not overwrite browser storage");
  }
});

test("assistant restores a valid saved private ticket and checks only its saved credentials", () => {
  const ticket = { reference: "RCV-ABC-123ABC", accessKey: "a".repeat(36), question: "A support question", status: "answered", humanReply: "رد موثوق" };
  const h = assistantHarness(JSON.stringify(ticket));
  h.restoreTicket();
  const tree = h.render();
  assert.ok(findAssistantElement(tree, (node) => node.props.children === ticket.humanReply));
  const button = findAssistantElement(tree, (node) =>
    node.props.variant === "outline" && typeof node.props.onClick === "function");
  assert.ok(button);
  button.props.onClick();
  assert.equal(h.pending.length, 1);
  assert.equal(h.pending[0].url, "/api/support/tickets/status");
  assert.deepEqual(h.pending[0].body, { reference: ticket.reference, accessKey: ticket.accessKey });
});


test("assistant exposes accessible names and busy state throughout bilingual support escalation", async () => {
  for (const [language, question, labels] of [
    ["en", "Please help with my report", ["Name", "Email address", "Support question"]],
    ["ar", "أحتاج مساعدة بشأن التقرير", ["الاسم", "البريد الإلكتروني", "سؤال الدعم"]],
  ]) {
    const h = assistantHarness();
    const find = (predicate) => findAssistantElement(h.render(), predicate);
    const field = (label) => find((node) => node.props["aria-label"] === label);
    const mainForm = () => find((node) => node.type === "form" && node.props.className.includes("border-t"));
    assert.equal(field("Ask a question").props.dir, "auto");
    assert.equal(mainForm().props["aria-busy"], false);
    const asking = h.ask(question);
    assert.equal(mainForm().props["aria-busy"], true);
    assert.ok(find((node) => node.props.role === "status"));
    h.pending.at(-1).finish({ answered: false, confidence: 0, language });
    await asking;
    assert.equal(mainForm().props["aria-busy"], false);
    assert.equal(field(labels[0]).props.autoComplete, "name");
    assert.equal(field(labels[1]).props.autoComplete, "email");
    assert.equal(field(labels[1]).props.dir, "ltr");
    assert.equal(field(labels[2]).props.dir, "auto");
    assert.equal(field(labels[2]).props.value, question);
    const escalation = () => find((node) => node.type === "form" && node.props.className.includes("space-y-3"));
    assert.equal(escalation().props["aria-busy"], false);
    const sending = escalation().props.onSubmit({ preventDefault() {} });
    assert.equal(escalation().props["aria-busy"], true);
    h.pending.at(-1).finish({ error: "Try again" }, 503);
    await sending;
    assert.equal(escalation().props["aria-busy"], false);
    assert.equal(field(labels[2]).props.value, question);
    assert.ok(find((node) => node.props.role === "alert"));
  }
});


test("assistant rejects unrelated or malformed status replies and preserves the previous private reply", async () => {
  const ticket = { reference: "RCV-ABC-123ABC", accessKey: "a".repeat(36), question: "A support question", status: "answered", humanReply: "Original reply", updatedAt: "2026-11-25 09:00:00" };
  const h = assistantHarness(JSON.stringify(ticket));
  h.restoreTicket();
  const valid = { publicId: ticket.reference, status: "answered", humanReply: "New verified reply", updatedAt: "2026-11-26 09:00:00" };
  const check = async (payload, status = 200) => {
    const button = findAssistantElement(h.render(), (node) =>
      node.props.variant === "outline" && typeof node.props.onClick === "function");
    assert.ok(button);
    assert.equal(button.props.disabled, false);
    button.props.onClick();
    assert.deepEqual(h.pending.at(-1).body, { reference: ticket.reference, accessKey: ticket.accessKey });
    h.pending.at(-1).finish(payload, status);
    await settleAssistantFetch();
  };
  for (const payload of [
    null, [], {}, { ...valid, publicId: "RCV-OTHER-123ABC" },
    { ...valid, status: "unknown" }, { ...valid, humanReply: { unsafe: true } },
    { ...valid, humanReply: undefined }, { ...valid, updatedAt: 42 },
    { ...valid, status: "open" }, { ...valid, humanReply: null },
    { ...valid, humanReply: "" }, { ...valid, humanReply: "  \n\t" },
    { ...valid, updatedAt: "" }, { ...valid, updatedAt: "not-a-timestamp" },
    { ...valid, updatedAt: "2026-11-26T09:00:00Z" },
    { ...valid, updatedAt: "2026-13-01 09:00:00" },
    { ...valid, updatedAt: "2026-11-31 09:00:00" },
    { ...valid, updatedAt: "2026-11-26 24:00:00" },
  ]) {
    await check(payload);
    assert.equal(h.stored.length, 0);
    assert.ok(findAssistantElement(h.render(), (node) => node.props.children === ticket.humanReply));
    assert.ok(findAssistantElement(h.render(), (node) => node.props.role === "alert"));
  }
  await check(valid, 202);
  assert.equal(h.stored.length, 0);
  assert.ok(findAssistantElement(h.render(), (node) => node.props.children === ticket.humanReply));
  assert.ok(findAssistantElement(h.render(), (node) => node.props.role === "alert"));
  await check(valid);
  assert.equal(h.stored.length, 1);
  assert.deepEqual(h.stored[0][1], { ...ticket, humanReply: valid.humanReply, updatedAt: valid.updatedAt });
  assert.ok(findAssistantElement(h.render(), (node) => node.props.children === valid.humanReply));
  assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert"), undefined);
});


test("assistant rejects invalid knowledge responses and ungrounded links before display or tool return", async () => {
  const h = assistantHarness();
  const valid = { answered: true, answer: "إجابة موثقة", confidence: 90, language: "ar", sourceUrl: "/ar/faq#what-is-recomvia" };
  for (const payload of [
    null, [], {}, { ...valid, answered: "true" }, { ...valid, language: "xx" },
    { ...valid, confidence: 101 }, { ...valid, confidence: "90" },
    { ...valid, answer: {} }, { ...valid, answer: " " },
    { ...valid, title: {} }, { ...valid, sourceLabel: [] }, { ...valid, sourceUrl: undefined },
    { ...valid, sourceUrl: "javascript:alert(1)" },
    { ...valid, sourceUrl: "//example.invalid/faq#test" },
    { ...valid, sourceUrl: "/ar/blog/../contact" },
    { ...valid, sourceUrl: "/faq#what-is-recomvia" },
    { ...valid, sourceUrl: "/ar/faq#test\n" },
  ]) {
    const ask = h.ask("ما الفرق بين الباقات؟");
    h.pending.at(-1).finish(payload);
    assert.equal(await ask, null);
    const tree = h.render();
    assert.ok(findAssistantElement(tree, (node) => node.props.role === "alert"));
    assert.equal(findAssistantElement(tree, (node) => node.props.children === valid.answer), undefined);
    assert.equal(findAssistantElement(tree, (node) => node.props.href === valid.sourceUrl), undefined);
  }
  for (const reply of [
    valid,
    { ...valid, language: "en", answer: "Supported answer", sourceUrl: "/blog/example-article#questions" },
    { answered: false, language: "ar", confidence: 0 },
  ]) {
    const ask = h.ask("ما الفرق بين الباقات؟");
    h.pending.at(-1).finish(reply);
    assert.deepEqual(await ask, reply);
    assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert"), undefined);
  }
});


test("assistant accepts only HTTP 200 for complete knowledge answers and escalation", async () => {
  for (const language of ["ar", "en"]) {
    const h = assistantHarness();
    const question = language === "ar" ? "ما الفرق بين الباقات؟" : "What do the plans include?";
    const valid = {
      answered: true, confidence: 90, language,
      answer: language === "ar" ? "إجابة موثقة" : "Approved answer",
      sourceUrl: language === "ar" ? "/ar/faq#what-is-recomvia" : "/faq#what-is-recomvia",
    };
    const unsupported = { answered: false, confidence: 0, language };
    for (const status of [201, 202, 206]) {
      for (const reply of [valid, unsupported]) {
        const ask = h.ask(question);
        h.pending.at(-1).finish(reply, status);
        assert.equal(await ask, null, "unexpected success status cannot supply a knowledge result");
        const tree = h.render();
        assert.ok(findAssistantElement(tree, (node) => node.props.role === "alert"));
        assert.equal(findAssistantElement(tree, (node) => node.props.href === valid.sourceUrl), undefined);
      }
    }
    const ask = h.ask(question);
    h.pending.at(-1).finish(valid, 200);
    assert.deepEqual(await ask, valid);
    assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert"), undefined);
    const unanswered = h.ask(question);
    h.pending.at(-1).finish(unsupported, 200);
    assert.deepEqual(await unanswered, unsupported);
  }
});


test("assistant rejects unexpected knowledge metadata before display or browser tool return", async () => {
  for (const language of ["ar", "en"]) {
    const h = assistantHarness();
    const question = language === "ar" ? "ما الفرق بين الباقات؟" : "What do the plans include?";
    const supported = {
      answered: true, confidence: 90, language,
      answer: language === "ar" ? "إجابة موثقة" : "Approved answer",
      sourceUrl: language === "ar" ? "/ar/faq#what-is-recomvia" : "/faq#what-is-recomvia",
    };
    const unsupported = { answered: false, confidence: 0, language };
    for (const reply of [supported, unsupported]) {
      for (const extra of [
        { debug: { diagnostic: "private upstream metadata" } },
        { accessKey: "a".repeat(36) },
        JSON.parse('{"__proto__":{"unexpected":true}}'),
      ]) {
        const ask = h.ask(question);
        h.pending.at(-1).finish({ ...reply, ...extra });
        assert.equal(await ask, null, "unexpected fields must not reach the tool host");
        const tree = h.render();
        assert.ok(findAssistantElement(tree, (node) => node.props.role === "alert"));
        assert.equal(findAssistantElement(tree, (node) => node.props.href === supported.sourceUrl), undefined);
        assert.equal(findAssistantElement(tree, (node) => node.props["aria-label"] === (language === "ar" ? "سؤال الدعم" : "Support question")), undefined);
      }
      const ask = h.ask(question);
      h.pending.at(-1).finish(reply);
      assert.deepEqual(await ask, reply);
      assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert"), undefined);
    }
  }
});


test("assistant validates created ticket credentials before replacing a private ticket", async () => {
  const previous = { reference: "RCV-ABC-123ABC", accessKey: "a".repeat(36), question: "Previous question", status: "answered", humanReply: "Previous private reply" };
  const h = assistantHarness(JSON.stringify(previous));
  h.restoreTicket();
  const question = h.ask("I need help with my new report");
  h.pending.at(-1).finish({ answered: false, confidence: 0, language: "en" });
  await question;
  const valid = { reference: "RCV-NEW-ABCDEF", accessKey: "b".repeat(36), status: "open" };
  const form = () => findAssistantElement(h.render(), (node) =>
    node.type === "form" && node.props.className.includes("space-y-3"));
  for (const [payload, status] of [
    [null, 201], [[], 201], [{}, 201], [{ ...valid, reference: {} }, 201],
    [{ ...valid, reference: "RCV-BAD" }, 201], [{ ...valid, accessKey: [] }, 201],
    [{ ...valid, accessKey: "short" }, 201], [{ ...valid, status: "answered" }, 201],
    [{ ...valid, status: undefined }, 201], [valid, 200], [{ error: {} }, 503],
  ]) {
    const submit = form().props.onSubmit({ preventDefault() {} });
    h.pending.at(-1).finish(payload, status);
    await submit;
    assert.equal(h.stored.length, 0);
    assert.ok(findAssistantElement(h.render(), (node) => node.props.children === previous.humanReply));
    assert.ok(findAssistantElement(h.render(), (node) => node.props.role === "alert"));
    assert.ok(form(), "keep the draft available without automatic retry");
  }
  const submit = form().props.onSubmit({ preventDefault() {} });
  h.pending.at(-1).finish(valid, 201);
  await submit;
  assert.equal(h.stored.length, 1);
  assert.deepEqual(h.stored[0][1], { ...valid, question: "I need help with my new report" });
  assert.equal(form(), undefined);
});


test("assistant locks the submitted support draft, preserves it on failure and allows deliberate edits", async () => {
  const h = assistantHarness();
  const asked = h.ask("أحتاج مساعدة بشأن التقرير");
  h.pending.at(-1).finish({ answered: false, confidence: 0, language: "ar" });
  await asked;
  const field = (label) => findAssistantElement(h.render(), (node) => node.props["aria-label"] === label).props;
  const fields = () => [
    field("الاسم"), field("البريد الإلكتروني"), field("سؤال الدعم"),
    findAssistantElement(h.render(), (node) => node.type === "input" && node.props.tabIndex === -1).props,
  ];
  const submit = () => findAssistantElement(h.render(), (node) =>
    node.type === "form" && node.props.className.includes("space-y-3")).props.onSubmit;
  const original = ["Test Sender", "test@example.org", "تفاصيل المشكلة الأصلية", ""];
  const edit = (props, value) => props.onChange({ target: { value } });
  fields().forEach((props, i) => edit(props, original[i]));
  const stale = fields();
  const first = submit()({ preventDefault() {} });
  stale.forEach((props) => edit(props, "unintended"));
  assert.ok(fields().every((props) => props.disabled === true));
  assert.deepEqual(fields().map((props) => props.value), original);
  assert.deepEqual(h.pending.at(-1).body, {
    name: original[0], email: original[1], question: original[2],
    pageUrl: "/ar/contact", companyWebsite: "",
  });
  h.pending.at(-1).finish({ error: "Try again" }, 503);
  await first;
  assert.ok(fields().every((props) => props.disabled === false));
  assert.deepEqual(fields().map((props) => props.value), original);
  edit(fields()[2], "تفاصيل المشكلة بعد التعديل");
  const retry = submit()({ preventDefault() {} });
  assert.equal(h.pending.at(-1).body.question, "تفاصيل المشكلة بعد التعديل");
  h.pending.at(-1).finish({ reference: "RCV-NEW-ABCDEF", accessKey: "b".repeat(36), status: "open" }, 201);
  await retry;
  assert.equal(h.stored.length, 1);
  assert.equal(h.stored[0][1].question, "تفاصيل المشكلة بعد التعديل");
});

test("assistant ignores edit callbacks from obsolete escalation forms", async () => {
  const h = assistantHarness();
  const askUnsupported = async (question) => {
    const asked = h.ask(question);
    h.pending.at(-1).finish({ answered: false, confidence: 0, language: "en" });
    await asked;
  };
  const field = () => findAssistantElement(h.render(), (node) => node.props["aria-label"] === "Support question").props;
  await askUnsupported("First support question");
  const stale = field();
  await askUnsupported("Second support question");
  stale.onChange({ target: { value: "Obsolete draft" } });
  assert.equal(field().value, "Second support question");
  field().onChange({ target: { value: "Current edited question" } });
  assert.equal(field().value, "Current edited question");
});


test("assistant ticket status errors and question errors remain independent during concurrent requests", async () => {
  const h = assistantHarness();
  const reference = "RCV-TEST-ABCDEF";
  await createAssistantTicket(h, reference);
  const alert = (message) => findAssistantElement(h.render(), (node) =>
    node.props.role === "alert" && node.props.children === message);
  const check = startAssistantTicketCheck(h, reference);
  const question = h.ask("Another question about the report");
  h.pending.at(-1).finish({ error: "Question failed" }, 503);
  await question;
  assert.ok(alert("The assistant could not answer right now."));
  check.finish({ error: "Ticket check failed" }, 503);
  await settleAssistantFetch();
  assert.ok(alert("The assistant could not answer right now."), "ticket lookup must not overwrite a question error");
  assert.ok(alert("The ticket could not be checked. Please try again."));

  const retry = startAssistantTicketCheck(h, reference);
  assert.ok(alert("The assistant could not answer right now."), "checking a ticket must not clear a question error");
  assert.equal(alert("The ticket could not be checked. Please try again."), undefined);
  retry.finish({ publicId: reference, status: "open", humanReply: null, updatedAt: "2026-11-27 09:00:00" });
  await settleAssistantFetch();
  assert.ok(alert("The assistant could not answer right now."));
  assert.equal(alert("The ticket could not be checked. Please try again."), undefined);
});

test("assistant status lookup never exposes diagnostics and preserves tracking on failure", async () => {
  const h = assistantHarness();
  const reference = "RCV-SAFE-ABCDEF";
  await createAssistantTicket(h, reference);
  const fallback = "The ticket could not be checked. Please try again.";
  const missing = "The ticket could not be found with the saved tracking details.";
  const cases = [
    [(request) => request.finish({ error: "Private database diagnostic" }, 503), fallback],
    [(request) => request.finish({ error: "Private credential diagnostic" }, 404), missing],
    [(request) => request.finishResponse(new Response("<html>private proxy diagnostic</html>", { status: 404 })), missing],
    [(request) => request.finishResponse(new Response("<html>private proxy diagnostic</html>", { status: 502 })), fallback],
    [(request) => request.finishResponse(new Response("private malformed body", { status: 200 })), fallback],
    [(request) => request.fail(new Error("Private transport diagnostic")), fallback],
  ];
  const initialRequests = h.pending.length;
  for (const [index, [complete, expected]] of cases.entries()) {
    complete(startAssistantTicketCheck(h, reference));
    await settleAssistantFetch();
    const tree = h.render();
    assert.ok(findAssistantElement(tree, (node) => node.props.role === "alert" && node.props.children === expected));
    assert.ok(findAssistantElement(tree, (node) => node.props.children === reference));
    assert.equal(h.stored.length, 1);
    assert.equal(h.pending.length, initialRequests + index + 1, "no automatic retries");
  }
  startAssistantTicketCheck(h, reference).finish({
    publicId: reference, status: "answered", humanReply: "Verified reply", updatedAt: "2026-12-04 10:00:00",
  });
  await settleAssistantFetch();
  assert.equal(h.stored.at(-1)[1].humanReply, "Verified reply");
  assert.equal(findAssistantElement(h.render(), (node) => node.props.role === "alert"), undefined);
});

test("assistant preserves ticket errors during new questions and clears them for a new ticket", async () => {
  const h = assistantHarness();
  await createAssistantTicket(h, "RCV-OLD-ABCDEF");
  const check = startAssistantTicketCheck(h, "RCV-OLD-ABCDEF");
  check.finish({ error: "Previous ticket unavailable" }, 503);
  await settleAssistantFetch();
  const alert = () => findAssistantElement(h.render(), (node) =>
    node.props.role === "alert" && node.props.children === "The ticket could not be checked. Please try again.");
  assert.ok(alert());
  const question = h.ask("ما الفرق بين الباقات؟");
  assert.ok(alert(), "a new question must not hide a ticket error");
  h.pending.at(-1).finish({ answered: true, answer: "إجابة موثقة", confidence: 90, language: "ar", sourceUrl: "/ar/faq#what-is-recomvia" });
  await question;
  assert.ok(alert());
  await createAssistantTicket(h, "RCV-NEW-ABCDEF");
  assert.equal(alert(), undefined);
  assert.equal(h.stored.at(-1)[1].reference, "RCV-NEW-ABCDEF");
});

test("staff reply rejects invalid input locally and sends a corrected trimmed Arabic reply", async () => {
  const h = staffReplyHarness();
  h.ticketButton(0).onClick();
  for (const invalid of ["  ", "abcd", "a".repeat(4001), "رد\u202e للعميل", "hello\u0000world", "\u000bvalid reply", "valid reply\u000c", "\ufeffvalid reply", "valid reply\ufeff", "valid\u0085reply", "valid\u009freply", "\u2028valid reply", "valid reply\u2029", "valid \ud800 reply", "valid \udfff reply", "\ud800valid reply", "valid reply\udfff", "\ud800".repeat(3000)]) {
    h.editor().onChange({ target: { value: invalid } });
    assert.equal(h.publish().disabled, true);
    assert.equal(h.editor()["aria-invalid"], true);
    h.publish().onClick();
    assert.equal(h.pending.length, 0, "invalid drafts must not reach the endpoint");
    assert.equal(h.editor().value, invalid);
  }
  const valid = "رد عربي واضح\tللعميل\nمع تفاصيل إضافية 📊";
  h.editor().onChange({ target: { value: "  " + valid + "  " } });
  assert.equal(h.publish().disabled, false);
  assert.equal(h.editor()["aria-invalid"], false);
  h.publish().onClick();
  assert.deepEqual(h.pending[0].body, { reply: valid });
  h.pending[0].finish({ ok: true, status: "answered", ticketId: 1 });
  await settleAssistantFetch();
  assert.equal(h.dialog().open, false);
});


test("staff reply ignores callbacks from closed dialogs including reopening the same ticket", async () => {
  const h = staffReplyHarness();
  h.ticketButton(0).onClick();
  h.editor().onChange({ target: { value: "Old draft for first ticket" } });
  const oldEdit = h.editor().onChange;
  const oldSave = h.publish().onClick;
  const oldClose = h.dialog().onOpenChange;
  h.cancel().onClick();
  for (const index of [1, 0]) {
    h.ticketButton(index).onClick();
    const draft = "رد جديد للعميل " + index;
    h.editor().onChange({ target: { value: draft } });
    oldEdit({ target: { value: "Stale edit" } });
    oldSave();
    oldClose(false);
    assert.equal(h.dialog().open, true);
    assert.equal(h.editor().value, draft);
    assert.equal(h.pending.length, 0);
    if (index === 1) h.cancel().onClick();
  }
  h.publish().onClick();
  assert.equal(h.pending.length, 1);
  assert.equal(h.pending[0].url, "/api/support/tickets/1/reply");
  assert.deepEqual(h.pending[0].body, { reply: "رد جديد للعميل 0" });
  h.pending[0].finish({ ok: true, status: "answered", ticketId: 1 });
  await settleAssistantFetch();
  assert.equal(h.dialog().open, false);
});

test("staff reply cannot publish a superseded draft within the current dialog", async () => {
  const h = staffReplyHarness();
  h.ticketButton(0).onClick();
  h.editor().onChange({ target: { value: "First valid draft" } });
  const stale = h.publish().onClick;
  h.editor().onChange({ target: { value: "Corrected valid draft" } });
  stale();
  assert.equal(h.pending.length, 0);
  h.publish().onClick();
  assert.deepEqual(h.pending[0].body, { reply: "Corrected valid draft" });
  h.pending[0].finish({ ok: true, status: "answered", ticketId: 1 });
  await settleAssistantFetch();
  assert.equal(h.dialog().open, false);
});


test("staff inbox treats mailbox characters as address data and never mailto headers", () => {
  const inboxMocks = {
    ...mocks,
    "@/components/ui/badge": { Badge: wrap },
    "@/components/ui/table": Object.fromEntries(["Table", "TableBody", "TableCell", "TableHead", "TableHeader", "TableRow"].map((key) => [key, wrap])),
    "@/components/ui/dialog": { ...mocks["@/components/ui/dialog"], DialogFooter: wrap },
    "@/components/ui/textarea": { Textarea: () => null },
  };
  const { SupportInbox } = load("app/support/inbox/support-inbox.tsx", inboxMocks);
  const render = (requesterEmail) => renderToStaticMarkup(React.createElement(SupportInbox, {
    initialTickets: [{ id: "ticket", publicId: "RCV-TEST", requesterName: "Test",
      requesterEmail, question: "Help with this report", status: "open",
      createdAt: "2026-11-25T00:00:00Z", pageUrl: "/contact" }],
  }));
  for (const [email, encoded] of [
    ["test@example.org", "test@example.org"],
    ["test+tag@example.org", "test%2Btag@example.org"],
    ["test?bcc=other&subject=x#tag@example.org", "test%3Fbcc%3Dother%26subject%3Dx%23tag@example.org"],
    ["test%0d%0a@example.org", "test%250d%250a@example.org"],
    ["عميل@example.org", "%D8%B9%D9%85%D9%8A%D9%84@example.org"],
    ["test@مثال.السعودية", "test@%D9%85%D8%AB%D8%A7%D9%84.%D8%A7%D9%84%D8%B3%D8%B9%D9%88%D8%AF%D9%8A%D8%A9"],
    ["a".repeat(64) + "@example.org", "a".repeat(64) + "@example.org"],
  ]) {
    assert.ok(render(email).includes('href="mailto:' + encoded + '"'), email);
  }
  for (const email of ["test@example.org,other@example.org", "test\r\n@example.org",
    "test\u202e@example.org", "test", "@example.org", "test@", "test\ud800@example.org",
    "test\u0080@example.org", "test\u009f@example.org", "test\ufeff@example.org",
    ".test@example.org", "test.@example.org", "te..st@example.org",
    "a".repeat(65) + "@example.org", "test@localhost", "test@example..org",
    "test@-example.org", "test@example-.org", "test@exa_mple.org",
    "test@" + "a".repeat(64) + ".org",
    "test@" + Array(4).fill("a".repeat(63)).join(".")]) {
    assert.doesNotMatch(render(email), /href="mailto:/, email);
  }
});


test("staff source links strip legacy private URL parameters and reject normalized network paths", () => {
  const inboxMocks = {
    ...mocks,
    "@/components/ui/badge": { Badge: wrap },
    "@/components/ui/table": Object.fromEntries(["Table", "TableBody", "TableCell", "TableHead", "TableHeader", "TableRow"].map((key) => [key, wrap])),
    "@/components/ui/dialog": { ...mocks["@/components/ui/dialog"], DialogFooter: wrap },
    "@/components/ui/textarea": { Textarea: () => null },
  };
  const { SupportInbox } = load("app/support/inbox/support-inbox.tsx", inboxMocks);
  const render = (pageUrl) => renderToStaticMarkup(React.createElement(SupportInbox, {
    initialTickets: [{ id: 1, publicId: "RCV-TEST", requesterName: "Test",
      requesterEmail: "test@example.org", question: "Help with this report", status: "open",
      createdAt: "2026-11-25T00:00:00Z", pageUrl }],
  }));
  for (const [source, expected] of [
    ["/ar/contact?token=private-example&email=user%40example.org#secret", "/ar/contact"],
    ["/blog?from=faq", "/blog"],
    ["/ar/faq#section", "/ar/faq"],
    ["/old/../ar/faq", "/ar/faq"],
    ["/", "/"],
    ["/ar/", "/ar/"],
    ["/ar/blog/ai-visibility", "/ar/blog/ai-visibility"],
    ["/blog/ai-visibility", "/blog/ai-visibility"],
    ["/dashboard", "/dashboard"],
    ["/report?scan=private-example", "/report"],
    ["/fix-center", "/fix-center"],
  ]) {
    const markup = render(source);
    assert.ok(markup.includes('href="' + expected + '"'), source);
    assert.doesNotMatch(markup, /private-example|user%40example\.org|from=faq|#secret|#section/);
  }
  for (const source of ["/api/support/tickets", "/auth/start", "/signin-with-chatgpt", "/signout-with-chatgpt", "/old/../signout-with-chatgpt", "/%61uth/start", "/ar/api/anything", "/support/inbox", "/unknown-route", "/blog/%2fsecret", "/dashboard/unknown",
    "//example.invalid", "/old/..//example.invalid", "/old/%2e%2e//example.invalid",
    "/\\example.invalid", "/\n/example.invalid", "https://example.invalid"]) {
    assert.doesNotMatch(render(source), /Source page/, source);
  }
});


test("staff inbox strips legacy URL secrets before serializing client props", async () => {
  const inputs = [
    ["/" + "a".repeat(499), "/" + "a".repeat(499)],
    ["/" + "a".repeat(500), ""],
    ["/ar/" + "ع".repeat(20), new URL("/ar/" + "ع".repeat(20), "https://recomvia.test").pathname],
    ["/" + "ع".repeat(84), ""],
    ["/ar/contact\u009f", ""],
    ["/ar/\u202econtact", ""],
    ["/ar/contact\ufeff", ""],
    ["/ar/\ud800contact", ""],
    ["/ar/\udfffcontact", ""],
    ["/ar/📊?token=private-token", "/ar/%F0%9F%93%8A"],
    ["/ar/contact?token=private-token#private-fragment", "/ar/contact"],
    ["/old/../ar/faq?email=private-email", "/ar/faq"],
    ["/dashboard", "/dashboard"],
    ["/old/%2e%2e//example.invalid", ""],
    ["//example.invalid", ""],
    ["/\\example.invalid", ""],
    ["https://example.invalid/?token=private-token", ""],
  ];
  const rows = inputs.map(([pageUrl], index) => ({
    id: index + 1, publicId: "RCV-TEST-" + index,
    requesterName: "اسم العميل", requesterEmail: "customer@example.test",
    question: "A valid question", pageUrl, status: "open", humanReply: null,
    createdAt: "2026-12-01 10:00:00", updatedAt: "2026-12-01 10:00:00", answeredAt: null,
    accessKeyHash: "secret-hash", authenticatedUserId: "internal-user",
    answeredBy: "internal-staff", futureStorageField: { secret: "future-secret" },
  }));
  const { default: InboxPage } = load("app/support/inbox/page.tsx", {
    "cloudflare:workers": { env: { RECOMVIA_ADMIN_USER_ID: "staff" } },
    "next/navigation": { notFound: () => { throw new Error("not_found"); } },
    "@/app/auth": { requireAuthenticatedUser: async () => ({ userId: "staff" }) },
    "@/app/components/app-shell": { AppShell: wrap },
    "@/app/components/navigation-link": { NavigationLink: Link },
    "@/db/support": { listSupportTickets: async () => rows },
    "./support-inbox": { SupportInbox: () => null },
  });
  const element = await InboxPage();
  const props = element.props.children.props.children[1].props.initialTickets;
  assert.deepEqual(props.map((row) => row.pageUrl), inputs.map(([, expected]) => expected));
  assert.doesNotMatch(JSON.stringify(props), /private-token|private-fragment|private-email|example\.invalid/);
  assert.deepEqual(props, rows.map((row, index) => ({
    id: row.id, publicId: row.publicId, requesterName: row.requesterName,
    requesterEmail: row.requesterEmail, question: row.question,
    pageUrl: inputs[index][1], status: row.status, humanReply: row.humanReply,
    createdAt: row.createdAt, updatedAt: row.updatedAt, answeredAt: row.answeredAt,
  })));
  assert.doesNotMatch(JSON.stringify(props), /secret-hash|internal-user|internal-staff|future-secret/);
  assert.deepEqual(rows.map((row) => row.pageUrl), inputs.map(([original]) => original));
});


test("staff inbox exposes filter selection, loaded counts and a named reply editor", async () => {
  const h = staffReplyHarness();
  const filters = ["open", "answered", "all"];
  const pressed = () => filters.map((value) => h.filterButton(value)["aria-pressed"]);
  const count = () => h.summary().children.join("");
  assert.deepEqual(pressed(), [true, false, false]);
  assert.equal(count(), "Showing 2 of 2 loaded tickets");
  h.filterButton("answered").onClick();
  assert.deepEqual(pressed(), [false, true, false]);
  assert.equal(count(), "Showing 0 of 2 loaded tickets");
  h.filterButton("all").onClick();
  assert.deepEqual(pressed(), [false, false, true]);
  assert.equal(count(), "Showing 2 of 2 loaded tickets");
  h.filterButton("open").onClick();
  h.ticketButton(0).onClick();
  assert.equal(h.editor()["aria-label"], "Human reply");
  h.editor().onChange({ target: { value: "A helpful response." } });
  h.publish().onClick();
  h.pending[0].finish({ ok: true, status: "answered", ticketId: 1 });
  await settleAssistantFetch();
  assert.equal(count(), "Showing 1 of 2 loaded tickets");
  h.filterButton("answered").onClick();
  assert.equal(count(), "Showing 1 of 2 loaded tickets");
});

test("staff inbox preserves server queue ordering after local reply confirmations", async () => {
  const h = staffReplyHarness(undefined, [
    { id: 1, createdAt: "2026-12-10 06:00:00" },
    { id: 2, createdAt: "2026-12-11 06:00:00" },
    { id: 3, createdAt: "2026-12-11 06:00:00" },
    { id: 4, createdAt: "2026-12-12 06:00:00", status: "answered" },
  ]);
  const order = (...ids) => assert.deepEqual(h.ticketOrder(), ids.map(id => "RCV-" + id));
  const answer = async (index, id) => {
    h.ticketButton(index).onClick();
    h.editor().onChange({ target: { value: "A helpful response." } });
    h.publish().onClick();
    assert.equal(h.pending.at(-1).url, "/api/support/tickets/" + id + "/reply");
    h.pending.at(-1).finish({ ok: true, status: "answered", ticketId: id });
    await settleAssistantFetch();
  };
  h.filterButton("all").onClick();
  order(1, 2, 3, 4);
  await answer(1, 2);
  order(1, 3, 4, 2);
  await answer(1, 3);
  order(1, 4, 3, 2);
  await answer(0, 1);
  order(4, 3, 2, 1);
  h.filterButton("answered").onClick();
  order(4, 3, 2, 1);
  h.filterButton("open").onClick();
  order();
});

test("a full staff queue does not claim that a filtered empty batch is the entire inbox", () => {
  const h = staffReplyHarness(undefined, Array.from({ length: 100 }, (_, i) => ({ id: i + 1 })));
  assert.ok(h.element(node => node.props.children === "This is a limited batch, not a total. Save any drafts before reloading to check for more tickets."));
  h.filterButton("answered").onClick();
  assert.ok(h.element(node => node.props.children === "No answered tickets in the loaded batch"));
  assert.ok(h.element(node => node.props.children === "More tickets may be available after reloading."));
  const small = staffReplyHarness();
  small.filterButton("answered").onClick();
  assert.ok(small.element(node => node.props.children === "No answered tickets"));
});

test("staff reply dialog keeps long mixed-direction questions and the editor usable in a short viewport", () => {
  const question = "سؤال عن التقرير\n" + "https://example.test/" + "x".repeat(1200);
  const h = staffReplyHarness(() => question);
  const preview = h.element((node) => node.props.className?.includes("line-clamp-3") && node.props.children === question);
  assert.equal(preview.dir, "auto");
  assert.ok(preview.className.includes("[overflow-wrap:anywhere]"));
  h.ticketButton(0).onClick();
  const dialogContent = h.element((node) => node.props.className?.includes("sm:max-w-2xl"));
  assert.ok(dialogContent.className.includes("max-h-[calc(100dvh-2rem)]"));
  assert.ok(dialogContent.className.includes("overflow-y-auto"));
  const fullQuestion = h.element((node) => node.props.className?.includes("whitespace-pre-wrap") && node.props.children === question);
  assert.equal(fullQuestion.dir, "auto");
  assert.ok(fullQuestion.className.includes("[overflow-wrap:anywhere]"));
  assert.equal(h.editor().dir, "auto");
  h.editor().onChange({ target: { value: "رد عربي واضح" } });
  assert.equal(h.editor().value, "رد عربي واضح");
  assert.equal(h.publish().disabled, false);
  assert.equal(h.pending.length, 0);
});

test("staff reply retains drafts on incidental dismissal but isolates tickets and honors Cancel", async () => {
  const h = staffReplyHarness();
  const draft = "رد عربي غير منشور";
  h.ticketButton(0).onClick();
  h.editor().onChange({ target: { value: draft } });
  // A second open callback cannot replace the active dialog.
  h.ticketButton(1).onClick();
  assert.equal(h.editor().value, draft);
  h.dialog().onOpenChange(false);
  assert.equal(h.dialog().open, false);
  assert.equal(h.pending.length, 0);
  h.ticketButton(1).onClick();
  assert.equal(h.editor().value, "");
  h.editor().onChange({ target: { value: "Other ticket draft" } });
  h.dialog().onOpenChange(false);
  h.ticketButton(0).onClick();
  assert.equal(h.editor().value, draft);
  h.cancel().onClick();
  h.ticketButton(0).onClick();
  assert.equal(h.editor().value, "");
  h.cancel().onClick();
  h.ticketButton(1).onClick();
  assert.equal(h.editor().value, "Other ticket draft");
  h.publish().onClick();
  assert.deepEqual(h.pending[0].body, { reply: "Other ticket draft" });
  h.pending[0].finish({ ok: true, status: "answered", ticketId: 2 });
  await settleAssistantFetch();
  h.filterButton("answered").onClick();
  h.ticketButton(0).onClick();
  assert.equal(h.editor().value, "Other ticket draft");
  h.editor().onChange({ target: { value: "Edited again" } });
  h.dialog().onOpenChange(false);
  h.ticketButton(0).onClick();
  assert.equal(h.editor().value, "Edited again");
  h.cancel().onClick();
  h.ticketButton(0).onClick();
  assert.equal(h.editor().value, "Other ticket draft");
  assert.equal(h.pending.length, 1);
});


test("assistant serializes ticket status clicks and ignores obsolete ticket card handlers", async () => {
  const h = assistantHarness();
  const oldReference = "RCV-OLD-ABCDEF";
  const newReference = "RCV-NEW-ABCDEF";
  await createAssistantTicket(h, oldReference);
  const button = () => findAssistantElement(h.render(), (node) =>
    node.props.variant === "outline" && typeof node.props.onClick === "function").props;
  const oldClick = button().onClick;
  const count = h.pending.length;
  oldClick();
  oldClick();
  assert.equal(h.pending.length, count + 1, "duplicate clicks before render must not fetch twice");
  assert.equal(button().disabled, true);
  h.pending.at(-1).finish({ error: "Temporary failure" }, 503);
  await settleAssistantFetch();
  assert.equal(button().disabled, false);
  const older = startAssistantTicketCheck(h, oldReference);
  await createAssistantTicket(h, newReference);
  const before = h.pending.length;
  oldClick();
  assert.equal(h.pending.length, before, "obsolete card must not check a different ticket");
  const currentClick = button().onClick;
  currentClick();
  currentClick();
  assert.equal(h.pending.length, before + 1);
  const current = h.pending.at(-1);
  assert.equal(current.body.reference, newReference);
  older.finish({ error: "Old failure" }, 503);
  await settleAssistantFetch();
  assert.equal(button().disabled, true, "obsolete completion must not unlock the current request");
  currentClick();
  assert.equal(h.pending.length, before + 1);
  current.finish({ publicId: newReference, status: "answered", humanReply: "رد جديد", updatedAt: "2026-11-27 09:00:00" });
  await settleAssistantFetch();
  assert.equal(button().disabled, false);
  assert.equal(h.stored.at(-1)[1].humanReply, "رد جديد");
  currentClick();
  assert.equal(h.pending.length, before + 1, "a handler from before the successful status update is stale");
  startAssistantTicketCheck(h, newReference).finish({ publicId: newReference, status: "answered", humanReply: "رد أحدث", updatedAt: "2026-11-27 10:00:00" });
  await settleAssistantFetch();
  assert.equal(h.stored.at(-1)[1].humanReply, "رد أحدث");
});


test("assistant follows new tickets from another tab without saving obsolete replies", async () => {
  for (const notify of [true, false]) {
    const h = assistantHarness();
    const cleanup = h.restoreTicket();
    await createAssistantTicket(h, "RCV-OLD-AAAAAA");
    const old = startAssistantTicketCheck(h, "RCV-OLD-AAAAAA");
    const contact = { reference: "RCV-NEW-BBBBBB", accessKey: "b".repeat(36), question: "سؤال جديد", status: "open" };
    const before = h.writes.length;
    h.storageTicket(JSON.stringify(contact), { key: "unrelated" });
    h.storageTicket(JSON.stringify(contact), { local: false });
    h.storageTicket("{bad json");
    assert.equal(h.writes.length, before);
    h.storageTicket(JSON.stringify(contact), { notify });
    old.finish({ publicId: "RCV-OLD-AAAAAA", status: "answered", humanReply: "Obsolete reply", updatedAt: "2026-11-29 09:00:00" });
    await settleAssistantFetch();
    assert.equal(h.stored.length, 1, "old status must not overwrite a new cross-tab ticket");
    assert.equal(findAssistantElement(h.render(), (node) => node.props.children === "Obsolete reply"), undefined);
    const current = startAssistantTicketCheck(h, contact.reference, contact.accessKey);
    assert.equal(current.body.accessKey, contact.accessKey);
    current.finish({ publicId: contact.reference, status: "answered", humanReply: "رد جديد", updatedAt: "2026-11-29 10:00:00" });
    await settleAssistantFetch();
    assert.equal(h.stored.at(-1)[1].reference, contact.reference);
    assert.equal(h.stored.at(-1)[1].humanReply, "رد جديد");
    cleanup();
    const after = h.writes.length;
    h.storageTicket(JSON.stringify({ ...contact, reference: "RCV-OTHER-CCCCCC" }));
    assert.equal(h.writes.length, after, "storage listener must be removed on unmount");
  }
});

test("assistant adopts a replacement private ticket before a delayed storage event and never sends obsolete credentials", async () => {
  for (const sameReference of [false, true]) {
    const ticket = { reference: "RCV-OLD-ABCDEF", accessKey: "a".repeat(36), question: "Old private question",
      status: "answered", humanReply: "Old private reply", updatedAt: "2026-12-01 03:00:00" };
    const replacement = { reference: sameReference ? ticket.reference : "RCV-NEW-ABCDEF",
      accessKey: "b".repeat(36), question: "New private question", status: "open" };
    const h = assistantHarness(JSON.stringify(ticket));
    const cleanup = h.restoreTicket();
    try {
      const oldClick = findAssistantElement(h.render(), (node) =>
        node.props.variant === "outline" && typeof node.props.onClick === "function").props.onClick;
      h.storageTicket(JSON.stringify(replacement), { notify: false });
      oldClick();
      oldClick();
      assert.equal(h.pending.length, 0, "obsolete credentials must not be sent");
      assert.equal(h.stored.length, 0, "the replacement must not be overwritten");
      assert.equal(findAssistantElement(h.render(), (node) => node.props.children === ticket.humanReply), undefined);
      const current = startAssistantTicketCheck(h, replacement.reference, replacement.accessKey);
      current.finish({ publicId: replacement.reference, status: "answered", humanReply: "New verified reply",
        updatedAt: "2026-12-01 04:00:00" });
      await settleAssistantFetch();
      assert.equal(h.stored.length, 1);
      assert.equal(h.stored[0][1].accessKey, replacement.accessKey);
      assert.equal(h.stored[0][1].humanReply, "New verified reply");
    } finally {
      cleanup();
    }
  }
});

test("assistant respects cross-tab removal of private tickets even before the storage event", async () => {
  for (const key of ["recomvia-support-ticket", null]) {
    for (const notify of [true, false]) {
      const reference = "RCV-SHARED-ABCDEF";
      const ticket = { reference, accessKey: "a".repeat(36), question: "Private support question",
        status: "answered", humanReply: "Private reply", updatedAt: "2026-12-01 03:00:00" };
      const h = assistantHarness(JSON.stringify(ticket));
      const cleanup = h.restoreTicket();
      const find = (predicate) => findAssistantElement(h.render(), predicate);
      const current = startAssistantTicketCheck(h, reference);
      const staleClick = find((node) => node.props.variant === "outline" && typeof node.props.onClick === "function").props.onClick;
      h.storageTicket(null, { key, local: false });
      assert.ok(find((node) => node.props.children === ticket.humanReply));
      h.storageTicket(null, { key, notify });
      if (notify) assert.equal(find((node) => node.props.children === ticket.humanReply), undefined);
      current.finish({ publicId: reference, status: "answered", humanReply: "Late private reply", updatedAt: "2026-12-01 04:00:00" });
      await settleAssistantFetch();
      assert.equal(h.stored.length, 0, "a late lookup must not recreate removed credentials");
      assert.equal(find((node) => node.props.children === reference), undefined);
      assert.equal(find((node) => node.props.children === ticket.humanReply), undefined);
      assert.equal(find((node) => node.props.children === "Late private reply"), undefined);
      const count = h.pending.length;
      staleClick();
      assert.equal(h.pending.length, count);
      const replacement = { ...ticket, reference: "RCV-NEW-ABCDEF", accessKey: "b".repeat(36), humanReply: "New reply" };
      h.storageTicket(JSON.stringify(replacement));
      assert.ok(find((node) => node.props.children === replacement.humanReply));
      cleanup();
    }
  }
});

test("assistant does not fetch or retain removed private tickets before delayed storage events", async () => {
  const reference = "RCV-SHARED-ABCDEF";
  const ticket = { reference, accessKey: "a".repeat(36), question: "Private support question",
    status: "answered", humanReply: "Private reply", updatedAt: "2026-12-01 03:00:00" };
  for (const mode of ["before-click", "rejected", "network", "invalid-response"]) {
    const h = assistantHarness(JSON.stringify(ticket));
    const cleanup = h.restoreTicket();
    const find = (predicate) => findAssistantElement(h.render(), predicate);
    const click = find((node) => node.props.variant === "outline" && typeof node.props.onClick === "function").props.onClick;
    if (mode !== "before-click") click();
    h.storageTicket(null, { notify: false });
    if (mode === "before-click") {
      click();
      assert.equal(h.pending.length, 0, "removed credentials must not be sent");
    } else {
      const request = h.pending.at(-1);
      if (mode === "network") request.fail(new Error("Network unavailable"));
      else if (mode === "rejected") request.finish({ error: "Unavailable" }, 503);
      else request.finish({ publicId: "unrelated", status: "open", humanReply: null });
      await settleAssistantFetch();
    }
    assert.equal(h.stored.length, 0);
    assert.equal(find((node) => node.props.children === reference), undefined);
    assert.equal(find((node) => node.props.children === ticket.humanReply), undefined);
    const count = h.pending.length;
    click();
    assert.equal(h.pending.length, count);
    cleanup();
  }
});

test("assistant preserves newer same-ticket replies across tabs even before storage notification", async () => {
  for (const notify of [true, false]) {
    const h = assistantHarness();
    const cleanup = h.restoreTicket();
    const reference = "RCV-SHARED-ABCDEF";
    await createAssistantTicket(h, reference);
    const old = startAssistantTicketCheck(h, reference);
    const newer = { ...h.stored.at(-1)[1], status: "answered", humanReply: "New shared reply", updatedAt: "2026-12-01 04:00:00" };
    h.storageTicket(JSON.stringify(newer), { notify });
    old.finish({ publicId: reference, status: "open", humanReply: null, updatedAt: "2026-12-01 03:00:00" });
    await settleAssistantFetch();
    assert.equal(h.stored.length, 1, "obsolete response must not overwrite shared storage");
    assert.ok(findAssistantElement(h.render(), (node) => node.props.children === newer.humanReply));
    h.storageTicket(JSON.stringify({ ...newer, humanReply: "Older shared reply", updatedAt: "2026-12-01 02:00:00" }));
    assert.ok(findAssistantElement(h.render(), (node) => node.props.children === newer.humanReply));
    const latest = startAssistantTicketCheck(h, reference);
    latest.finish({ publicId: reference, status: "answered", humanReply: "Latest reply", updatedAt: "2026-12-01 05:00:00" });
    await settleAssistantFetch();
    assert.equal(h.stored.at(-1)[1].humanReply, "Latest reply");
    cleanup();
  }
});

test("assistant accepts a newer server reply over an intermediate same-ticket storage update", async () => {
  const h = assistantHarness();
  const reference = "RCV-SHARED-ABCDEF";
  await createAssistantTicket(h, reference);
  const current = startAssistantTicketCheck(h, reference);
  h.storageTicket(JSON.stringify({ ...h.stored.at(-1)[1], status: "answered", humanReply: "Intermediate reply", updatedAt: "2026-12-01 03:00:00" }), { notify: false });
  current.finish({ publicId: reference, status: "answered", humanReply: "Latest server reply", updatedAt: "2026-12-01 04:00:00" });
  await settleAssistantFetch();
  assert.equal(h.stored.at(-1)[1].humanReply, "Latest server reply");
  const stale = startAssistantTicketCheck(h, reference);
  const count = h.stored.length;
  stale.finish({ publicId: reference, status: "answered", humanReply: "Stale server reply", updatedAt: "2026-12-01 02:00:00" });
  await settleAssistantFetch();
  assert.equal(h.stored.length, count);
  assert.ok(findAssistantElement(h.render(), (node) => node.props.children === "Latest server reply"));
});

test("assistant recovers a ticket with an impossible legacy timestamp without trusting it as newer", async () => {
  const ticket = { reference: "RCV-ABC-123ABC", accessKey: "a".repeat(36), question: "A support question",
    status: "answered", humanReply: "Legacy reply", updatedAt: "2026-12-99 09:00:00" };
  const h = assistantHarness(JSON.stringify(ticket));
  h.restoreTicket();
  const valid = { publicId: ticket.reference, status: "answered", humanReply: "Verified reply", updatedAt: "2026-12-01 09:00:00" };
  startAssistantTicketCheck(h, ticket.reference).finish(valid);
  await settleAssistantFetch();
  assert.equal(h.stored.length, 1);
  assert.deepEqual(h.stored[0][1], { ...ticket, humanReply: valid.humanReply, updatedAt: valid.updatedAt });
  assert.ok(findAssistantElement(h.render(), (node) => node.props.children === valid.humanReply));
});


test("assistant ignores contradictory cross-tab ticket records while retaining a verified reply", async () => {
  for (const notify of [true, false]) {
    const ticket = { reference: "RCV-SHARED-ABCDEF", accessKey: "a".repeat(36), question: "A support question",
      status: "answered", humanReply: "رد موثوق", updatedAt: "2026-12-01 03:00:00" };
    const h = assistantHarness(JSON.stringify(ticket));
    const cleanup = h.restoreTicket();
    const current = startAssistantTicketCheck(h, ticket.reference, ticket.accessKey);
    const contradictory = { ...ticket, status: "open", humanReply: "Unverified reply", updatedAt: "2026-12-01 05:00:00" };
    h.storageTicket(JSON.stringify(contradictory), { notify });
    assert.ok(findAssistantElement(h.render(), (node) => node.props.children === ticket.humanReply));
    assert.equal(findAssistantElement(h.render(), (node) => node.props.children === contradictory.humanReply), undefined);
    current.finish({ publicId: ticket.reference, status: "answered", humanReply: "رد جديد", updatedAt: "2026-12-01 04:00:00" });
    await settleAssistantFetch();
    assert.equal(h.stored.length, 1);
    assert.equal(h.stored[0][1].humanReply, "رد جديد");
    cleanup();
  }
});


test("assistant never reopens a verified answered ticket from a later open snapshot", async () => {
  for (const notify of [true, false]) {
    const ticket = { reference: "RCV-SHARED-ABCDEF", accessKey: "a".repeat(36), question: "A support question",
      status: "answered", humanReply: "رد موثوق", updatedAt: "2026-12-01 03:00:00" };
    const h = assistantHarness(JSON.stringify(ticket));
    const cleanup = h.restoreTicket();
    const current = startAssistantTicketCheck(h, ticket.reference, ticket.accessKey);
    h.storageTicket(JSON.stringify({ ...ticket, status: "open", humanReply: null, updatedAt: "2026-12-01 05:00:00" }), { notify });
    assert.ok(findAssistantElement(h.render(), (node) => node.props.children === ticket.humanReply));
    current.finish({ publicId: ticket.reference, status: "open", humanReply: null, updatedAt: "2026-12-01 06:00:00" });
    await settleAssistantFetch();
    assert.equal(h.stored.length, 0, "open snapshots must not overwrite a confirmed reply");
    assert.ok(findAssistantElement(h.render(), (node) => node.props.children === ticket.humanReply));
    const retry = startAssistantTicketCheck(h, ticket.reference, ticket.accessKey);
    retry.finish({ publicId: ticket.reference, status: "answered", humanReply: "رد أحدث", updatedAt: "2026-12-01 04:00:00" });
    await settleAssistantFetch();
    assert.equal(h.stored.at(-1)[1].humanReply, "رد أحدث");
    cleanup();
  }
});

test("assistant accepts a verified answer over a later open timestamp but recovers undated legacy state", async () => {
  const ticket = { reference: "RCV-ABC-123ABC", accessKey: "a".repeat(36), question: "A support question",
    status: "open", humanReply: null, updatedAt: "2026-12-01 06:00:00" };
  const h = assistantHarness(JSON.stringify(ticket));
  h.restoreTicket();
  startAssistantTicketCheck(h, ticket.reference, ticket.accessKey).finish({ publicId: ticket.reference,
    status: "answered", humanReply: "Verified answer", updatedAt: "2026-12-01 05:00:00" });
  await settleAssistantFetch();
  assert.equal(h.stored.at(-1)[1].humanReply, "Verified answer");

  const legacy = assistantHarness(JSON.stringify({ ...ticket, status: "answered", humanReply: "Legacy reply", updatedAt: "invalid" }));
  legacy.restoreTicket();
  startAssistantTicketCheck(legacy, ticket.reference, ticket.accessKey).finish({ publicId: ticket.reference,
    status: "open", humanReply: null, updatedAt: ticket.updatedAt });
  await settleAssistantFetch();
  assert.equal(legacy.stored.at(-1)[1].status, "open");
  assert.equal(legacy.stored.at(-1)[1].humanReply, null);
});


test("both public scan entry routes protect private resume referrers and retain canonical SEO", () => {
  const base = "https://recomvia.test";
  const ScanExperience = () => null;
  for (const [path, scanImport, canonical] of [
    ["app/page.tsx", "./scan-experience", base],
    ["app/ar/page.tsx", "@/app/scan-experience", base + "/ar"],
  ]) {
    const page = load(path, {
      [scanImport]: { ScanExperience },
      "@/lib/site-config": { SITE_URL: base },
      "@/lib/paypal/availability": { isPayPalPaymentsEnabled: () => false },
    });
    assert.equal(page.metadata.referrer, "origin");
    assert.equal(page.metadata.alternates.canonical, canonical);
    assert.deepEqual(page.metadata.alternates.languages, { en: base, ar: base + "/ar" });
    assert.notEqual(page.metadata.robots?.index, false);
    assert.equal(page.default().props.paymentsEnabled, false);
  }
});

test("identity resume lookup explicitly suppresses the source URL even during client navigation", () => {
  const client = source("app/scan-experience.tsx");
  assert.match(client, /fetch\(`\/api\/scans\?scan=\$\{encodeURIComponent\(scanId\)\}`,\s*\{\s*redirect:\s*"error",\s*referrerPolicy:\s*"origin",\s*signal:\s*controller\.signal\s*\}\)/);
});


function scanRegistrationHarness(modelContext, language = "en", respondToScan, locationSearch = "?resume=saved-scan", locationHash = "") {
  const state = [];
  const refs = [];
  const effects = [];
  const requests = [];
  const requestPolicies = [];
  let resumePolicy;
  let stateIndex = 0;
  let refIndex = 0;
  let resolveResume;
  let resumeSignal;
  const fakeReact = {
    ...React,
    useState: (initial) => {
      const index = stateIndex++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => { state[index] = value; }];
    },
    useRef: (initial) => refs[refIndex++] ??= { current: initial },
    useEffect: (effect) => effects.push(effect),
    useMemo: (callback) => callback(),
    useCallback: (callback) => callback,
  };
  const js = ts.transpileModule(source("app/scan-experience.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  const fakeFetch = async (url, options) => {
    if (url.startsWith("/api/scans?scan=")) {
      resumeSignal = options.signal;
      resumePolicy = { redirect: options.redirect, referrerPolicy: options.referrerPolicy };
      return new Promise((resolve) => { resolveResume = resolve; });
    }
    requests.push({ url, body: JSON.parse(options.body) });
    requestPolicies.push({ redirect: options.redirect, referrerPolicy: options.referrerPolicy });
    if (respondToScan) return respondToScan();
    return Response.json({ status: "needs_clarification", scanId: "mock-scan" });
  };
  const localMocks = {
    ...mocks,
    react: fakeReact,
    "@/app/components/knowledge-assistant": { KnowledgeAssistant: wrap },
    "@/app/components/mobile-site-menu": { MobileSiteMenu: wrap },
    "@/app/components/plans-preview-dialog": { PlansPreviewDialog: wrap },
    "@/components/ui/input": { Input: wrap },
    "@/components/ui/progress": { Progress: wrap },
    "@/lib/knowledge-base": { faqEntries: [] },
    "@/lib/answer-text": { normalizeDisplayText: (value) => value },
    "@/hooks/use-account-entry": { useAccountEntry: () => true },
  };
  const savedDrafts = new Map();
  const timers = new Map();
  let timerId = 0;
  const session = {
    getItem: (key) => savedDrafts.get(key) ?? null,
    setItem: (key, value) => savedDrafts.set(key, value),
    removeItem: (key) => savedDrafts.delete(key),
  };
  const navigations = [];
  const fakeWindow = {
    location: { search: locationSearch, hash: locationHash, assign: (href) => navigations.push(href) },
    setTimeout: (callback) => { timers.set(++timerId, callback); return timerId; },
    clearTimeout: (id) => timers.delete(id),
  };
  new Function("require", "module", "exports", "fetch", "document", "window", "sessionStorage", js)(
    (id) => localMocks[id] ?? require(id), loaded, loaded.exports, fakeFetch, { modelContext }, fakeWindow, session,
  );
  const render = () => {
    stateIndex = 0;
    refIndex = 0;
    effects.length = 0;
    return loaded.exports.ScanExperience({ paymentsEnabled: false, initialLocale: language });
  };
  render();
  const register = () => effects[3]();
  const manualScan = () => {
    const field = findAssistantElement(render(), (node) => node.props["aria-label"] === (language === "ar" ? "موقع أو اسم أو علامة أو موضوع" : "Website, name, brand or topic"));
    field.props.onChange({ target: { value: "Example brand" } });
    const form = findAssistantElement(render(), (node) => node.type === "form");
    form.props.onSubmit({ preventDefault() {} });
  };
  return { register, manualScan, requests, requestPolicies, resumePolicy: () => resumePolicy, render, state, navigations, resume: () => effects[4](),
    savedDrafts, restoreDraft: () => effects[2](),
    runTimers: () => { for (const [id, callback] of timers) { timers.delete(id); callback(); } },
    resumeSignal: () => resumeSignal,
    finishResume: (id = "saved-scan", candidates = [], targetInput = { input: "Old brand", kind: "brand", context: "Old context" }) => resolveResume(Response.json({ scan: {
      id, status: "awaiting_identity", targetInput,
      discovery: { candidates },
    } })),
  };
}

test("homepage navigation preserves its canonical locale and saved identity resume on language switch", () => {
  for (const language of ["en", "ar"]) {
    const home = language === "ar" ? "/ar" : "/";
    const alternate = language === "ar" ? "/" : "/ar";
    for (const [search, hash] of [["?resume=saved-scan", "#product"], ["", ""], ["?resume=one&resume=two", "#product"]]) {
      const h = scanRegistrationHarness(undefined, language, undefined, search, hash);
      const tree = h.render();
      const brand = findAssistantElement(tree, (node) => node.props.className === "shrink-0 rounded-xl" && typeof node.props.href === "string");
      assert.equal(brand?.props.href, home);
      const productHref = `${home}#product`;
      const mobileMenu = findAssistantElement(tree, (node) => Array.isArray(node.props.items) && node.props.ctaHref);
      assert.ok(mobileMenu);
      assert.equal(mobileMenu.props.items[0].href, productHref);
      assert.ok(findAssistantElement(tree, (node) => node.props.href === productHref));
      const toggle = findAssistantElement(tree, (node) => typeof node.props.onClick === "function" &&
        React.Children.toArray(node.props.children).includes(language === "ar" ? "EN" : "العربية"));
      assert.ok(toggle);
      toggle.props.onClick();
      assert.deepEqual(h.navigations, [alternate + search + hash]);
      assert.deepEqual(h.requests, [], "switching locale does not submit another scan");
    }
  }
});

test("sign-in draft restoration respects newer input, explicit identity resume and newer stored drafts", async () => {
  const key = "recomvia-pending-input";
  const saved = JSON.stringify({ input: "Saved brand", kind: "brand", clarification: "Saved context" });
  for (const language of ["en", "ar"]) {
    const fresh = () => scanRegistrationHarness(undefined, language, undefined, "");
    const normal = fresh();
    normal.savedDrafts.set(key, saved);
    normal.restoreDraft();
    normal.runTimers();
    assert.deepEqual([normal.state[1], normal.state[5], normal.state[6]], ["Saved brand", "brand", "Saved context"]);
    assert.equal(normal.savedDrafts.has(key), false);

    const edited = fresh();
    edited.savedDrafts.set(key, saved);
    edited.restoreDraft();
    const label = language === "ar" ? "موقع أو اسم أو علامة أو موضوع" : "Website, name, brand or topic";
    findAssistantElement(edited.render(), (node) => node.props["aria-label"] === label).props.onChange({ target: { value: "New brand" } });
    edited.runTimers();
    assert.equal(edited.state[1], "New brand");
    assert.equal(edited.state[6], "");
    assert.equal(edited.savedDrafts.has(key), false);

    const resume = scanRegistrationHarness(undefined, language);
    resume.savedDrafts.set(key, saved);
    resume.restoreDraft();
    resume.resume();
    resume.finishResume();
    await settleAssistantFetch();
    resume.runTimers();
    assert.equal(resume.state[1], "Old brand");
    assert.equal(resume.state[7].scanId, "saved-scan");

    const newer = fresh();
    newer.savedDrafts.set(key, saved);
    newer.restoreDraft();
    newer.savedDrafts.set(key, "newer draft");
    newer.runTimers();
    assert.equal(newer.savedDrafts.get(key), "newer draft");
    assert.equal(newer.state[1], "");

    const invalid = fresh();
    invalid.savedDrafts.set(key, JSON.stringify({ input: 123, kind: {}, clarification: [] }));
    invalid.restoreDraft();
    invalid.runTimers();
    assert.equal(invalid.state[1], "");
    const cancelled = fresh();
    cancelled.savedDrafts.set(key, saved);
    cancelled.restoreDraft()();
    cancelled.runTimers();
    assert.equal(cancelled.state[1], "");
    assert.equal(cancelled.savedDrafts.get(key), saved);
  }
});

test("saved identity resume restores only the requested scan when the draft is untouched", async () => {
  for (const language of ["en", "ar"]) {
    const h = scanRegistrationHarness(undefined, language);
    const cleanup = h.resume();
    assert.deepEqual(h.resumePolicy(), { redirect: "error", referrerPolicy: "origin" });
    h.finishResume();
    await settleAssistantFetch();
    assert.equal(h.state[1], "Old brand");
    assert.equal(h.state[5], "brand");
    assert.equal(h.state[6], "Old context");
    assert.equal(h.state[7].scanId, "saved-scan");
    cleanup();
    assert.equal(h.resumeSignal().aborted, true);
    const mismatch = scanRegistrationHarness(undefined, language);
    mismatch.resume();
    mismatch.finishResume("different-scan");
    await settleAssistantFetch();
    assert.equal(mismatch.state[1], "");
    assert.equal(mismatch.state[7], null);
  }
});

test("late identity resume never replaces a newer draft or scan", async () => {
  for (const language of ["en", "ar"]) {
    const label = language === "ar" ? "موقع أو اسم أو علامة أو موضوع" : "Website, name, brand or topic";
    const fields = [
      [(node) => node.props["aria-label"] === label, "New brand", 1],
      [(node) => node.type === "select", "person", 5],
      [(node) => node.props.maxLength === 200, "New context", 6],
    ];
    for (const [findField, value, index] of fields) {
      const h = scanRegistrationHarness(undefined, language);
      h.resume();
      findAssistantElement(h.render(), findField).props.onChange({ target: { value } });
      h.finishResume();
      await settleAssistantFetch();
      assert.equal(h.state[index], value);
      assert.equal(h.state[7], null);
      assert.equal(h.requests.length, 0);
    }
    let tool;
    const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language);
    h.resume();
    h.register();
    await tool.execute({ input: "New scan" });
    h.finishResume();
    await settleAssistantFetch();
    assert.equal(h.state[1], "New scan");
    assert.equal(h.state[7], null);
    assert.equal(h.state[8], true);
    assert.equal(h.requests.length, 1);
    const unmounted = scanRegistrationHarness(undefined, language);
    const cleanup = unmounted.resume();
    cleanup();
    unmounted.finishResume();
    await settleAssistantFetch();
    assert.equal(unmounted.resumeSignal().aborted, true);
    assert.equal(unmounted.state[7], null);
  }
});

test("manual and browser-tool scans share a single in-flight slot and release it on failure or success", async () => {
  for (const language of ["en", "ar"]) {
    for (const first of ["manual", "tool"]) {
      let tool;
      const pending = [];
      const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language,
        () => new Promise((resolve) => pending.push(resolve)));
      const cleanup = h.register();
      let active;
      if (first === "tool") active = tool.execute({ input: "First brand" });
      else h.manualScan();
      assert.equal(h.requests.length, 1);
      const busy = language === "ar" ? /يوجد تحليل جارٍ/ : /already running/;
      await assert.rejects(tool.execute({ input: "Other brand" }), busy);
      const form = findAssistantElement(h.render(), (node) => node.type === "form");
      form.props.onSubmit({ preventDefault() {} });
      assert.equal(h.requests.length, 1, "queued form and tool callbacks must not send a second request");
      assert.equal(h.state[2], "scanning");
      assert.equal(h.state[4], "", "duplicate form callback must not replace the visible error");
      assert.equal(h.state[1], first === "tool" ? "First brand" : "Example brand");

      pending.shift()(Response.json({ code: "engine_failed" }, { status: 503 }));
      if (active) await assert.rejects(active, language === "ar" ? /غير متاح/ : /temporarily unavailable/);
      await settleAssistantFetch();
      assert.equal(h.state[2], "idle");

      const retry = tool.execute({ input: "Retry brand" });
      assert.equal(h.requests.length, 2);
      pending.shift()(Response.json({ status: "needs_clarification", scanId: "retry-scan" }));
      assert.equal((await retry).scanId, "retry-scan");
      assert.equal(h.state[8], true);
      const next = tool.execute({ input: "Next brand" });
      assert.equal(h.requests.length, 3, "successful clarification must release the slot");
      pending.shift()(Response.json({ status: "needs_clarification", scanId: "next-scan" }));
      assert.equal((await next).scanId, "next-scan");
      cleanup();
    }
  }
});

test("a fresh analysis discards identity prompts from a previous analysis even on failure", async () => {
  for (const language of ["en", "ar"]) {
    for (const previousStatus of ["needs_confirmation", "needs_clarification"]) {
      let tool;
      const responses = [];
      const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language,
        () => new Promise((resolve) => responses.push(resolve)));
      const cleanup = h.register();
      const first = tool.execute({ input: "Old brand" });
      responses.shift()(Response.json({ status: previousStatus, scanId: "old-scan", candidates: [] }));
      await first;
      assert.equal(h.state[7]?.scanId ?? null, previousStatus === "needs_confirmation" ? "old-scan" : null);
      assert.equal(h.state[8], previousStatus === "needs_clarification");

      const next = tool.execute({ input: "New brand" });
      assert.equal(h.state[7], null);
      assert.equal(h.state[8], false);
      responses.shift()(Response.json({ code: "engine_failed" }, { status: 503 }));
      await assert.rejects(next, language === "ar" ? /غير متاح/ : /temporarily unavailable/);
      assert.equal(h.state[1], "New brand");
      assert.equal(h.state[7], null);
      assert.equal(h.state[8], false);
      assert.equal(h.state[2], "idle");
      assert.equal(h.requests.length, 2);
      cleanup();
    }
  }
});

test("input-only browser scans do not inherit a previous manual target kind or context", async () => {
  for (const language of ["en", "ar"]) {
    let tool;
    const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language);
    findAssistantElement(h.render(), (node) => node.type === "select").props.onChange({ target: { value: "person" } });
    findAssistantElement(h.render(), (node) => node.props.maxLength === 200).props.onChange({ target: { value: "Old personal context" } });
    h.manualScan();
    await settleAssistantFetch();
    assert.deepEqual(h.requests[0].body, { input: "Example brand", kind: "person", context: "Old personal context", language });
    const cleanup = h.register();
    await assert.rejects(tool.execute({ input: " " }));
    assert.equal(h.state[5], "person");
    assert.equal(h.state[6], "Old personal context");
    assert.equal(h.requests.length, 1);

    await tool.execute({ input: "https://example.com" });
    assert.deepEqual(h.requests[1].body, { input: "https://example.com", kind: "auto", context: "", language });
    assert.equal(h.state[1], "https://example.com");
    assert.equal(h.state[5], "auto");
    assert.equal(h.state[6], "");
    cleanup();
  }
});

test("analysis target fields cannot change while a request is in flight", async () => {
  for (const language of ["en", "ar"]) {
    for (const resultStatus of ["needs_confirmation", "engine_failed"]) {
      let tool;
      const responses = [];
      const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language,
        () => new Promise((resolve) => responses.push(resolve)));
      const label = language === "ar" ? "موقع أو اسم أو علامة أو موضوع" : "Website, name, brand or topic";
      const fields = [
        [(node) => node.props["aria-label"] === label, "Different brand", 1],
        [(node) => node.type === "select", "person", 5],
        [(node) => node.props.maxLength === 200, "Different context", 6],
      ];
      const before = fields.map(([find]) => findAssistantElement(h.render(), find));
      const cleanup = h.register();
      const request = tool.execute({ input: "Original brand" });
      for (const [i, [find, value]] of fields.entries()) {
        const field = findAssistantElement(h.render(), find);
        assert.equal(field.props.disabled, true);
        // Even queued events from the previous render cannot mutate the active target.
        before[i].props.onChange({ target: { value } });
        field.props.onChange({ target: { value } });
      }
      assert.deepEqual([h.state[1], h.state[5], h.state[6]], ["Original brand", "auto", ""]);
      assert.equal(h.requests.length, 1);
      if (resultStatus === "needs_confirmation") {
        responses.shift()(Response.json({ status: resultStatus, scanId: "original-scan", candidates: [] }));
        await request;
        assert.equal(h.state[7].scanId, "original-scan");
      } else {
        responses.shift()(Response.json({ code: resultStatus }, { status: 503 }));
        await assert.rejects(request);
      }
      for (const [find, value, index] of fields) {
        const field = findAssistantElement(h.render(), find);
        assert.equal(field.props.disabled, false);
        field.props.onChange({ target: { value } });
        assert.equal(h.state[index], value);
      }
      assert.equal(h.state[7], null);
      cleanup();
    }
  }
});

test("identity actions reject obsolete prompts and cannot dismiss an active confirmation", async () => {
  for (const language of ["en", "ar"]) {
    let tool;
    const responses = [];
    const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language,
      () => new Promise((resolve) => responses.push(resolve)));
    const cleanup = h.register();
    const candidate = { id: "candidate", name: "Example", description: "Example brand", category: "Brand", country: "US", sources: [] };
    const prompt = (scanId) => Response.json({ status: "needs_confirmation", scanId, candidates: [candidate] });
    const chooseText = language === "ar" ? "هذا هو المقصود — تابع" : "This is the one — continue";
    const noneText = language === "ar" ? "لا شيء من هذه النتائج" : "None of these";
    const button = (label) => findAssistantElement(h.render(), (node) => node.props.children === label && typeof node.props.onClick === "function");

    const first = tool.execute({ input: "First brand" });
    responses.shift()(prompt("first-scan"));
    await first;
    const oldChoose = button(chooseText).props.onClick;
    const oldNone = button(noneText).props.onClick;
    const label = language === "ar" ? "موقع أو اسم أو علامة أو موضوع" : "Website, name, brand or topic";
    findAssistantElement(h.render(), (node) => node.props["aria-label"] === label).props.onChange({ target: { value: "Second brand" } });
    oldChoose();
    oldNone();
    assert.equal(h.requests.length, 1);
    assert.equal(h.state[7], null);
    assert.equal(h.state[8], false);
    assert.equal(h.state[1], "Second brand");

    const second = tool.execute({ input: "Second brand" });
    responses.shift()(prompt("second-scan"));
    await second;
    oldChoose();
    oldNone();
    assert.equal(h.requests.length, 2);
    assert.equal(h.state[7].scanId, "second-scan");
    const choose = button(chooseText).props.onClick;
    const none = button(noneText).props.onClick;
    choose();
    assert.deepEqual(h.requests[2].body, { scanId: "second-scan", candidateId: "candidate" });
    assert.equal(button(noneText).props.disabled, true);
    none();
    choose();
    assert.equal(h.requests.length, 3);
    assert.equal(h.state[7].scanId, "second-scan");
    assert.equal(h.state[8], false);
    responses.shift()(Response.json({ code: "engine_failed" }, { status: 503 }));
    await settleAssistantFetch();
    assert.equal(button(noneText).props.disabled, false);
    // Failure preserves the current prompt so the user can deliberately dismiss it.
    button(noneText).props.onClick();
    choose();
    assert.equal(h.requests.length, 3);
    assert.equal(h.state[7], null);
    assert.equal(h.state[8], true);
    cleanup();
  }
});

test("optional scan tool registration failures never disable manual analysis", async () => {
  for (const reject of [
    () => { throw new Error("host unavailable"); },
    () => Promise.reject(new Error("host denied")),
  ]) {
    let signal;
    let tool;
    const h = scanRegistrationHarness({ registerTool: (registered, options) => {
      tool = registered;
      signal = options.signal;
      return reject();
    } });
    const cleanup = h.register();
    await Promise.resolve();
    assert.equal(signal.aborted, true);
    await assert.rejects(tool.execute({ input: "Obsolete callback" }), /no longer active/);
    assert.equal(h.requests.length, 0);
    h.manualScan();
    await settleAssistantFetch();
    assert.deepEqual(h.requests.map((request) => request.url), ["/api/scans"]);
    assert.equal(h.requests[0].body.input, "Example brand");
    cleanup();
  }
});

test("retired scan browser tool callbacks cannot issue an analysis after cleanup", async () => {
  let tool;
  let signal;
  const h = scanRegistrationHarness({ registerTool: (registered, options) => {
    tool = registered;
    signal = options.signal;
  } });
  const cleanup = h.register();
  assert.equal(signal.aborted, false);
  assert.equal((await tool.execute({ input: "Example brand" })).status, "needs_clarification");
  assert.equal(h.requests.length, 1);
  cleanup();
  assert.equal(signal.aborted, true);
  await assert.rejects(tool.execute({ input: "Obsolete callback" }), /no longer active/);
  assert.equal(h.requests.length, 1);
  assert.equal(scanRegistrationHarness().register(), undefined);
});


test("printed visibility reports distinguish missing search evidence from a measured negative in both languages", () => {
  const { PrintableReport } = load("app/report/printable-report.tsx", {
    "@/app/components/safe-markdown": { SafeMarkdown: () => null },
    "@/lib/analysis-target": { safeSourceUrl: () => null },
  });
  const scan = {
    displayName: "Example", methodologyVersion: "entity-v1", actualVisibilityScore: null,
    readinessScore: null, categoryScores: {}, findings: [], issueCount: 0, criticalCount: 0,
    createdAt: "2026-12-01", language: "en", country: "US",
  };
  const run = {
    id: "run-1", intent: "discovery", model: "mock", surfaceType: "api_with_search",
    responseText: "A stored answer", error: null, analysis: { brandVisible: false },
    citations: [], sources: [], prompt: "An unbranded question",
  };
  const render = (ar, engineRuns, changes = {}) => renderToStaticMarkup(React.createElement(PrintableReport, {
    scan: { ...scan, engineRuns, ...changes }, ar, starter: false, plan: "Growth",
  }));
  for (const ar of [false, true]) {
    const missing = ar ? "غياب الملاحظات لا يعني انعدام الظهور" : "Missing observations do not mean zero visibility";
    const unavailable = ar ? "غير قابل للقياس في هذه الملاحظة" : "Not measurable in this observation";
    const negative = ar ? "غير مكتشف" : "Not detected";
    const excluded = ar ? "مستبعد من درجة الظهور" : "Excluded from visibility score";
    assert.ok(render(ar, []).includes(missing));
    for (const change of [
      { error: "provider failed" }, { responseText: null }, { responseText: "  " },
      { surfaceType: "api_without_search" },
    ]) {
      const html = render(ar, [{ ...run, ...change }]);
      assert.ok(html.includes(missing));
      assert.ok(html.includes(unavailable));
      assert.ok(!html.includes(negative));
    }
    for (const intent of ["identity", "entity_resolution", "topic"]) {
      const html = render(ar, [{ ...run, intent }]);
      assert.ok(html.includes(excluded));
      assert.ok(!html.includes(negative));
    }
    const valid = render(ar, [run], { actualVisibilityScore: 0 });
    assert.ok(valid.includes(negative));
    assert.ok(valid.includes(ar ? "0 من 1" : "0 of 1"));
    assert.ok(!valid.includes(missing));
    const mixed = render(ar, [
      { ...run, analysis: { brandVisible: true } },
      { ...run, id: "run-2", responseText: null },
    ]);
    assert.ok(mixed.includes(ar ? "1 من 1" : "1 of 1"));
    assert.ok(mixed.includes(unavailable));
    const topic = render(ar, [], { target: { kind: "topic" } });
    assert.ok(topic.includes(ar ? "ولا تُحتسب له درجة ظهور" : "no personal or brand visibility score applies"));
    assert.ok(!topic.includes(missing));
  }
});


test("interactive report distinguishes unavailable evidence from measured negatives in both languages", () => {
  let tab = "summary";
  const { ReportContent } = load("app/report/report-content.tsx", {
    ...mocks,
    react: { ...React, useState: () => [tab, () => {}] },
    "./analysis-insights-view": { AnalysisInsightsView: () => null },
    "@/app/components/app-shell": { AppShell: wrap, StatusPill: wrap },
    "@/app/components/safe-markdown": { SafeMarkdown: () => null },
    "@/hooks/use-site-locale": { useSiteLocale: () => locale },
    "@/lib/analysis-target": { safeSourceUrl: () => null },
    "@/lib/answer-text": { normalizeDisplayText: (value) => value },
    "@/lib/report-copy": { REPORT_PAYWALL_COPY: {} },
    "@/lib/report-print": { printReportHref: () => "/report/print" },
  });
  const scan = {
    id: "scan-1", displayName: "Example", status: "completed", siteId: "site-1",
    readinessScore: null, actualVisibilityScore: null, issueCount: 0, criticalCount: 0,
    engineRunCount: 0, findings: [], categoryScores: {}, methodologyVersion: "entity-v1",
    language: "en", country: "US",
  };
  const entitlement = { canViewStarterReport: true, canViewFullReport: true, reportLevel: "full" };
  const run = {
    id: "run-1", intent: "discovery", model: "mock", provider: "mock",
    surfaceType: "api_with_search", responseText: "A stored answer", error: null,
    analysis: { brandVisible: false, recommendationStatus: "not_recommended", competitorsMentioned: [] },
    citations: [], sources: [], prompt: "An unbranded question", usage: {},
  };
  const render = (section, engineRuns, changes = {}) => {
    tab = section;
    return renderToStaticMarkup(React.createElement(ReportContent, {
      displayName: "Tester",
      report: { scan: { ...scan, engineRuns, ...changes }, entitlement },
    }));
  };
  for (const language of ["en", "ar"]) {
    locale = language;
    const ar = language === "ar";
    const missing = ar ? "غياب الملاحظات لا يعني انعدام الظهور" : "Missing observations do not mean zero visibility";
    const unavailable = ar ? "غير قابل للقياس في هذه الملاحظة" : "Not measurable in this observation";
    const negative = ar ? "غير مكتشف" : "Not detected";
    const recommendation = ar ? "مكتشفة؛ راجع السياق" : "Detected; review context";
    assert.ok(render("summary", []).includes(missing));
    for (const change of [
      { error: "provider failed" }, { responseText: null }, { responseText: "  " },
      { surfaceType: "api_without_search" },
    ]) {
      const unavailableRun = { ...run, ...change, analysis: { ...run.analysis, recommendationStatus: "recommended" } };
      assert.ok(render("summary", [unavailableRun]).includes(missing));
      const html = render("answers", [unavailableRun]);
      assert.ok(html.includes(unavailable));
      assert.ok(!html.includes(negative));
      assert.ok(!html.includes(recommendation));
    }
    for (const intent of ["identity", "entity_resolution", "topic"]) {
      const html = render("answers", [{ ...run, intent }]);
      assert.ok(!html.includes(negative));
      assert.ok(!html.includes(unavailable));
    }
    assert.ok(render("summary", [run], { actualVisibilityScore: 0 }).includes(ar ? "0 من 1" : "0 of 1"));
    assert.ok(render("answers", [run]).includes(negative));
    const mixed = [{ ...run, analysis: { ...run.analysis, brandVisible: true } }, { ...run, id: "run-2", responseText: "  " }];
    assert.ok(render("summary", mixed).includes(ar ? "1 من 1" : "1 of 1"));
    assert.ok(render("answers", mixed).includes(unavailable));
    assert.ok(!render("summary", [], { target: { kind: "topic" } }).includes(missing));
  }
});

test("staff reply never displays untrusted HTTP or transport diagnostics and retains its draft", async () => {
  const h = staffReplyHarness();
  h.ticketButton(0).onClick();
  const draft = "رد عربي واضح للعميل";
  h.editor().onChange({ target: { value: draft } });
  const cases = [
    [400, "Check the reply and try again. Your draft has been retained."],
    [403, "The ticket or staff access could not be verified. Your draft has been retained."],
    [404, "The ticket or staff access could not be verified. Your draft has been retained."],
    [408, "Reply could not be confirmed. Your draft has been retained. It may already have been saved; verify the ticket in another tab before retrying."],
    [413, "Reply is too large to send. Please shorten it."],
    [429, "Reply could not be saved. Your draft has been retained."],
    [500, "Reply could not be confirmed. Your draft has been retained. It may already have been saved; verify the ticket in another tab before retrying."],
    [503, "Reply could not be confirmed. Your draft has been retained. It may already have been saved; verify the ticket in another tab before retrying."],
  ];
  const verify = (expected, requests) => {
    assert.equal(h.element((node) => node.props.role === "alert").children, expected);
    assert.equal(h.dialog().open, true);
    assert.equal(h.editor().value, draft);
    assert.equal(h.editor().disabled, false);
    assert.equal(h.pending.length, requests, "no automatic retry");
    assert.equal(h.summary().children.join(""), "Showing 2 of 2 loaded tickets");
  };
  for (const [status, expected] of cases) {
    const count = h.pending.length + 1;
    h.publish().onClick();
    h.pending.at(-1).finish({ error: "private database or proxy diagnostic" }, status);
    await settleAssistantFetch();
    verify(expected, count);
  }
  const fallback = "Reply could not be confirmed. Your draft has been retained. It may already have been saved; verify the ticket in another tab before retrying.";
  for (const fail of [
    (request) => request.raw("<html>private proxy timeout</html>", 408),
    (request) => request.raw("<html>private proxy diagnostic</html>", 502),
    (request) => request.raw("private malformed JSON", 200),
    (request) => request.fail(new Error("private transport diagnostic")),
  ]) {
    const count = h.pending.length + 1;
    h.publish().onClick();
    fail(h.pending.at(-1));
    await settleAssistantFetch();
    verify(fallback, count);
  }
  h.publish().onClick();
  h.pending.at(-1).finish({ ok: true, status: "answered", ticketId: 2 });
  await settleAssistantFetch();
  verify(fallback, cases.length + 5);
  h.publish().onClick();
  assert.deepEqual(h.pending.at(-1).body, { reply: draft });
  h.pending.at(-1).finish({ ok: true, status: "answered", ticketId: 1 });
  await settleAssistantFetch();
  assert.equal(h.dialog().open, false);
  assert.equal(h.summary().children.join(""), "Showing 1 of 2 loaded tickets");
});


test("dashboard history separates same-named target kinds and recovers when the selected target disappears", () => {
  let selection = "";
  const { DashboardContent } = load("app/dashboard/dashboard-content.tsx", {
    ...mocks,
    react: { ...React, useState: () => [selection, (value) => { selection = value; }] },
    "@/hooks/use-site-locale": { useSiteLocale: () => locale },
    "@/app/components/app-shell": { AppShell: ({ action, children }) => React.createElement(React.Fragment, null, action, children), StatusPill: wrap },
    "./monitoring-controls": { MonitoringControls: () => null },
    "./project-slot-controls": { ProjectSlotControls: () => null },
  });
  const row = (id, kind, name) => ({
    id, target: { kind, name }, displayName: name, status: "completed",
    createdAt: "2026-12-04 12:00:00", readinessScore: null, actualVisibilityScore: null,
  });
  const person = row("person-1", "person", "Example");
  const brand = row("brand-1", "brand", "Example");
  const topic = row("topic-1", "topic", "Example");
  const legacy = { ...row("legacy-1", "website", "Example"), target: null };
  const sameBrand = row("brand-2", "brand", "Example");
  const rows = [person, brand, topic, legacy, sameBrand];
  const render = (scans, canUseFixCredits = false) => renderToStaticMarkup(React.createElement(DashboardContent, {
    displayName: "Tester", latest: null, scans, entitlement: { planId: "free", canUseFixCredits },
    monitoringSchedules: [], projectSlots: [],
  }));
  for (const lang of ["en", "ar"]) {
    locale = lang;
    selection = "";
    const all = render(rows);
    assert.equal((all.match(/<option/g) || []).length, 5, "one option for each kind plus all");
    assert.ok(all.includes(lang === "en" ? "Showing 5 of 5 loaded recent analyses" : "عرض 5 من 5 تحليلًا حديثًا محمّلًا"));
    assert.ok(all.includes(lang === "en" ? "not the entire history" : "وليس على السجل الكامل"));
    for (const text of lang === "en" ? ["Personal brand", "Brand", "Topic", "Website"] : ["علامة شخصية", "علامة", "موضوع", "موقع"]) {
      assert.ok(all.includes("Example · " + text));
    }
    selection = JSON.stringify(["brand", "Example"]);
    const filtered = render(rows);
    assert.ok(filtered.includes(lang === "en" ? "Showing 2 of 5 loaded recent analyses" : "عرض 2 من 5 تحليلًا حديثًا محمّلًا"));
    assert.match(filtered, /role="status"/);
    assert.match(filtered, /href="\/report\?scan=brand-1"/);
    assert.match(filtered, /href="\/report\?scan=brand-2"/);
    assert.doesNotMatch(filtered, /href="\/report\?scan=(person-1|topic-1|legacy-1)"/);
    assert.match(render([person, topic]), /href="\/report\?scan=person-1"/);
    const one = render([legacy]);
    assert.match(one, /href="\/report\?scan=legacy-1"/);
    assert.doesNotMatch(one, /<select/);
    selection = JSON.stringify(["website", "Example"]);
    const legacyOnly = render(rows);
    assert.match(legacyOnly, /href="\/report\?scan=legacy-1"/);
    assert.doesNotMatch(legacyOnly, /href="\/report\?scan=(person-1|topic-1|brand-1|brand-2)"/);
    const empty = render([]);
    assert.ok(empty.includes(lang === "en" ? "Showing 0 of 0 loaded recent analyses" : "عرض 0 من 0 تحليلًا حديثًا محمّلًا"));
    assert.ok(empty.includes(lang === "en" ? "No recent analyses to display." : "لا توجد تحليلات حديثة لعرضها."));
    assert.doesNotMatch(empty, /href="\/report\?scan=/);
    assert.doesNotMatch(empty, /<select/);
    const home = lang === "ar" ? "/ar" : "/";
    const pricing = lang === "ar" ? "/ar/pricing" : "/pricing";
    assert.ok(empty.includes(`href="${home}"`));
    assert.ok(empty.includes(`href="${pricing}"`));
    assert.ok(!empty.includes(`href="${lang === "ar" ? "/" : "/ar"}"`));
    assert.ok(!empty.includes(`href="${lang === "ar" ? "/pricing" : "/ar/pricing"}"`));
    const pending = { ...person, id: "saved_scan-1", status: "awaiting_identity" };
    selection = "";
    const pendingHtml = render([pending, brand]);
    assert.ok(pendingHtml.includes(`href="${home}?resume=saved_scan-1"`));
    assert.ok(!pendingHtml.includes(`href="${lang === "ar" ? "/" : "/ar"}?resume=saved_scan-1"`));
    assert.match(pendingHtml, /href="\/report\?scan=brand-1"/);
    const paid = render([pending], true);
    assert.ok(paid.includes('href="/fix-center"'));
    assert.ok(!paid.includes(`href="${pricing}"`));
  }
});


test("incomplete reports never offer a Starter purchase on locked tabs", () => {
  let tab = "summary";
  const { ReportContent } = load("app/report/report-content.tsx", {
    ...mocks,
    react: { ...React, useState: () => [tab, () => {}] },
    "./analysis-insights-view": { AnalysisInsightsView: () => null },
    "@/app/components/app-shell": { AppShell: wrap, StatusPill: wrap },
    "@/app/components/safe-markdown": { SafeMarkdown: () => null },
    "@/hooks/use-site-locale": { useSiteLocale: () => locale },
    "@/lib/analysis-target": { safeSourceUrl: () => null },
    "@/lib/answer-text": { normalizeDisplayText: (value) => value },
    "@/lib/report-copy": load("lib/report-copy.ts", { "./plans": plans }),
    "@/lib/report-print": { printReportHref: () => "/report/print" },
  });
  const render = (status) => renderToStaticMarkup(React.createElement(ReportContent, {
    displayName: "Tester",
    report: {
      scan: {
        id: "scan-1", displayName: "Example", status,
        methodologyVersion: "entity-v1", language: "en", country: "US",
        readinessScore: null, actualVisibilityScore: null,
        categoryScores: {}, issueCount: 0, criticalCount: 0, engineRunCount: 0,
      },
      entitlement: { canViewStarterReport: false, canViewFullReport: false, reportLevel: "summary" },
    },
  }));
  for (const lang of ["en", "ar"]) {
    locale = lang;
    for (const section of ["summary", "identity", "answers", "technical"]) {
      tab = section;
      for (const status of ["running", "failed", "awaiting_identity", "needs_clarification"]) {
        const html = render(status);
        assert.doesNotMatch(html, /href="\/subscriptions\?/);
        assert.ok(html.includes(lang === "ar" ? "لا يمكن فتح تقرير غير مكتمل عبر Starter." : "An incomplete analysis cannot be unlocked with Starter."));
        if (status === "awaiting_identity") assert.match(html, /href="\/\?resume=scan-1"/);
      }
      const completed = render("completed");
      assert.match(completed, /href="\/subscriptions\?flow=starter&amp;scan=scan-1"/);
      assert.match(completed, /href="\/subscriptions\?plan=essential"/);
    }
  }
});


test("ticket lookup deadline releases the status button and ignores late headers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const h = assistantHarness();
    const reference = "RCV-TIMEOUT-ABCDEF";
    await createAssistantTicket(h, reference);
    const button = () => findAssistantElement(h.render(), (node) =>
      node.props.variant === "outline" && typeof node.props.onClick === "function").props;
    const stalled = startAssistantTicketCheck(h, reference);
    t.mock.timers.tick(9_999);
    assert.equal(stalled.signal.aborted, false);
    assert.equal(button().disabled, true);
    t.mock.timers.tick(1);
    await settleAssistantFetch();
    assert.equal(stalled.signal.aborted, true);
    assert.equal(button().disabled, false);
    assert.ok(findAssistantElement(h.render(), (node) => node.props.role === "alert"));
    assert.equal(h.stored.length, 1);
    assert.equal(h.pending.length, 3, "no automatic retry");
    const retry = startAssistantTicketCheck(h, reference);
    retry.finish({ publicId: reference, status: "answered", humanReply: "Verified reply", updatedAt: "2026-12-05 10:00:00" });
    await settleAssistantFetch();
    const writes = h.writes.length;
    let bodyReads = 0;
    stalled.finishResponse({ ok: true, status: 200, json: async () => {
      bodyReads++;
      return { publicId: reference, status: "answered", humanReply: "Late reply", updatedAt: "2026-12-05 11:00:00" };
    } });
    await settleAssistantFetch();
    assert.equal(bodyReads, 0);
    assert.equal(h.writes.length, writes);
    assert.equal(h.stored.at(-1)[1].humanReply, "Verified reply");
    t.mock.timers.tick(10_000);
    assert.equal(retry.signal.aborted, false, "success clears its deadline");
  } finally {
    t.mock.timers.reset();
  }
});

test("a stalled ticket body cannot unlock or replace a newer ticket lookup", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finishBody;
  const body = new Promise((resolve) => { finishBody = resolve; });
  try {
    const h = assistantHarness();
    await createAssistantTicket(h, "RCV-OLD-ABCDEF");
    const stalled = startAssistantTicketCheck(h, "RCV-OLD-ABCDEF");
    let reads = 0;
    stalled.finishResponse({ ok: true, status: 200, json: () => { reads++; return body; } });
    await Promise.resolve();
    assert.equal(reads, 1);
    t.mock.timers.tick(9_999);
    await createAssistantTicket(h, "RCV-NEW-ABCDEF");
    const latest = startAssistantTicketCheck(h, "RCV-NEW-ABCDEF");
    const writes = h.writes.length;
    t.mock.timers.tick(1);
    await settleAssistantFetch();
    assert.equal(stalled.signal.aborted, true);
    assert.equal(latest.signal.aborted, false);
    assert.equal(h.writes.length, writes, "obsolete timeout cannot clear the active loading state");
    latest.finish({ publicId: "RCV-NEW-ABCDEF", status: "answered", humanReply: "رد موثق", updatedAt: "2026-12-05 10:00:00" });
    await settleAssistantFetch();
    const after = h.writes.length;
    finishBody({ publicId: "RCV-OLD-ABCDEF", status: "answered", humanReply: "Obsolete", updatedAt: "2026-12-05 11:00:00" });
    await settleAssistantFetch();
    assert.equal(h.writes.length, after);
    assert.equal(h.stored.at(-1)[1].reference, "RCV-NEW-ABCDEF");
    assert.equal(h.stored.at(-1)[1].humanReply, "رد موثق");
  } finally {
    finishBody();
    t.mock.timers.reset();
  }
});

test("staff reply deadline preserves uncertain drafts and ignores late headers or body", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    for (const stallBody of [false, true]) {
      const h = staffReplyHarness();
      h.ticketButton(0).onClick();
      const draft = "رد واضح للعميل";
      h.editor().onChange({ target: { value: draft } });
      h.publish().onClick();
      const stalled = h.pending[0];
      const confirmation = { ok: true, status: "answered", ticketId: 1 };
      let finishBody;
      const body = new Promise((resolve) => { finishBody = resolve; });
      let reads = 0;
      const lateResponse = { ok: true, status: 200, json: () => { reads++; return body; } };
      if (stallBody) {
        stalled.finishResponse(lateResponse);
        await settleAssistantFetch();
        assert.equal(reads, 1);
      }
      t.mock.timers.tick(9_999);
      assert.equal(stalled.signal.aborted, false);
      assert.equal(h.editor().disabled, true);
      t.mock.timers.tick(1);
      await settleAssistantFetch();
      assert.equal(stalled.signal.aborted, true);
      assert.equal(h.editor().disabled, false);
      assert.equal(h.editor().value, draft);
      assert.match(h.element((node) => node.props.role === "alert").children, /may already have been saved/);
      assert.equal(h.pending.length, 1, "no automatic retry");
      assert.equal(h.dialog().open, true);
      h.editor().onChange({ target: { value: "A revised staff reply" } });
      h.publish().onClick();
      const current = h.pending[1];
      if (stallBody) finishBody(confirmation);
      else stalled.finishResponse(lateResponse);
      await settleAssistantFetch();
      assert.equal(reads, stallBody ? 1 : 0);
      assert.equal(h.editor().disabled, true);
      assert.equal(h.dialog().open, true);
      assert.equal(h.editor().value, "A revised staff reply");
      current.finish(confirmation);
      await settleAssistantFetch();
      assert.equal(h.dialog().open, false);
      t.mock.timers.tick(10_000);
      assert.equal(current.signal.aborted, false, "success clears the deadline");
    }
  } finally {
    t.mock.timers.reset();
  }
});


test("staff planning draft deadline preserves fields and rejects late confirmations", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    for (const stallBody of [false, true]) {
      const h = staffProposalHarness();
      h.fill(staffDraftValues);
      const first = h.submit()(staffSubmitEvent);
      const stalled = h.pending[0];
      const confirmation = h.confirmation();
      let finishBody;
      const body = new Promise((resolve) => { finishBody = resolve; });
      let reads = 0;
      const lateResponse = { status: 201, json: () => { reads++; return body; } };
      if (stallBody) {
        stalled.finishResponse(lateResponse);
        await Promise.resolve();
        assert.equal(reads, 1);
      }
      t.mock.timers.tick(9_999);
      assert.equal(stalled.signal.aborted, false);
      assert.ok(h.fields().every((field) => field.disabled));
      t.mock.timers.tick(1);
      await first;
      assert.equal(stalled.signal.aborted, true);
      assert.ok(h.fields().every((field) => !field.disabled));
      assert.deepEqual(h.fields().map((field) => field.value), staffDraftValues);
      assert.match(h.alert(), /may already have been saved/);
      assert.match(h.alert(), /سجل المقترحات/);
      assert.equal(h.refreshes(), 0);
      assert.equal(h.pending.length, 1, "no automatic duplicate draft");
      const revised = [...staffDraftValues];
      revised[1] += " إضافي";
      h.fill(revised);
      const retry = h.submit()(staffSubmitEvent);
      const current = h.pending[1];
      if (stallBody) finishBody(confirmation);
      else stalled.finishResponse(lateResponse);
      await settleAssistantFetch();
      assert.equal(reads, stallBody ? 1 : 0);
      assert.equal(h.refreshes(), 0);
      assert.deepEqual(h.fields().map((field) => field.value), revised);
      assert.ok(h.fields().every((field) => field.disabled));
      current.finish(h.confirmation(4));
      await retry;
      assert.equal(h.refreshes(), 1);
      assert.deepEqual(h.fields().map((field) => field.value), ["", "", "", ""]);
      t.mock.timers.tick(10_000);
      assert.equal(current.signal.aborted, false, "successful confirmation clears its deadline");
    }
  } finally {
    t.mock.timers.reset();
  }
});


test("scan transport and malformed response diagnostics stay private in both entry paths and languages", async () => {
  for (const language of ["en", "ar"]) {
    const expected = language === "ar" ? "تعذر إكمال الفحص الحي للموقع." : "Unable to complete the live website scan.";
    for (const mode of ["manual", "tool"]) {
      for (const failure of [
        () => { throw new Error("private upstream URL and transport diagnostic"); },
        () => { throw new TypeError("Unexpected redirect to private proxy"); },
        () => new Response("<html>private proxy diagnostic</html>", { status: 502 }),
        () => new Response("private malformed JSON", { status: 200 }),
        () => Response.json(null),
        () => Response.json([]),
        () => Response.json({ code: { toString: null, valueOf: null } }, { status: 502 }),
        () => Response.json({ code: ["scan_limit"] }, { status: 429 }),
        () => Response.json({ code: "__proto__" }, { status: 502 }),
        () => Response.json({ code: "constructor" }, { status: 502 }),
        () => Response.json({ code: "unknown_private_code", error: "private diagnostics" }, { status: 502 }),
      ]) {
        let tool;
        let attempt = 0;
        const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language,
          () => attempt++ === 0 ? failure() : Response.json({ status: "needs_clarification", scanId: "retry-scan" }), "");
        const cleanup = h.register();
        if (mode === "manual") {
          h.manualScan();
          await settleAssistantFetch();
          assert.equal(h.state[4], expected);
        } else {
          await assert.rejects(tool.execute({ input: "Example brand" }), (error) => error.message === expected);
        }
        assert.equal(h.state[2], "idle");
        assert.equal(h.requests.length, 1, "no automatic retry");
        assert.deepEqual(h.requestPolicies, [{ redirect: "error", referrerPolicy: "origin" }]);
        assert.equal((await tool.execute({ input: "Retry brand" })).scanId, "retry-scan");
        assert.equal(h.requests.length, 2);
        assert.deepEqual(h.requestPolicies[1], h.requestPolicies[0]);
        cleanup();
      }
    }
  }
});

test("scan sign-in recovery preserves input even when the 401 response has no JSON", async () => {
  const key = "recomvia-pending-input";
  for (const language of ["en", "ar"]) {
    const expected = language === "ar" ? "سجل الدخول لبدء التحليل." : "Sign in to start your analysis.";
    for (const mode of ["manual", "tool"]) {
      for (const body of [null, "<html>private authentication diagnostic</html>"]) {
        let tool;
        const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language,
          () => new Response(body, { status: 401 }), "");
        const cleanup = h.register();
        if (mode === "manual") {
          h.manualScan();
          await settleAssistantFetch();
          assert.equal(h.state[4], expected);
        } else {
          await assert.rejects(tool.execute({ input: "Example brand" }), (error) => error.message === expected);
        }
        assert.equal(h.state[2], "idle");
        assert.equal(h.state[9], true);
        assert.deepEqual(JSON.parse(h.savedDrafts.get(key)), { input: "Example brand", kind: "auto", clarification: "" });
        assert.equal(h.requests.length, 1, "no automatic retry");
        cleanup();
      }
    }
  }
});


test("malformed identity candidates never reach the prompt or its source links", async () => {
  const candidate = { id: "candidate", name: "Example", description: "Example brand", category: "Brand", country: "US", sources: ["https://example.com/evidence"] };
  const invalid = [
    {},
    [null],
    [{ ...candidate, id: 123 }],
    [{ ...candidate, name: {} }],
    [{ ...candidate, sources: null }],
    [{ ...candidate, sources: ["javascript:alert(1)"] }],
    [{ ...candidate, sources: ["https://user:pass@example.com"] }],
    [{ ...candidate, sources: [42] }],
  ];
  for (const language of ["en", "ar"]) {
    const expected = language === "ar" ? "تعذر إكمال الفحص الحي للموقع." : "Unable to complete the live website scan.";
    for (const candidates of invalid) {
      let tool;
      let attempts = 0;
      const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language,
        () => Response.json({ status: "needs_confirmation", scanId: "scan-id", candidates: attempts++ === 0 ? candidates : [candidate] }), "");
      const cleanup = h.register();
      await assert.rejects(tool.execute({ input: "Example brand" }), (error) => error.message === expected);
      assert.equal(h.state[7], null);
      assert.equal(h.state[2], "idle");
      assert.equal(h.requests.length, 1);
      h.render();
      assert.equal((await tool.execute({ input: "Example brand" })).scanId, "scan-id");
      assert.deepEqual(h.state[7].candidates, [candidate]);
      h.render();
      cleanup();

      const resumed = scanRegistrationHarness(undefined, language);
      const stop = resumed.resume();
      resumed.finishResume("saved-scan", candidates);
      await settleAssistantFetch();
      assert.equal(resumed.state[7], null);
      assert.equal(resumed.state[1], "");
      resumed.render();
      stop();
    }
    const manual = scanRegistrationHarness(undefined, language,
      () => Response.json({ status: "needs_confirmation", scanId: {}, candidates: [candidate] }), "");
    manual.manualScan();
    await settleAssistantFetch();
    assert.equal(manual.state[4], expected);
    assert.equal(manual.state[7], null);
    assert.equal(manual.state[2], "idle");

    const resumed = scanRegistrationHarness(undefined, language);
    const stop = resumed.resume();
    resumed.finishResume("saved-scan", [candidate]);
    await settleAssistantFetch();
    assert.deepEqual(resumed.state[7].candidates, [candidate]);
    resumed.render();
    stop();
  }
});


test("completed scan preview rejects malformed reports and accepts summary and full report responses", async () => {
  const summary = {
    id: "completed-scan", status: "completed", target: { kind: "website", name: "Example" },
    readinessScore: 80, actualVisibilityScore: 0, issueCount: 2, criticalCount: 1,
    engineRunCount: 3, categoryScores: { "Technical AEO": 80 },
  };
  const invalid = [
    null, [], true, {},
    { ...summary, id: "private/report?scan=other" },
    { ...summary, status: "running" },
    { ...summary, readinessScore: "80" },
    { ...summary, actualVisibilityScore: 101 },
    { ...summary, issueCount: {} },
    { ...summary, engineRunCount: -1 },
    { ...summary, categoryScores: null },
    { ...summary, categoryScores: { "Technical AEO": {} } },
    { ...summary, target: { kind: "unknown", name: "Example" } },
  ];
  for (const language of ["en", "ar"]) {
    const expected = language === "ar" ? "تعذر إكمال الفحص الحي للموقع." : "Unable to complete the live website scan.";
    for (const scan of invalid) {
      let tool;
      let attempts = 0;
      const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language,
        () => Response.json({ scan: attempts++ === 0 ? scan : summary, cached: false }), "");
      const cleanup = h.register();
      await assert.rejects(tool.execute({ input: "Example brand" }), (error) => error.message === expected);
      assert.equal(h.state[2], "idle");
      assert.equal(h.state[3], null);
      assert.equal(h.requests.length, 1, "no automatic retry");
      h.render();
      const retry = await tool.execute({ input: "Example brand" });
      assert.equal(retry.scanId, summary.id);
      assert.equal(retry.actualVisibilityScore, 0);
      assert.equal(h.state[2], "done");
      h.render();
      cleanup();
    }
    const manual = scanRegistrationHarness(undefined, language,
      () => Response.json({ scan: { ...summary, categoryScores: undefined } }), "");
    manual.manualScan();
    await settleAssistantFetch();
    assert.equal(manual.state[4], expected);
    assert.equal(manual.state[3], null);
    manual.render();

    for (const target of [null, { kind: "topic", name: "Example topic", aliases: [], country: "Global" }]) {
      let tool;
      const scan = { ...summary, target, readinessScore: null, actualVisibilityScore: null, categoryScores: {} };
      const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language,
        () => Response.json({ scan, cached: true }), "");
      const cleanup = h.register();
      const result = await tool.execute({ input: "Example topic" });
      assert.equal(result.cached, true);
      assert.equal(result.readinessScore, null);
      assert.deepEqual(result.target, target);
      assert.equal(h.state[2], "done");
      h.render();
      cleanup();
    }
  }
});


test("identity resume rejects ambiguous selectors and malformed saved target fields", async () => {
  for (const language of ["en", "ar"]) {
    for (const query of ["?resume=", "?resume=one&resume=two", "?resume=one&resume=one",
      "?resume=private%2Freport", "?resume=" + "x".repeat(101)]) {
      const h = scanRegistrationHarness(undefined, language, undefined, query);
      h.resume();
      assert.equal(h.resumeSignal(), undefined, "invalid selectors must not fetch");
      assert.equal(h.state[7], null);
    }
    const valid = { input: "Example brand", kind: "brand", context: "Example context" };
    for (const target of [null, [], {}, { ...valid, input: {} }, { ...valid, input: " " },
      { ...valid, kind: "invalid" }, { ...valid, kind: null }, { ...valid, context: [] },
      { ...valid, context: null }]) {
      const h = scanRegistrationHarness(undefined, language);
      const stop = h.resume();
      h.finishResume("saved-scan", [], target);
      await settleAssistantFetch();
      assert.equal(h.state[7], null);
      assert.equal(h.state[1], "");
      h.render();
      stop();
    }
    const h = scanRegistrationHarness(undefined, language);
    const stop = h.resume();
    h.finishResume("saved-scan", [], valid);
    await settleAssistantFetch();
    assert.deepEqual([h.state[1], h.state[5], h.state[6]], [valid.input, valid.kind, valid.context]);
    assert.equal(h.state[7].scanId, "saved-scan");
    h.render();
    stop();
  }
});

test("identity response selectors must be bounded and candidate IDs unique", async () => {
  const candidate = { id: "candidate_1", name: "Example", description: "Example brand", category: "Brand", country: "US", sources: [] };
  const invalidIds = ["", " ", "invalid/id", "invalid id", "عربي", "x".repeat(101), null, 42];
  for (const language of ["en", "ar"]) {
    const expected = language === "ar" ? "تعذر إكمال الفحص الحي للموقع." : "Unable to complete the live website scan.";
    for (const status of ["needs_confirmation", "needs_clarification"]) {
      for (const scanId of invalidIds) {
        let tool;
        const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language,
          () => Response.json({ status, scanId, candidates: [candidate] }), "");
        const stop = h.register();
        await assert.rejects(tool.execute({ input: "Example brand" }), (error) => error.message === expected);
        assert.equal(h.state[7], null);
        assert.equal(h.state[2], "idle");
        assert.equal(h.requests.length, 1);
        stop();
      }
    }
    for (const candidates of [...invalidIds.map((id) => [{ ...candidate, id }]),
      [candidate, { ...candidate, name: "Different identity" }]]) {
      const h = scanRegistrationHarness(undefined, language);
      const stop = h.resume();
      h.finishResume("saved-scan", candidates);
      await settleAssistantFetch();
      assert.equal(h.state[7], null);
      assert.equal(h.state[1], "");
      stop();
      const manual = scanRegistrationHarness(undefined, language,
        () => Response.json({ status: "needs_confirmation", scanId: "scan_1", candidates }), "");
      manual.manualScan();
      await settleAssistantFetch();
      assert.equal(manual.state[4], expected);
      assert.equal(manual.state[7], null);
      assert.equal(manual.requests.length, 1);
    }
    let tool;
    const candidates = [candidate, { ...candidate, id: "candidate-2" }];
    const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language,
      () => Response.json({ status: "needs_confirmation", scanId: "scan_1", candidates }), "");
    const stop = h.register();
    assert.equal((await tool.execute({ input: "Example brand" })).scanId, "scan_1");
    assert.deepEqual(h.state[7].candidates, candidates);
    h.render();
    stop();
  }
});


test("oversized scan targets and manual context are rejected without a network request", async () => {
  for (const language of ["en", "ar"]) {
    const expected = language === "ar"
      ? "الحد الأقصى للهدف 500 حرف وللتوضيح 200 حرف."
      : "Use at most 500 characters for the target and 200 for identifying context.";
    let tool;
    const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language, undefined, "");
    const stop = h.register();
    const target = language === "ar" ? "ع" : "x";
    const oversized = target.repeat(501);
    await assert.rejects(tool.execute({ input: oversized }), (error) => error.message === expected);
    assert.equal(h.requests.length, 0);
    assert.equal(h.state[2], "idle");
    assert.equal(h.state[1], "");
    const field = findAssistantElement(h.render(), (node) => node.props["aria-label"] === (language === "ar" ? "موقع أو اسم أو علامة أو موضوع" : "Website, name, brand or topic"));
    field.props.onChange({ target: { value: oversized } });
    const submit = () => findAssistantElement(h.render(), (node) => node.type === "form").props.onSubmit({ preventDefault() {} });
    submit();
    await settleAssistantFetch();
    assert.equal(h.state[4], expected);
    assert.equal(h.requests.length, 0);
    assert.equal(h.state[1], oversized);
    h.state[1] = "Example brand";
    h.state[6] = target.repeat(201);
    submit();
    await settleAssistantFetch();
    assert.equal(h.state[4], expected);
    assert.equal(h.requests.length, 0);
    assert.equal(h.state[6].length, 201);
    // A browser tool supplies its own target and must not inherit manual context.
    await tool.execute({ input: "Example brand" });
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].body.context, "");
    stop();
    // A URL at the outer length bound is not rejected by the client.
    let boundaryTool;
    const boundary = scanRegistrationHarness({ registerTool: (registered) => { boundaryTool = registered; } }, language, undefined, "");
    const cleanup = boundary.register();
    const url = "https://example.test/" + "x".repeat(479);
    assert.equal(url.length, 500);
    await boundaryTool.execute({ input: url });
    assert.equal(boundary.requests.length, 1);
    cleanup();
  }
});

test("identity confirmation cannot replace its saved prompt with a discovery response", async () => {
  const candidate = { id: "candidate", name: "Example", description: "Example brand", category: "Brand", country: "US", sources: [] };
  const completed = {
    id: "original-scan", status: "completed", target: { kind: "brand", name: "Example" },
    readinessScore: null, actualVisibilityScore: 0, issueCount: 0, criticalCount: 0,
    engineRunCount: 2, categoryScores: {},
  };
  for (const language of ["en", "ar"]) {
    const expected = language === "ar" ? "تعذر إكمال الفحص الحي للموقع." : "Unable to complete the live website scan.";
    for (const status of ["needs_confirmation", "needs_clarification"]) {
      for (const scanId of ["original-scan", "unrelated-scan"]) {
        const responses = [
          Response.json({ status: "needs_confirmation", scanId: "original-scan", candidates: [candidate] }, { status: 202 }),
          Response.json({ status, scanId, candidates: [{ ...candidate, id: "other-candidate" }] }, { status: 202 }),
          Response.json({ scan: completed, cached: false }, { status: 201 }),
        ];
        const h = scanRegistrationHarness(undefined, language, () => responses.shift(), "");
        h.manualScan();
        await settleAssistantFetch();
        const original = h.state[7];
        assert.equal(original.scanId, "original-scan");
        const chooseText = language === "ar" ? "هذا هو المقصود — تابع" : "This is the one — continue";
        const choose = () => findAssistantElement(h.render(), (node) => node.props.children === chooseText && typeof node.props.onClick === "function");
        choose().props.onClick();
        await settleAssistantFetch();
        assert.equal(h.state[4], expected);
        assert.equal(h.state[2], "idle");
        assert.equal(h.state[7], original);
        assert.equal(h.state[8], false);
        assert.equal(h.state[3], null);
        assert.equal(h.requests.length, 2, "no automatic retry");
        assert.deepEqual(h.requestPolicies[1], { redirect: "error", referrerPolicy: "origin" });
        choose().props.onClick();
        await settleAssistantFetch();
        assert.deepEqual(h.requests.slice(1).map((request) => request.body), [
          { scanId: "original-scan", candidateId: "candidate" },
          { scanId: "original-scan", candidateId: "candidate" },
        ]);
        assert.equal(h.state[2], "done");
        assert.equal(h.state[7], null);
        assert.equal(h.state[3].id, "original-scan");
      }
    }
  }
});


test("recognized string scan error codes retain their localized public messages", async () => {
  for (const language of ["en", "ar"]) {
    const expected = language === "ar"
      ? "هذا الاختيار لم يعد متاحًا."
      : "This selection is no longer available.";
    let tool;
    const h = scanRegistrationHarness({ registerTool: (registered) => { tool = registered; } }, language,
      () => Response.json({ code: "invalid_choice", error: "private server details" }, { status: 409 }), "");
    const stop = h.register();
    await assert.rejects(tool.execute({ input: "Example brand" }), (error) => error.message === expected);
    assert.equal(h.state[2], "idle");
    assert.equal(h.requests.length, 1);
    stop();
  }
});


test("editing scan inputs never presents a previous report as the new target", async () => {
  const summary = {
    id: "previous-scan", status: "completed", target: { kind: "brand", name: "Example brand" },
    readinessScore: null, actualVisibilityScore: 73, issueCount: 0, criticalCount: 0,
    engineRunCount: 3, categoryScores: {},
  };
  for (const language of ["en", "ar"]) {
    const label = language === "ar" ? "موقع أو اسم أو علامة أو موضوع" : "Website, name, brand or topic";
    const fields = [
      [(node) => node.props["aria-label"] === label, "New brand", 1],
      [(node) => node.type === "select", "person", 5],
      [(node) => node.props.maxLength === 200, "New context", 6],
    ];
    for (const [findField, value, index] of fields) {
      let calls = 0;
      const h = scanRegistrationHarness(undefined, language, () => Response.json({
        scan: calls++ === 0 ? summary : { ...summary, id: "next-scan", actualVisibilityScore: 25 },
      }), "");
      h.manualScan();
      await settleAssistantFetch();
      assert.equal(h.state[2], "done");
      assert.equal(h.state[3].actualVisibilityScore, 73);
      assert.ok(findAssistantElement(h.render(), (node) => node.props.href === "/report?scan=previous-scan"));
      findAssistantElement(h.render(), findField).props.onChange({ target: { value } });
      assert.equal(h.state[index], value);
      assert.equal(h.state[2], "idle");
      assert.equal(h.state[3], null);
      assert.equal(h.requests.length, 1, "editing must not trigger another analysis");
      assert.equal(findAssistantElement(h.render(), (node) => node.props.href === "/report?scan=previous-scan"), undefined);
      findAssistantElement(h.render(), (node) => node.type === "form").props.onSubmit({ preventDefault() {} });
      await settleAssistantFetch();
      assert.equal(h.requests.length, 2);
      assert.equal(h.state[2], "done");
      assert.equal(h.state[3].actualVisibilityScore, 25);
      assert.ok(findAssistantElement(h.render(), (node) => node.props.href === "/report?scan=next-scan"));
    }
  }
});

test("FAQ citation anchors reveal only known answers and preserve ordinary filtering in both languages", () => {
  const entries = [
    { id: "what-is-recomvia", category: "Platform", question: "What is Recomvia?", answer: "Visibility reports", questionAr: "ما هي المنصة؟", answerAr: "تقارير الظهور" },
    { id: "report-access", category: "Reports", question: "Report access", answer: "Private reports", questionAr: "إتاحة التقرير", answerAr: "تقارير خاصة" },
  ];
  const originalWindow = globalThis.window;
  try {
    for (const language of ["en", "ar"]) {
      const state = [], effects = [], listeners = new Map(), timers = new Map();
      let cursor = 0, timerId = 0;
      globalThis.window = {
        location: { pathname: language === "ar" ? "/ar/faq" : "/faq", hash: "#what-is-recomvia" },
        setTimeout: (callback) => { timers.set(++timerId, callback); return timerId; },
        clearTimeout: (id) => timers.delete(id),
        addEventListener: (name, callback) => listeners.set(name, callback),
        removeEventListener: (name, callback) => {
          assert.equal(listeners.get(name), callback);
          listeners.delete(name);
        },
      };
      const Accordion = () => null;
      const Input = () => null;
      const { FaqExplorer } = load("app/faq/faq-explorer.tsx", {
        react: {
          useState: (initial) => {
            const index = cursor++;
            if (!(index in state)) state[index] = initial;
            return [state[index], (next) => { state[index] = typeof next === "function" ? next(state[index]) : next; }];
          },
          useEffect: (callback) => effects.push(callback),
          useMemo: (callback) => callback(),
        },
        "lucide-react": icons,
        "@/components/ui/accordion": { Accordion, AccordionContent: wrap, AccordionItem: wrap, AccordionTrigger: wrap },
        "@/components/ui/button": { Button },
        "@/components/ui/input": { Input },
        "@/lib/site-locale": { pageDisplayLocale: () => language, readStoredSiteLocale: () => language, SITE_LOCALE_EVENT: "recomvia:locale-change" },
      });
      const render = () => { cursor = 0; return FaqExplorer({ entries, initialLocale: language }); };
      const accordion = () => findAssistantElement(render(), (node) => node.type === Accordion);
      render();
      const cleanups = effects.slice().map((effect) => effect());
      for (const callback of [...timers.values()]) callback();
      assert.deepEqual(accordion().props.value, ["what-is-recomvia"]);
      accordion().props.onValueChange([]);
      assert.deepEqual(accordion().props.value, [], "manual closing remains available");
      const filter = findAssistantElement(render(), (node) => node.type === "button" && node.props.children === (language === "ar" ? "المنصة" : "Platform"));
      filter.props.onClick();
      const input = findAssistantElement(render(), (node) => node.type === Input);
      input.props.onChange({ target: { value: language === "ar" ? "المنصة" : "Recomvia" } });
      const changeHash = (hash) => { window.location.hash = hash; listeners.get("hashchange")(); };
      for (const unknown of ["#missing", "#%ZZ", "", "#__proto__"]) {
        changeHash(unknown);
        assert.equal(state[1], "Platform");
        assert.equal(state[2], language === "ar" ? "المنصة" : "Recomvia");
        assert.deepEqual(accordion().props.value, []);
      }
      changeHash("#report-access");
      assert.equal(state[1], "All");
      assert.equal(state[2], "");
      assert.deepEqual(accordion().props.value, ["report-access"]);
      changeHash("#report-access");
      assert.deepEqual(accordion().props.value, ["report-access"]);
      changeHash("#what-is-recomvia");
      assert.deepEqual(accordion().props.value, ["report-access", "what-is-recomvia"]);
      // Arabic spelling and optional marks should not hide a documented answer,
      // regardless of the currently displayed language. English remains case-insensitive.
      const search = (value) => findAssistantElement(render(), (node) => node.type === Input)
        .props.onChange({ target: { value } });
      const hasEntry = (id) => Boolean(findAssistantElement(render(), (node) => node.props.id === id));
      for (const query of ["اتاحة التقرير", "إِتَاحَةُ   التَّقْرِير", "إتـاحة التقرير", "ا\u0655تاحة التقرير", "PRIVATE REPORTS"]) {
        search(query);
        assert.equal(hasEntry("report-access"), true, query);
        assert.equal(hasEntry("what-is-recomvia"), false, query);
      }
      for (const query of ["\u064b\u0640", "غير موجود", "reports private"]) {
        search(query);
        assert.equal(hasEntry("report-access"), false, query);
        assert.equal(hasEntry("what-is-recomvia"), false, query);
      }
      search("اتاحة التقرير");
      findAssistantElement(render(), (node) => node.type === "button" && node.props.children === (language === "ar" ? "المنصة" : "Platform")).props.onClick();
      assert.equal(hasEntry("report-access"), false, "category still constrains normalized matches");
      changeHash("#report-access");
      assert.equal(state[2], "");
      assert.equal(hasEntry("report-access"), true, "citation clears normalized search");
      for (const cleanup of cleanups) cleanup();
      assert.equal(listeners.size, 0);
      assert.equal(timers.size, 0);
    }
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});

test("mobile navigation close control is localized and positioned at the logical end", () => {
  const Close = () => null;
  const Dialog = { Root: wrap, Trigger: wrap, Close, Portal: wrap, Overlay: wrap, Content: wrap, Title: wrap, Description: wrap };
  const sheet = load("components/ui/sheet.tsx", {
    "radix-ui": { Dialog },
    "lucide-react": icons,
    "@/lib/utils": { cn: (...classes) => classes.filter(Boolean).join(" ") },
  });
  const { MobileSiteMenu } = load("app/components/mobile-site-menu.tsx", {
    ...mocks,
    "@/components/ui/sheet": sheet,
  });
  for (const [direction, side, closeLabel] of [
    ["ltr", "left", "Close menu"],
    ["rtl", "right", "إغلاق القائمة"],
  ]) {
    const items = Array.from({ length: 8 }, (_, index) => ({ href: `/page-${index}`, label: `Page ${index}` }));
    const tree = MobileSiteMenu({ items, direction, ctaLabel: "Start", ctaHref: "/dashboard" });
    const content = findAssistantElement(tree, (node) => node.type === sheet.SheetContent);
    const language = direction === "rtl" ? "ar" : "en";
    const trigger = findAssistantElement(tree, (node) => node.type === sheet.SheetTrigger);
    assert.equal(trigger.props.children.props["aria-label"], language === "ar" ? "فتح القائمة الرئيسية" : "Open menu");
    assert.equal(trigger.props.children.props.children.props["aria-hidden"], "true");
    assert.equal(content.props.lang, language);
    assert.equal(content.props.dir, direction);
    assert.equal(content.props.side, side);
    assert.equal(content.props.closeLabel, closeLabel);
    // A short landscape viewport must be able to scroll the entire menu,
    // including the final link and CTA, without shrinking or clipping them.
    assert.match(content.props.className, /\bmax-w-full\b/);
    assert.match(content.props.className, /\boverflow-y-auto\b/);
    assert.match(content.props.className, /\boverscroll-contain\b/);
    const nav = findAssistantElement(content, (node) => node.type === "nav");
    assert.match(nav.props.className, /\bshrink-0\b/);
    assert.equal(nav.props["aria-label"], language === "ar" ? "القائمة الرئيسية" : "Main navigation");
    assert.equal(nav.props.children.length, items.length);
    for (const item of items) {
      const link = findAssistantElement(nav, (node) => node.props.href === item.href);
      assert.ok(link);
      assert.ok(findAssistantElement(link, (node) => node.props["aria-hidden"] === "true"));
    }
    assert.ok(findAssistantElement(nav, (node) => node.props.href === items.at(-1).href));
    const footer = findAssistantElement(content, (node) => node.type === "div" && node.props.className?.includes("border-t"));
    assert.match(footer.props.className, /\bshrink-0\b/);
    const cta = findAssistantElement(footer, (node) => node.props.href === "/dashboard");
    assert.ok(cta);
    assert.ok(findAssistantElement(cta, (node) => node.props["aria-hidden"] === "true"));
    const custom = MobileSiteMenu({ items, direction, menuLabel: "Custom trigger" });
    assert.equal(findAssistantElement(custom, (node) => node.type === sheet.SheetTrigger).props.children.props["aria-label"], "Custom trigger");
    const header = findAssistantElement(content, (node) => node.type === sheet.SheetHeader);
    assert.match(header.props.className, /\bshrink-0\b/);
    const rendered = sheet.SheetContent(content.props);
    const close = findAssistantElement(rendered, (node) => node.type === Close);
    assert.ok(close);
    assert.match(close.props.className, /\bend-4\b/);
    assert.doesNotMatch(close.props.className, /\bright-4\b/);
    assert.equal(findAssistantElement(close, (node) => node.type === "span").props.children, closeLabel);
    assert.ok(findAssistantElement(close, (node) => node.props["aria-hidden"] === "true"));
  }
  const defaultClose = findAssistantElement(sheet.SheetContent({ children: null }), (node) => node.type === Close);
  assert.equal(findAssistantElement(defaultClose, (node) => node.type === "span").props.children, "Close");
  assert.equal(findAssistantElement(sheet.SheetContent({ showCloseButton: false }), (node) => node.type === Close), undefined);
});


test("contact topic selector exposes a bilingual name and direction without changing submitted categories", async () => {
  for (const [language, direction, label] of [["ar", "rtl", "الموضوع"], ["en", "ltr", "Topic"]]) {
    const h = contactHarness({ locale: language });
    const selector = () => findAssistantElement(h.render(), (node) =>
      typeof node.props.onValueChange === "function" && typeof node.props.value === "string");
    assert.equal(selector().props.dir, direction);
    assert.equal(selector().props.value, "Product & sales");
    assert.ok(findAssistantElement(h.render(), (node) => node.props["aria-label"] === label));
    selector().props.onValueChange("Technical support");
    assert.equal(selector().props.value, "Technical support");
    const form = findAssistantElement(h.render(), (node) => node.type === "form");
    const submit = form.props.onSubmit({ preventDefault() {} });
    assert.equal(h.pending.length, 1);
    assert.equal(h.pending[0].body.question, "[Technical support] A valid support message");
    assert.equal(selector().props.disabled, true);
    h.pending[0].finish({ error: "Rejected" }, 400);
    await submit;
    assert.equal(selector().props.disabled, false);
  }
});

test("select item reserves logical end space for its indicator", () => {
  const select = source("components/ui/select.tsx");
  assert.match(select, /py-1\.5 pe-8 ps-2 text-sm/);
  assert.match(select, /data-slot="select-item-indicator"\s+className="absolute end-2 /);
});

test("report markdown does not manufacture external source links from non-URL text", () => {
  const answerText = load("lib/answer-text.ts");
  const readiness = load("lib/live-readiness.ts", {
    "./ai-visibility": {},
    "./answer-text": answerText,
  });
  const analysisTarget = load("lib/analysis-target.ts", {
    "./live-readiness": readiness,
    "./ai-visibility": {},
    "./answer-text": answerText,
  });
  const { SafeMarkdown } = load("app/components/safe-markdown.tsx", {
    "@/lib/analysis-target": analysisTarget,
    "@/lib/answer-text": answerText,
  });
  const render = (text) => renderToStaticMarkup(React.createElement(SafeMarkdown, { text }));
  for (const [label, destination] of [
    ["Bare hostname", "example.org/article"],
    ["مصدر نسبي", "/article"],
    ["Network path", "//example.org/article"],
    ["Local source", "http://127.0.0.1/private"],
    ["Unsafe credentials", "https://user:pass@example.org/"],
    ["Broken scheme", "https:///example.org"],
    ["Other scheme", "javascript:alert"],
  ]) {
    const html = render("[" + label + "](" + destination + ")");
    assert.ok(html.includes(label), destination);
    assert.doesNotMatch(html, /<a\b|href=/, destination);
  }
  for (const [label, destination, expected] of [
    ["Verified source", "https://example.org/article?a=1&b=2", "https://example.org/article?a=1&amp;b=2"],
    ["المصدر", "HTTP://example.org/research", "http://example.org/research"],
  ]) {
    const html = render("[" + label + "](" + destination + ")");
    assert.ok(html.includes('href="' + expected + '"'));
    assert.ok(html.includes(label));
    assert.match(html, /target="_blank"/);
    assert.match(html, /rel="noopener noreferrer"/);
  }
});

test("public footer navigation exposes three distinct localized landmarks on both page shells", () => {
  const { PublicShell } = load("app/components/public-shell.tsx", {
    ...mocks,
    "next/navigation": { useRouter: () => ({ push() {} }) },
    "@/hooks/use-account-entry": { useAccountEntry: () => false },
    "@/app/scan-experience": { BrandMark: () => null },
    "@/app/components/knowledge-assistant": { KnowledgeAssistant: () => null },
    "@/app/components/mobile-site-menu": { MobileSiteMenu: () => null },
  });
  for (const language of ["en", "ar"]) {
    const labels = language === "ar" ? ["المنصة", "المصادر", "الشركة"] : ["Platform", "Resources", "Company"];
    const html = renderToStaticMarkup(React.createElement(PublicShell, { initialLocale: language }, "Test"));
    const footer = html.match(/<footer\b[\s\S]*?<\/footer>/)?.[0];
    assert.ok(footer);
    assert.deepEqual(Array.from(footer.matchAll(/<nav aria-label="([^"]+)"/g), (match) => match[1]), labels);
    assert.equal((footer.match(/<nav\b/g) || []).length, labels.length);
    const tree = scanRegistrationHarness(undefined, language, undefined, "").render();
    const homeFooter = findAssistantElement(tree, (node) => node.type === "footer");
    assert.ok(homeFooter);
    for (const label of labels) {
      assert.ok(findAssistantElement(homeFooter, (node) => node.type === "nav" && node.props["aria-label"] === label), label);
    }
  }
});


test("public language switches identify the destination language and hide the decorative globe", () => {
  const { PublicShell } = load("app/components/public-shell.tsx", {
    ...mocks,
    "next/navigation": { useRouter: () => ({ push() {} }) },
    "@/hooks/use-account-entry": { useAccountEntry: () => false },
    "@/app/scan-experience": { BrandMark: () => null },
    "@/app/components/knowledge-assistant": { KnowledgeAssistant: () => null },
    "@/app/components/mobile-site-menu": { MobileSiteMenu: () => null },
    "@/components/ui/button": {
      Button: ({ asChild, variant, size, children, ...props }) => asChild ? children : React.createElement("button", props, children),
    },
    "lucide-react": { Globe2: (props) => React.createElement("svg", props) },
  });
  for (const [language, destination, label, visible] of [["ar", "en", "English", "EN"], ["en", "ar", "العربية", "العربية"]]) {
    const html = renderToStaticMarkup(React.createElement(PublicShell, { initialLocale: language }, "Test"));
    const buttons = Array.from(html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g), (match) => match[0]);
    const button = buttons.find((markup) => markup.includes('aria-label="' + label + '"'));
    assert.ok(button, label);
    assert.ok(button.includes('lang="' + destination + '"'));
    assert.ok(button.includes('type="button"'));
    assert.match(button, /<svg\b[^>]*aria-hidden="true"/);
    assert.ok(button.endsWith(visible + "</button>"));
    const home = scanRegistrationHarness(undefined, language, undefined, "");
    const toggle = findAssistantElement(home.render(), (node) => typeof node.props.onClick === "function" &&
      React.Children.toArray(node.props.children).includes(visible));
    assert.ok(toggle);
    assert.equal(toggle.props.lang, destination);
    assert.equal(toggle.props["aria-label"], label);
    assert.equal(toggle.props.type, "button");
    const globe = React.Children.toArray(toggle.props.children).find((child) => React.isValidElement(child));
    assert.equal(globe?.props["aria-hidden"], "true");
    toggle.props.onClick();
    assert.deepEqual(home.navigations, [destination === "ar" ? "/ar" : "/"]);
    assert.deepEqual(home.requests, []);
  }
});
