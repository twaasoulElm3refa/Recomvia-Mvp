import { getLocalizedArticles } from "./articles-ar";
import { PLAN_CATALOG, planById } from "./plans";

const essentialPlan = planById("essential")!;

export type FaqEntry = {
  id: string;
  category: "Platform" | "Reports" | "Optimization" | "Measurement" | "Billing" | "Trust";
  question: string;
  answer: string;
  questionAr: string;
  answerAr: string;
  keywords: string[];
  relatedArticle?: string;
};

export const faqEntries: FaqEntry[] = [
  {
    id: "personal-brand-analysis", category: "Measurement",
    question: "Can I analyze my name or personal brand without a website?", questionAr: "هل يمكن تحليل اسمي أو علامتي الشخصية دون موقع؟",
    answer: "Yes. Enter a person's or brand's name. Recomvia searches for a sourced identity and asks you to choose when names are ambiguous. Named identity answers are kept separate from unbranded visibility tests. A website audit is not applicable when no website is crawled. Identity descriptions still need factual review.",
    answerAr: "نعم. أدخل اسم الشخص أو العلامة. تبحث Recomvia عن هوية مدعومة بمصادر وتطلب منك الاختيار عند تشابه الأسماء. تفصل إجابات التعريف بالاسم عن اختبارات الظهور دون تلقين الاسم. الفحص التقني غير منطبق عندما لا نفحص موقعًا، وتبقى معلومات التعريف بحاجة إلى مراجعة صحتها.",
    keywords: ["personal brand", "my name", "without website", "person", "اسمي", "اسم شخص", "علامة شخصية", "دون موقع", "بدون موقع", "تشابه الأسماء"]
  },
  {
    id: "topic-exploration", category: "Measurement",
    question: "Can I analyze a topic or search term?", questionAr: "هل يمكن تحليل موضوع أو مصطلح؟",
    answer: "Yes. A topic summary shows the analysis metadata and summary statistics; a general topic has no personal or brand score. With an active full-report entitlement, the stored report also shows cited sources and names appearing in the API answer sample. The results are not a global ranking, and missing results are never replaced with invented scores.",
    answerAr: "نعم. يعرض ملخص تحليل الموضوع بيانات التحليل وإحصاءاته، ولا يحصل الموضوع العام على درجة شخص أو علامة. ومع صلاحية التقرير الكامل النشطة، يعرض التقرير المحفوظ أيضًا المصادر والأسماء الواردة في عينة إجابات API. النتائج ليست ترتيبًا عالميًا، ولا تُستبدل النتائج الناقصة بدرجات مختلقة.",
    keywords: ["topic", "keyword", "search term", "موضوع", "مصطلح", "كلمة مفتاحية", "تحليل موضوع"]
  },
  {
    id:"what-is-recomvia",category:"Platform",question:"What is Recomvia?",questionAr:"ما هي Recomvia؟",
    answer:"Recomvia is an AI Visibility Optimization Platform. It measures how AI-powered search and answer systems find, understand, cite, and recommend a brand, explains the causes, then connects findings to automated, assisted, or expert improvements.",
    answerAr:"«Recomvia» منصة لتحسين الظهور داخل محركات البحث والإجابة المعتمدة على الذكاء الاصطناعي، تقيس كيف تكتشف الأنظمة العلامة وتفهمها وتستشهد بها وتوصي بها، ثم تفسر الأسباب وتربطها بتحسين آلي أو بموافقة العميل أو بتدخل خبير.",
    keywords:["platform","what","recomvia","منصة","ما هي","تعريف"],relatedArticle:"ai-visibility-optimization-guide"
  },
  {
    id:"free-score",category:"Reports",question:"What does the free AI visibility score include?",questionAr:"ماذا يشمل فحص الظهور المجاني؟",
    answer:"One free analysis is provided after sign-in. Its summary shows the entity or site name, analysis date and type, language and market, overall scores, actual AI visibility, website readiness when applicable, category scores, and summary statistics. AI answers, citations, evidence, detailed findings, measurement records, and recommendations remain locked.",
    answerAr:"يتاح تحليل مجاني واحد بعد تسجيل الدخول. يعرض ملخصه اسم الكيان أو الموقع، وتاريخ التحليل ونوعه، واللغة والسوق، والدرجات الإجمالية، والظهور الفعلي، وجاهزية الموقع عند انطباقها، ودرجات المحاور والإحصاءات الملخصة. وتبقى إجابات الذكاء الاصطناعي والمصادر والأدلة والنتائج التفصيلية وسجلات القياس والتوصيات مقفلة.",
    keywords:["free","score","scan","include","مجاني","فحص","درجة","يشمل"]
  },
  {
    id: "plans-comparison", category: "Billing",
    question: "What are Recomvia's prices and plan differences?", questionAr: "ما أسعار باقات Recomvia وما الفرق بينها؟",
    answer: "Free gives one analysis with headline numbers. Starter unlocks one initial report for " + planById("starter")!.price.amount + " once. Essential is " + essentialPlan.price.amount + "/month for one project with detailed analysis and monitoring. Growth is " + planById("growth")!.price.amount + "/month for very advanced analysis of one project. Pro is " + planById("pro")!.price.amount + "/month for three projects, each with full Growth features. Fix Credits cost extra. Choose a monthly plan on the Subscriptions page; Starter unlocks a specific saved report.",
    answerAr: "يشمل المجاني تحليلًا واحدًا تظهر أرقامه الرئيسية. تفتح Starter تقريرًا أوليًا واحدًا مقابل " + planById("starter")!.price.amount + " مرة واحدة. تبلغ Essential " + essentialPlan.price.amount + " شهريًا لمشروع واحد بتحليل تفصيلي ومتابعة. وتبلغ Growth " + planById("growth")!.price.amount + " شهريًا لمشروع واحد بتحليل متقدم جدًا. وتبلغ Pro " + planById("pro")!.price.amount + " شهريًا لثلاثة مشروعات، لكل منها كامل مزايا Growth. تُشترى نقاط الإصلاح منفصلة. اختر باقة شهرية من صفحة الاشتراكات؛ وتفتح Starter تقريرًا محفوظًا محددًا.",
    keywords: ["plans comparison", "all prices", "pricing", "compare plans", "اسعار الباقات", "مقارنة الباقات", "كل الباقات", "الفرق بين الباقات"]
  },
  ...PLAN_CATALOG.filter((plan) => plan.id !== "free").map((plan): FaqEntry => ({
    id: `${plan.id}-plan`, category: "Billing",
    question: `What does the ${plan.name.en} plan include?`, questionAr: `ماذا تشمل باقة ${plan.name.en}؟`,
    answer: `${plan.name.en} costs ${plan.price.amount} ${plan.price.cadence.en}. ${plan.description.en} ${plan.features.map((feature) => feature.en).join(". ")}. ${plan.id === "starter" ? "Starter applies to one saved report; purchase is available only after online payments are activated." : "View the plan on the Subscriptions page; checkout is available only after online payments are activated."}`,
    answerAr: `سعر ${plan.name.en} هو ${plan.price.amount} ${plan.price.cadence.ar}. ${plan.description.ar} ${plan.features.map((feature) => feature.ar).join("، ")}. ${plan.id === "starter" ? "تخص Starter تقريرًا محفوظًا واحدًا؛ ولا يمكن شراؤه إلا بعد تفعيل الدفع الإلكتروني." : "استعرض هذه الباقة في صفحة الاشتراكات؛ ولا يتاح إتمام الدفع إلا بعد تفعيل بوابة الدفع الإلكتروني."}`,
    keywords: [plan.id, plan.name.ar, plan.price.amount.slice(1), ...(plan.id === "starter" ? ["one report", "one time", "تقرير مبدئي", "مرة واحدة"] : [])],
  })),
  {
    id:"subscription-vs-credits",category:"Billing",question:"What is the difference between a subscription and Fix Credits?",questionAr:"ما الفرق بين الاشتراك ونقاط الإصلاح؟",
    answer:"Monthly plans cover reports and monitoring. Fix Credits are purchased separately for automated or assisted improvements; they require an active Essential, Growth or Pro subscription and are not included in plan prices. Each fix shows its scope and credit cost before approval. Human expert services are separately priced. Credit purchasing and live execution are not open yet.",
    answerAr:"تغطي الاشتراكات الشهرية التقارير والمتابعة. تُشترى نقاط الإصلاح منفصلة للتحسينات الآلية والمساعدة، وتتطلب اشتراك Essential أو Growth أو Pro نشطًا، ولا تدخل ضمن سعر الباقة. يظهر نطاق الإصلاح وتكلفته قبل الموافقة. الخدمات البشرية تُسعّر منفصلة. لم يُفتح شراء النقاط والتنفيذ الحي بعد.",
    keywords:["credits","subscription","difference","fix credits","نقاط","الفرق","الاشتراك","اصلاح"]
  },
  {
    id:"credits-after-cancel",category:"Billing",question:"What happens to purchased credits if I cancel?",questionAr:"ماذا يحدث للنقاط المشتراة عند إلغاء الاشتراك؟",
    answer:"Purchased Fix Credits remain in the wallet under the published validity policy. Their use pauses when the subscription expires and resumes with an active Essential, Growth or Pro plan. Credit purchasing is not open yet; validity and refund terms will be published before payment.",
    answerAr:"تبقى نقاط الإصلاح المشتراة في المحفظة وفق سياسة الصلاحية المعلنة. يتوقف استخدامها عند انتهاء الاشتراك ويُستأنف مع باقة Essential أو Growth أو Pro نشطة. لم يُفتح شراء النقاط بعد، وتُنشر شروط الصلاحية والاسترداد قبل الدفع.",
    keywords:["cancel","expire","credits","wallet","الغاء","النقاط","صلاحية","المحفظة"]
  },
  {
    id:"engines",category:"Measurement",question:"Which AI engines does Recomvia measure?",questionAr:"ما محركات الذكاء الاصطناعي التي تقيسها Recomvia؟",
    answer:"Recomvia is designed to measure major technically and legally accessible AI search and answer environments, including surfaces associated with ChatGPT, Gemini, Perplexity, Claude, Google AI experiences, Microsoft Copilot, and others. Actual plan coverage depends on available integrations and every result names the exact tested surface.",
    answerAr:"صُممت «Recomvia» لقياس أبرز بيئات البحث والإجابة المتاحة تقنيًا وقانونيًا، ومنها الأسطح المرتبطة بـ«ChatGPT» و«Gemini» و«Perplexity» و«Claude» وتجارب «Google» و«Microsoft Copilot» وغيرها، ويتحدد العدد الفعلي بحسب التكاملات المتاحة، مع تسمية السطح المختبر بدقة داخل كل نتيجة.",
    keywords:["engines","chatgpt","gemini","perplexity","claude","محركات","شات جي بي تي","جيميني"],relatedArticle:"measure-ai-visibility-across-engines"
  },
  {
    id:"api-vs-consumer",category:"Trust",question:"Is an API result the same as the consumer AI product?",questionAr:"هل نتيجة API هي نفسها نتيجة المنتج الذي يستخدمه الجمهور؟",
    answer:"Not necessarily. Consumer products, search-enabled APIs, and model-only APIs may use different retrieval, context, models, location, or personalization. Recomvia stores and displays the engine, surface, model or search mode when available, country, language, timestamp, and run instead of claiming they are identical.",
    answerAr:"ليس بالضرورة، فقد تختلف المنتجات النهائية وواجهات البحث وواجهات النماذج في الاسترجاع والسياق والنموذج والموقع والتخصيص، لذلك تحفظ «Recomvia» اسم المحرك والسطح ووضع البحث أو النموذج والدولة واللغة والتوقيت والتشغيل، ولا تدعي أنها تجارب متطابقة.",
    keywords:["api","consumer","product","surface","واجهة","المنتج","المستخدم","نفس"],relatedArticle:"measure-ai-visibility-across-engines"
  },
  {
    id:"score-method",category:"Measurement",question:"How is the AI Recommendation Score calculated?",questionAr:"كيف تُحسب درجة التوصية بالعلامة؟",
    answer:"In entity-visibility-v1, the visibility percentage is the share of completed search-evidenced unbranded answers that mention the selected name. Named identity questions are excluded. Topics have no brand score. Website readiness is reported separately. This is a small observed sample, not a calibrated recommendation probability or a consumer-app ranking. Legacy reports retain their original methodology and score.",
    answerAr:"في منهجية entity-visibility-v1، نسبة الظهور هي حصة الإجابات المكتملة المدعومة بالبحث التي تذكر الاسم المختار دون ذكره مسبقًا في السؤال. تُستبعد أسئلة التعريف بالاسم، ولا تُمنح الموضوعات درجة علامة. تُعرض جاهزية الموقع مستقلة. هذه عينة رصد صغيرة وليست احتمالًا موثوقًا للتوصية أو ترتيبًا في تطبيقات الجمهور. تحتفظ التقارير السابقة بمنهجيتها ودرجاتها الأصلية.",
    keywords:["score","calculate","methodology","weight","درجة","تحسب","منهجية","اوزان"],relatedArticle:"ai-visibility-score-methodology"
  },
  {
    id:"visibility-vs-readiness",category:"Measurement",question:"What is the difference between actual AI visibility and AEO/GEO readiness?",questionAr:"ما الفرق بين الظهور الفعلي وجاهزية AEO وGEO؟",
    answer:"Actual AI visibility records what happened in defined AI answers: mentions, recommendations, citations, positions, and consistency. Readiness examines whether the site is easy to crawl, understand, extract, and trust. A site may be technically strong but absent from answers, so the two must not be treated as the same result.",
    answerAr:"الظهور الفعلي يسجل ما حدث داخل إجابات محددة، مثل الذكر والتوصية والاستشهاد والموقع والاتساق، بينما تقيس الجاهزية مدى سهولة زحف الموقع وفهمه واستخراج معلوماته والثقة بها، وقد يكون الموقع قويًا تقنيًا لكنه غائب عن الإجابات، لذلك لا يجوز دمج النتيجتين وكأنهما شيء واحد.",
    keywords:["visibility","readiness","difference","actual","الظهور","الجاهزية","الفرق"],relatedArticle:"ai-visibility-optimization-guide"
  },
  {
    id:"guarantee",category:"Trust",question:"Does Recomvia guarantee an AI recommendation or citation?",questionAr:"هل تضمن Recomvia ظهور العلامة أو التوصية بها؟",
    answer:"No. Recomvia does not guarantee a ranking, citation, or recommendation controlled by a third-party AI system. It measures observable outcomes, improves controllable signals, documents limitations, and monitors whether results change after implementation.",
    answerAr:"لا تضمن «Recomvia» ترتيبًا أو استشهادًا أو توصية تتحكم فيها أنظمة خارجية، وإنما تقيس النتائج القابلة للملاحظة، وتحسن الإشارات التي يمكن التحكم فيها، وتوضح حدود المنهجية، ثم تراقب ما إذا تغيرت النتائج بعد التنفيذ.",
    keywords:["guarantee","promise","ranking","citation","recommendation","AI recommendation","ضمان","تضمن","تضمنون","ترتيب","استشهاد","توصية","توصية الذكاء الاصطناعي"]
  },
  {
    id:"languages",category:"Platform",question:"Which languages and countries are supported?",questionAr:"ما اللغات والدول التي تدعمها المنصة؟",
    answer:"The architecture is language-agnostic. Launch priorities are English, Arabic, Spanish, French, German, and Portuguese, followed by additional high-demand languages. Every language and country combination is measured independently because translation is not the same test or market.",
    answerAr:"بنية المنصة محايدة لغويًا، وتبدأ الأولويات بالإنجليزية والعربية والإسبانية والفرنسية والألمانية والبرتغالية، ثم تتوسع إلى لغات أخرى بحسب الطلب، وتُقاس كل لغة ودولة بصورة مستقلة لأن الترجمة ليست الاختبار نفسه ولا السوق نفسه.",
    keywords:["languages","countries","arabic","english","multilingual","لغات","دول","العربية","الانجليزية"],relatedArticle:"multilingual-ai-visibility"
  },
  {
    id:"scan-frequency",category:"Reports",question:"How often is AI visibility measured?",questionAr:"كم مرة يُعاد قياس الظهور؟",
    answer:"The free allowance is one eligible analysis. Opening saved results does not consume another analysis. Paid plans provide a defined recurring cadence based on prompt, engine, market, and plan limits. Important prompts should be repeated because one generative answer is not a stable ranking.",
    answerAr:"يشمل المجاني تحليلًا واحدًا للحساب المؤهل، ولا يستهلك فتح تقرير محفوظ تحليلًا جديدًا، بينما توفر الخطط المدفوعة دورية محددة وفق عدد الأسئلة والمحركات والأسواق وحدود الباقة، وتُكرر الأسئلة المهمة لأن إجابة واحدة لا تمثل ترتيبًا ثابتًا.",
    keywords:["often","frequency","monitoring","متى","مرة","مراقبة"]
  },
  {
    id:"freshness-cache",category:"Reports",question:"What does “last analyzed” mean?",questionAr:"ماذا تعني عبارة «آخر تحليل»؟",
    answer:"Recomvia can reuse a recent result for the same domain, language, country, and engine context to avoid unnecessary cost. The report shows when the data was last analyzed. A full fresh scan follows the rules and allowances of the active paid plan.",
    answerAr:"قد تعيد «Recomvia» استخدام نتيجة حديثة للنطاق واللغة والدولة وسياق المحرك نفسه لتجنب تكلفة غير ضرورية، مع إظهار توقيت آخر تحليل بوضوح، أما الفحص الجديد الكامل فيتبع حدود وقواعد الباقة المدفوعة النشطة.",
    keywords:["cache","fresh","last analyzed","recent","آخر تحليل","حديث","تحديث"]
  },
  {
    id:"fix-types",category:"Optimization",question:"What is the difference between Auto, Assisted, and Expert fixes?",questionAr:"ما الفرق بين الإصلاح الآلي والمساعد وإصلاح الخبير؟",
    answer:"Auto fixes are planned as safe, reversible changes. Assisted fixes are planned changes that require explicit approval before execution. Expert fixes cover complex technical, editorial, authority, research, or outreach work. In the current private beta, eligible subscribers can request human review and review proposals for planning only. Live execution and Fix Credit purchases are not open.",
    answerAr:"الإصلاح الآلي مسار مخطط لتغييرات آمنة وقابلة للتراجع، والإصلاح المساعد مسار مخطط يتطلب موافقة صريحة قبل التنفيذ، أما إصلاح الخبير فيشمل الأعمال التقنية والتحريرية والبحثية وبناء الموثوقية والتواصل المعقدة. في النسخة التجريبية الخاصة الحالية، يمكن للمشتركين المؤهلين طلب مراجعة بشرية والاطلاع على المقترحات للتخطيط فقط. لم يُفتح التنفيذ الحي أو شراء نقاط الإصلاح.",
    keywords:["auto","assisted","expert","fix","آلي","مساعد","خبير","اصلاح"]
  },
  {
    id:"approval-rollback",category:"Optimization",question:"Can Recomvia change my website without approval?",questionAr:"هل يمكن للمنصة تعديل موقعي دون موافقتي؟",
    answer:"No. In the current private beta, live website changes are disabled. Eligible subscribers can review proposals and accept a specific version for planning only; acceptance does not authorize execution or charge credits. Any future live integration requires explicit permission, versioning, rollback and an audit trail.",
    answerAr:"لا، تنفيذ التغييرات على المواقع معطل في النسخة التجريبية الخاصة الحالية. يمكن للمشتركين المؤهلين مراجعة المقترحات وقبول إصدار محدد للتخطيط فقط، ولا يمنح القبول إذنًا بالتنفيذ ولا يخصم نقاطًا. يتطلب أي تكامل تنفيذي مستقبلي إذنًا صريحًا وإدارة الإصدارات وإمكانية التراجع وسجل تدقيق.",
    keywords:["approval","change","rollback","permission","موافقة","تعديل","تراجع","إذن"]
  },
  {
    id:"privacy",category:"Trust",question:"How does Recomvia protect free-scan abuse and privacy?",questionAr:"كيف تحمي Recomvia الفحص المجاني والخصوصية؟",
    answer:"During the private beta, free analysis is limited by account eligibility and retry limits. Recent eligible results may be reused to avoid unnecessary requests. Advanced device fingerprinting and risk scoring are not implemented in the current beta. The privacy notice explains the data used, why it is used, and how to request access or deletion.",
    answerAr:"خلال الإصدار التجريبي الخاص، يخضع التحليل المجاني لأهلية الحساب وحدود إعادة المحاولة. وقد تُعاد الاستفادة من النتائج الحديثة المؤهلة لتجنب الطلبات غير الضرورية. لم تُنفذ بعد آليات بصمة الجهاز المتقدمة وتقييم المخاطر في الإصدار التجريبي الحالي. يوضح إشعار الخصوصية البيانات المستخدمة وأسباب استخدامها وكيفية طلب الوصول إليها أو حذفها.",
    keywords:["privacy","device","abuse","data","خصوصية","جهاز","بيانات","اساءة"]
  },
  {
    id:"not-recommended",category:"Measurement",question:"Why is AI not recommending my brand?",questionAr:"لماذا لا يوصي الذكاء الاصطناعي بعلامتي؟",
    answer:"Common causes include unclear category or entity signals, weak match to buyer-intent questions, insufficient independent evidence, crawling or extraction friction, inaccurate or stale information, and competitors with stronger relevant sources. A diagnosis must test actual answers before choosing a fix.",
    answerAr:"تشمل الأسباب الشائعة غموض تصنيف العلامة أو كيانها، وضعف توافق المحتوى مع أسئلة الشراء، ونقص الأدلة المستقلة، وصعوبة الزحف أو الاستخراج، والمعلومات القديمة أو غير الدقيقة، وامتلاك المنافسين مصادر أقوى وأكثر صلة، ويجب اختبار الإجابات الفعلية قبل اختيار الإصلاح.",
    keywords:["why","not recommend","missing","brand","لماذا","لا يوصي","علامتي","غائب"],relatedArticle:"why-ai-does-not-recommend-your-brand"
  },
  {
    id:"wordpress",category:"Optimization",question:"Does Recomvia support WordPress?",questionAr:"هل تدعم Recomvia مواقع WordPress؟",
    answer:"WordPress is the first planned direct CMS integration. Early workflows provide a before-and-after preview plus implementation instructions. Direct “Approve & Apply” requires a connected site, explicit permissions, versioning, rollback, and an audit log.",
    answerAr:"يأتي «WordPress» في مقدمة تكاملات أنظمة إدارة المحتوى المخطط لها، وتوفر المراحل الأولى معاينة قبل وبعد وتعليمات للتطبيق، أما التنفيذ المباشر عبر «Approve & Apply» فيحتاج إلى موقع متصل وصلاحيات واضحة وإدارة للإصدارات وإمكانية التراجع وسجل تدقيق.",
    keywords:["wordpress","cms","integration","ووردبريس","تكامل","موقع"]
  },
  {
    id:"expert-services",category:"Optimization",question:"When should I use an expert service?",questionAr:"متى أحتاج إلى خدمة خبير؟",
    answer:"Use an expert when the issue involves complex site architecture, major content strategy, specialist editorial review, entity strategy, original research, external authority, media outreach, digital PR, or coordination with internal teams. Open-ended human work is scoped and priced separately from Fix Credits.",
    answerAr:"تحتاج إلى خبير عندما تتعلق المشكلة ببنية تقنية معقدة، أو استراتيجية محتوى كبيرة، أو مراجعة تحريرية متخصصة، أو استراتيجية الكيان، أو البحث الأصلي، أو السلطة الخارجية، أو التواصل الإعلامي والعلاقات العامة الرقمية والتنسيق مع فرق العميل، ويُسعر العمل البشري المفتوح بصورة منفصلة عن نقاط الإصلاح.",
    keywords:["expert","human","service","managed","خبير","بشري","خدمة","إدارة"]
  },
];

const stopWords=new Set(["the","a","an","is","are","do","does","how","what","my","your","to","of","and","in","for","can","i","you","me","it","its","with","on","will","recomvia","ai","brand","هل","ما","ماذا","كيف","في","من","على","عن","الى","إلى","هو","هي","هذا","هذه","بها","داخل","الذكاء","الاصطناعي","اجابات","العلامه","علامتي","التجاريه","ريكومفيا"].map(normalize));

function normalize(value:string){return value.toLowerCase().normalize("NFKD").replace(/[\u064B-\u065F\u0670]/g,"").replace(/[أإآ]/g,"ا").replace(/ة/g,"ه").replace(/ى/g,"ي").replace(/[ؤئ]/g,"ء").replace(/[^\p{L}\p{N}\s.-]/gu," ").replace(/\s+/g," ").trim()}
function tokens(value:string){return normalize(value).split(" ").filter(token=>token.length>1&&!stopWords.has(token))}

function relatedToken(left:string,right:string){
  if(left===right)return true;
  if(left.length<4||right.length<4)return false;
  return left.startsWith(right)||right.startsWith(left);
}

export type KnowledgeResult={answered:boolean;answer?:string;title?:string;sourceUrl?:string;sourceLabel?:string;confidence:number;language:"ar"|"en";suggestedQuestion?:string};

// The published corpus is static for a deployed version. Keep only two lazy,
// language-specific indexes in each warm worker; never cache visitor queries.
function buildKnowledgeIndex(language: "ar" | "en") {
  const prefix = language === "ar" ? "/ar" : "";
  const articles = getLocalizedArticles(language);
  const candidates=[
    ...faqEntries.map(entry=>({title:language==="ar"?entry.questionAr:entry.question,answer:language==="ar"?entry.answerAr:entry.answer,url:`${prefix}/faq#${entry.id}`,phrases:[entry.question,entry.questionAr,...entry.keywords],keywords:[entry.question,entry.questionAr,...entry.keywords].join(" "),body:[entry.answer,entry.answerAr].join(" ")})),
    ...articles.map(article=>({
      title:article.title,
      answer:article.directAnswer,
      url:`${prefix}/blog/${article.slug}`,
      phrases:[article.title,...article.keywords],
      keywords:[article.title,...article.keywords,...article.sections.map(section=>section.heading),...article.faqs.map(faq=>faq.question)].join(" "),
      body:[article.description,article.directAnswer,...article.keyPoints,...article.sections.flatMap(section=>[...section.paragraphs,...(section.bullets??[])]),...article.faqs.map(faq=>faq.answer)].join(" ")
    })),
    ...articles.flatMap(article=>article.sections.map(section=>({
      title:`${article.title}: ${section.heading}`,
      answer:section.paragraphs.join("\n\n"),
      url:`${prefix}/blog/${article.slug}`,
      phrases:[section.heading,article.title,...article.keywords],
      keywords:[article.title,...article.keywords,section.heading].join(" "),
      body:[...section.paragraphs,...(section.bullets??[])].join(" ")
    }))),
    ...articles.flatMap(article=>article.faqs.map(faq=>({
      title:faq.question,
      answer:faq.answer,
      url:`${prefix}/blog/${article.slug}#questions`,
      phrases:[faq.question,article.title,...article.keywords],
      keywords:[article.title,...article.keywords,faq.question].join(" "),
      body:faq.answer
    }))),
  ];
  const searchable=candidates.map(candidate=>({
    ...candidate,
    normalizedTitle:normalize(candidate.title),
    normalizedPhrases:candidate.phrases.map(normalize).filter(Boolean),
    titleTokens:new Set(tokens(candidate.title)),
    keywordTokens:new Set(tokens(candidate.keywords)),
    bodyTokens:new Set(tokens(candidate.body)),
  }));
  const documentFrequency = new Map<string, number>();
  for (const candidate of searchable) {
    const uniqueTokens = new Set([...candidate.titleTokens, ...candidate.keywordTokens, ...candidate.bodyTokens]);
    for (const token of uniqueTokens) {
      documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
    }
  }
  return { searchable, documentFrequency };
}

const knowledgeIndexes: Partial<Record<"ar" | "en", ReturnType<typeof buildKnowledgeIndex>>> = {};

export function searchKnowledge(question:string):KnowledgeResult {
  const language: "ar" | "en" = /[\u0600-\u06ff]/.test(question) ? "ar" : "en";
  const prefix = language === "ar" ? "/ar" : "";
  const query=normalize(question); const queryTokens=[...new Set(tokens(question))];
  // The brand name alone can find the introduction, but must not dominate an unrelated question.
  if(!queryTokens.length){
    const intro=faqEntries.find(entry=>entry.id==="what-is-recomvia");
    if(intro&&/recomvia|ريكومفيا/i.test(question))return {answered:true,title:language==="ar"?intro.questionAr:intro.question,answer:language==="ar"?intro.answerAr:intro.answer,sourceUrl:`${prefix}/faq#what-is-recomvia`,sourceLabel:language==="ar"?"عرض المصدر":"View source",confidence:90,language};
    return {answered:false,confidence:0,language};
  }
  const { searchable, documentFrequency } = knowledgeIndexes[language] ??= buildKnowledgeIndex(language);
  const ranked=searchable.map(candidate=>{
    let score=0; let matched=0; let topicMatched=0;
    if(candidate.normalizedTitle===query)score+=80;
    else if(query.length>=6&&(candidate.normalizedTitle.includes(query)||query.includes(candidate.normalizedTitle)))score+=24;
    for(const phrase of candidate.normalizedPhrases){
      if(phrase===query)score+=55;
      else if(phrase.length>=4&&query.includes(phrase))score+=18;
      else if(query.length>=6&&phrase.includes(query))score+=10;
    }
    for(const token of queryTokens){
      const frequency=documentFrequency.get(token)??0;
      const idf=Math.log((searchable.length+1)/(frequency+1))+1;
      const titleExact=candidate.titleTokens.has(token);
      const keywordExact=candidate.keywordTokens.has(token);
      const bodyExact=candidate.bodyTokens.has(token);
      const titleRelated=!titleExact&&[...candidate.titleTokens].some(word=>relatedToken(word,token));
      const keywordRelated=!keywordExact&&[...candidate.keywordTokens].some(word=>relatedToken(word,token));
      if(titleExact)score+=7*idf;
      else if(titleRelated)score+=3.5*idf;
      if(keywordExact)score+=6*idf;
      else if(keywordRelated)score+=2.5*idf;
      if(bodyExact)score+=1.25*idf;
      if(titleExact||keywordExact||bodyExact||titleRelated||keywordRelated)matched+=1;
      if(titleExact||keywordExact||titleRelated||keywordRelated)topicMatched+=1;
    }
    const coverage=matched/Math.max(queryTokens.length,1);
    score*=0.6+coverage*0.55;
    return {candidate,score,coverage,topicCoverage:topicMatched/Math.max(queryTokens.length,1)};
  }).sort((a,b)=>b.score-a.score);
  const best=ranked[0]; const required=queryTokens.length<=2?8:queryTokens.length<=4?10:12;
  const exactMatch=best?.candidate.normalizedTitle===query;
  // A lexical relevance threshold, not a calibrated probability of truth.
  const supported=best&&(exactMatch||(best.score>=required&&best.coverage>=0.6&&best.topicCoverage>=0.5));
  if(!supported)return {answered:false,confidence:0,language,suggestedQuestion:language==="ar"?"يمكنك إرسال هذا السؤال إلى فريق خدمة العملاء.":"You can send this question to our customer service team."};
  return {answered:true,title:best.candidate.title,answer:best.candidate.answer,sourceUrl:best.candidate.url,sourceLabel:language==="ar"?"عرض المصدر":"View source",confidence:exactMatch?95:Math.min(90,Math.round(50+best.coverage*25+best.topicCoverage*15)),language};
}
