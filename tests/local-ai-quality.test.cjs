"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "local-ai.js"), "utf8");
const rendererSource = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

function extract(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, "missing source marker: " + startMarker);
  assert.notEqual(end, -1, "missing end marker: " + endMarker);
  return source.slice(start, end);
}

const streamHelpers = extract("async function collectChatCompletionStream(", "\nfunction isCodeMode");

const updateIntentHelper = extract("function isUpdateRequestIntent(", "\nfunction extractVideoTopic");
const freshnessHelper = extract("function isFreshnessSensitiveQuestion(", "\nfunction resolveAnswerTokenBudget");
const researchHelper = extract("function formatWebResearchAnswer(", "\nfunction resolveAnswerTokenBudget");
const videoIntentHelper = extract("function isExplicitVideoCreationIntent(", "\nfunction isUpdateRequestIntent");
const helpers = [
  extract("function compactMemory(", "\nfunction toolDirectoryPrompt"),
  extract("function resolveAnswerTokenBudget(", "\nfunction cleanMessages"),
  extract("function cleanMessages(", "\nfunction compactEnvironment"),
  extract("function shouldReviewAnswer(", "\nfunction resolveFollowUpIntent"),
  extract("function resolveFollowUpIntent(", "\nexport async function askLocalAI")
].join("\n");

const updateSandbox = {};
vm.runInNewContext(updateIntentHelper + "\nthis.isUpdateRequestIntent = isUpdateRequestIntent;", updateSandbox);
const freshnessSandbox = {};
vm.runInNewContext(freshnessHelper + "\nthis.isFreshnessSensitiveQuestion = isFreshnessSensitiveQuestion;", freshnessSandbox);
const researchSandbox = { URL };
vm.runInNewContext(researchHelper + "\nthis.formatWebResearchAnswer = formatWebResearchAnswer;", researchSandbox);
const videoSandbox = {};
vm.runInNewContext(videoIntentHelper + "\nthis.isExplicitVideoCreationIntent = isExplicitVideoCreationIntent;", videoSandbox);

const sandbox = {};
vm.runInNewContext(helpers + "\nthis.compactMemory = compactMemory; this.cleanMessages = cleanMessages; this.resolveFollowUpIntent = resolveFollowUpIntent; this.resolveAnswerTokenBudget = resolveAnswerTokenBudget; this.shouldReviewAnswer = shouldReviewAnswer;", sandbox);


test("freshness-sensitive questions activate web research while timeless questions stay local", () => {
  for (const phrase of ["Bugün dolar kaç TL?", "Şu an güncel FC 26 fiyatı nedir?", "En son AURA sürümü hangisi?", "2026 son dakika haberleri"]) {
    assert.equal(freshnessSandbox.isFreshnessSensitiveQuestion(phrase), true, phrase);
  }
  for (const phrase of ["Fotosentez nedir?", "Pisagor teoremi nasıl çalışır?", "Bir üçgenin alanı nasıl hesaplanır?"]) {
    assert.equal(freshnessSandbox.isFreshnessSensitiveQuestion(phrase), false, phrase);
  }
  assert.match(source, /isFreshnessSensitiveQuestion\(intentValue\)/);
});

test("WebLLM loads lazily so CDN failures cannot block web research", () => {
  const importBlock = source.indexOf('async function loadWebLLM()');
  const topLevelImport = source.indexOf('await import("https://');
  const localLoader = source.indexOf("await loadWebLLM();");
  const askStart = source.indexOf("export async function askLocalAI(");
  const directSearch = source.indexOf('desktopCall("desktop_web_research"', askStart);
  assert.ok(importBlock > 0, "lazy WebLLM loader must exist");
  assert.equal(topLevelImport, -1, "there must be no top-level CDN import");
  assert.ok(localLoader > 0, "local model initialization must load WebLLM on demand");
  assert.ok(directSearch > askStart, "web research path must be available independently of WebLLM");
  assert.match(source, /https:\/\/esm\.run\/\@mlc-ai\/web-llm\@0\.2\.89/);
});

test("web research requests bypass local model tool selection and return source links", () => {
  const askStart = source.indexOf("export async function askLocalAI(");
  const directSearch = source.indexOf('desktopCall("desktop_web_research"', askStart);
  const generalModel = source.indexOf("const localEngine = await ensureLocalAI(effectiveMode,onProgress);", directSearch);
  assert.ok(directSearch > askStart, "direct web research route must exist");
  assert.ok(generalModel > directSearch, "web search must happen before general local model generation");
  assert.match(source, /const webResearchIntent = !gameDevelopmentIntent/);
});

test("desktop web research has a Bing RSS fallback when DuckDuckGo returns no results", () => {
  const desktopSource = fs.readFileSync(path.join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  assert.match(desktopSource, /async function searchBingRss\(query,maxResults=10\)/);
  assert.match(desktopSource, /if\(ranked\.length<Math\.min\(3,limit\)\)[\s\S]*?searchBingRss\(variant,10\)/);
  assert.match(desktopSource, /fallbackUsed/);
});

test("web research formatter keeps HTTP sources and excludes unsafe URL schemes", () => {
  const answer = researchSandbox.formatWebResearchAnswer("test araştırması", {
    results: [
      { title: "Güvenilir kaynak", snippet: "Kaynak açıklaması", url: "https://example.com/info" },
      { title: "Geçersiz kaynak", snippet: "Güvenilmeyen adres", url: "javascript:alert(1)" }
    ]
  });
  assert.match(answer, /İnternet araştırması/);
  assert.match(answer, /https:\/\/example\.com\/info/);
  assert.doesNotMatch(answer, /javascript:/);
});

test("chat uses a lighter model and a bounded response timeout", () => {
  assert.match(source, /const CHAT_MODEL_ID = "Qwen2\.5-1\.5B-Instruct-q4f16_1-MLC"/);
  assert.match(source, /codeLikeMode \? 240000 : 60000/);
});

test("update commands are routed deterministically without relying on model tool calls", () => {
  for (const phrase of ["En son sürümü yükle", "AURA'yı güncelle", "Güncelleme kontrolü yap", "Yeni sürümü indir"]) {
    assert.equal(updateSandbox.isUpdateRequestIntent(phrase), true, phrase);
  }
  for (const phrase of [
    "Merhaba",
    "Bilgisayarımın RAM durumunu göster",
    "Kaynakların güncelleme tarihlerini yaz",
    "Dolar kurunu araştır ve güncelleme tarihlerini belirt",
    "Bu haberin güncellenme tarihini bul"
  ]) {
    assert.equal(updateSandbox.isUpdateRequestIntent(phrase), false, phrase);
  }
  assert.match(source, /desktopCall\("desktop_update_latest",\s*\{\}\)/);
});

test("explicit Shorts/video requests are routed before general-purpose tools", () => {
  for (const phrase of [
    "15 saniyelik, dikey 9:16 formatında YouTube Shorts videosu oluştur",
    "Bana stickman Shorts hazırla",
    "10 saniyelik video üret",
    "Dikey video yap"
  ]) assert.equal(videoSandbox.isExplicitVideoCreationIntent(phrase), true, phrase);
  for (const phrase of [
    "20 dakika sonra ders çalışmayı hatırlat",
    "Bugün hava nasıl?",
    "Disiplin motivasyondan daha güçlüdür"
  ]) assert.equal(videoSandbox.isExplicitVideoCreationIntent(phrase), false, phrase);
  assert.match(source, /Route explicit video requests before the general-purpose agent/);
  assert.match(source, /if \(videoCreationIntent\) \{\s*const localEngine = await ensureLocalAI/);
});

test("ordinary factual questions do not receive unrelated saved memories", () => {
  const memories = [
    { text: "AURA projesinde Qwen modelini kullanıyoruz", tags: ["AURA", "AI"] },
    { text: "Kullanıcı futbol orta saha oynuyor", tags: ["futbol"] }
  ];
  assert.deepEqual(Array.from(sandbox.compactMemory(memories, "Fotosentez klorofil nedir?")), []);
});

test("memory retrieval ranks exact Turkish topic matches", () => {
  const memories = [
    { text: "Futbol hedefi: orta saha oyuncusu olmak", tags: ["spor"] },
    { text: "AURA yerel yapay zekâ kalitesini artırma projesi", tags: ["AURA", "AI"] },
    { text: "Restoran web sitesi demo tasarımı", tags: ["web"] }
  ];
  const result = Array.from(sandbox.compactMemory(memories, "AURA yapay zekâ projesine devam edelim"));
  assert.ok(result.length > 0);
  assert.match(result[0].text, /AURA/);
});

test("Turkish diacritics and suffixes match saved memories", () => {
  const memories = [{ text: "AURA yapay zekâ projesi geliştiriliyor", tags: ["AURA"] }];
  const result = Array.from(sandbox.compactMemory(memories, "AURA yapay zeka projesine devam"));
  assert.equal(result.length, 1);
  assert.match(result[0].text, /yapay zekâ/);
});

test("explicit continuity request falls back to recent memories when no term matches", () => {
  const memories = [{ text: "Eski kayıt" }, { text: "En yeni kayıt" }];
  const result = Array.from(sandbox.compactMemory(memories, "Nerede kalmıştık?"));
  assert.deepEqual(result.map(x => x.text), ["En yeni kayıt", "Eski kayıt"]);
});

test("memory payload is bounded", () => {
  const memories = Array.from({ length: 30 }, (_, i) => ({ text: "proje " + i + " ayrıntısı ".repeat(100), tags: ["proje"] }));
  const result = Array.from(sandbox.compactMemory(memories, "proje"));
  assert.ok(result.length <= 6);
  assert.ok(result.every(x => x.text.length <= 340 && x.tags.length <= 3));
});

test("short follow-up inherits the most recent user request", () => {
  const history = [
    { role: "user", content: "Restoran için mobil uyumlu web sitesi hazırla" },
    { role: "assistant", content: "Taslağı hazırlıyorum" }
  ];
  const result = sandbox.resolveFollowUpIntent("bunu da ekle", history);
  assert.equal(result.isShortFollowUp, true);
  assert.match(result.intentValue, /restoran için mobil uyumlu web sitesi/);
});

test("natural continuation variants are recognized", () => {
  const previous = [{ role: "user", content: "AURA AI kalitesini geliştir" }];
  for (const phrase of ["devam et", "daha da geliştir", "geliştirmeye devam et", "bunu da ekle", "daha fazla"]) {
    assert.equal(sandbox.resolveFollowUpIntent(phrase, previous).isShortFollowUp, true, phrase);
  }
});

test("standalone greetings do not inherit old task intent", () => {
  const result = sandbox.resolveFollowUpIntent("Merhaba", [
    { role: "user", content: "Unity oyunu geliştir" }
  ]);
  assert.equal(result.isShortFollowUp, false);
  assert.equal(result.intentValue, "merhaba");
});

test("conversation history filters roles, preserves order and caps message count", () => {
  const history = Array.from({ length: 20 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: "mesaj-" + i
  }));
  history.push({ role: "system", content: "must be filtered" });
  const result = Array.from(sandbox.cleanMessages(history));
  assert.equal(result.length, 10);
  assert.equal(result[0].content, "mesaj-10");
  assert.equal(result.at(-1).content, "mesaj-19");
});

test("very long individual messages are bounded without losing their latest part", () => {
  const result = Array.from(sandbox.cleanMessages([
    { role: "user", content: "A".repeat(3000) }
  ]));
  assert.equal(result[0].content.length, 1800);
  assert.equal(result[0].content, "A".repeat(1800));
});


test("renderer starts model warmup promptly with a bounded idle wait", () => {
  assert.match(rendererSource, /requestIdleCallback\(startWarmup,\s*\{\s*timeout:\s*2500\s*\}\)/);
  assert.match(rendererSource, /setTimeout\(startWarmup,\s*700\)/);
  assert.match(rendererSource, /setTimeout\(\(\)=>warmLocalModel\(\),1200\)/);
});

test("AI core version matches the current desktop release", () => {
  assert.match(source, /const AURA_CORE_VERSION = ['\"]6.4.25['\"]/);
});

test("stream collector emits incremental text and returns a compatible final message", async () => {
  const chunks = [
    { choices: [{ delta: { content: "Mer" } }] },
    { choices: [{ delta: { content: "haba" } }] },
    { choices: [{ delta: {}, finish_reason: "stop" }] }
  ];
  const emitted = [];
  const stream = (async function* () { for (const chunk of chunks) yield chunk; })();
  const sandbox = {};
  vm.runInNewContext(streamHelpers + "\nthis.collectChatCompletionStream = collectChatCompletionStream;", sandbox);
  const result = await sandbox.collectChatCompletionStream(stream, value => emitted.push(value));
  assert.deepEqual(emitted, ["Mer", "Merhaba"]);
  assert.equal(result.choices[0].message.content, "Merhaba");
  assert.equal(result.choices[0].message.role, "assistant");
});

test("stream collector reconstructs fragmented tool calls", async () => {
  const chunks = [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_", type: "function", function: { name: "desktop_", arguments: '{"path":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "abc", function: { name: "read_text_file", arguments: '"a.txt"}' } }] } }] }
  ];
  const stream = (async function* () { for (const chunk of chunks) yield chunk; })();
  const sandbox = {};
  vm.runInNewContext(streamHelpers + "\nthis.collectChatCompletionStream = collectChatCompletionStream;", sandbox);
  const result = await sandbox.collectChatCompletionStream(stream);
  const call = result.choices[0].message.tool_calls[0];
  assert.equal(call.id, "call_abc");
  assert.equal(call.function.name, "desktop_read_text_file");
  assert.equal(call.function.arguments, '{"path":"a.txt"}');
});

test("stream async-iterable provider error retries as a non-stream completion", async () => {
  const sandbox = { setTimeout, clearTimeout };
  vm.runInNewContext(streamHelpers + "\nthis.runChatCompletionWithTimeout = runChatCompletionWithTimeout;", sandbox);
  const calls = [];
  const engine = { chat: { completions: { create: async options => {
    calls.push(options.stream);
    if (options.stream) throw new Error("stream is not async iterable");
    return { choices: [{ message: { role: "assistant", content: "Güncelleme kontrol edildi." } }] };
  } } } };
  const emitted = [];
  const result = await sandbox.runChatCompletionWithTimeout(engine, { messages: [], stream: true }, 1000, "test", text => emitted.push(text));
  assert.deepEqual(calls, [true, false]);
  assert.equal(result.choices[0].message.content, "Güncelleme kontrol edildi.");
  assert.deepEqual(emitted, ["Güncelleme kontrol edildi."]);
});

test("non-iterable stream response retries without streaming", async () => {
  const sandbox = { setTimeout, clearTimeout };
  vm.runInNewContext(streamHelpers + "\nthis.runChatCompletionWithTimeout = runChatCompletionWithTimeout;", sandbox);
  const calls = [];
  const engine = { chat: { completions: { create: async options => {
    calls.push(options.stream);
    return options.stream ? { unexpected: true } : { choices: [{ message: { role: "assistant", content: "Tamam." } }] };
  } } } };
  const result = await sandbox.runChatCompletionWithTimeout(engine, { messages: [], stream: true }, 1000);
  assert.deepEqual(calls, [true, false]);
  assert.equal(result.choices[0].message.content, "Tamam.");
});
test("primary answer generation streams and renderer shows the live response", () => {
  assert.match(source, /stream:true/);
  assert.match(source, /stream:false/);
  assert.match(source, /Some bundled WebLLM builds reject stream:true internally/);
  assert.match(source, /collectChatCompletionStream/);
  assert.ok(rendererSource.includes('p?.stage === "generating"'));
  assert.ok(rendererSource.includes("finish(q, answer, true, streamingMessage)"));
});

test("stream placeholder is created only after direct command routing", () => {
  const runStart = rendererSource.indexOf("async function run(q)");
  const directReturn = rendererSource.indexOf("if (direct) {", runStart);
  const streamStart = rendererSource.indexOf("streamingMessage = addMessage", runStart);
  assert.ok(directReturn > runStart);
  assert.ok(streamStart > directReturn);
});


test("stream collector preserves independent tool-call indexes", async () => {
  const chunks = [
    { choices: [{ delta: { tool_calls: [
      { index: 0, id: "call_a", type: "function", function: { name: "first", arguments: "{}" } },
      { index: 1, id: "call_b", type: "function", function: { name: "second", arguments: '{"ok":true}' } }
    ] } }] }
  ];
  const stream = (async function* () { for (const chunk of chunks) yield chunk; })();
  const sandbox = {};
  vm.runInNewContext(streamHelpers + "\nthis.collectChatCompletionStream = collectChatCompletionStream;", sandbox);
  const result = await sandbox.collectChatCompletionStream(stream);
  const calls = result.choices[0].message.tool_calls;
  assert.equal(calls.length, 2);
  assert.equal(calls[0].function.name, "first");
  assert.equal(calls[1].function.name, "second");
  assert.equal(calls[1].function.arguments, '{"ok":true}');
});

test("empty stream returns a valid empty assistant message", async () => {
  const stream = (async function* () {})();
  const sandbox = {};
  vm.runInNewContext(streamHelpers + "\nthis.collectChatCompletionStream = collectChatCompletionStream;", sandbox);
  const result = await sandbox.collectChatCompletionStream(stream);
  assert.equal(result.choices[0].message.content, "");
  assert.equal(result.choices[0].message.role, "assistant");
});

test("stream collector propagates iterator errors instead of returning partial success", async () => {
  const stream = (async function* () {
    yield { choices: [{ delta: { content: "yarım" } }] };
    throw new Error("stream transport failed");
  })();
  const sandbox = {};
  vm.runInNewContext(streamHelpers + "\nthis.collectChatCompletionStream = collectChatCompletionStream;", sandbox);
  await assert.rejects(() => sandbox.collectChatCompletionStream(stream), /stream transport failed/);
});

test("renderer throttles token paints while final answer remains complete", () => {
  assert.match(rendererSource, /lastStreamPaintAt === 0 \|\| now - lastStreamPaintAt >= 40/);
  assert.ok(rendererSource.includes("finish(q, answer, true, streamingMessage)"));
});


test("follow-up intent normalizes Turkish accents, punctuation and common variants", () => {
  const previous = [{ role: "user", content: "AURA sohbet hafızasını geliştir" }];
  for (const phrase of [
    "Bunu da ekle!",
    "Şunu düzelt.",
    "Aynı şekilde devam et",
    "Kaldığın yerden devam et",
    "Devamını getir",
    "Biraz daha geliştir",
    "Uzun sürsün"
  ]) {
    const result = sandbox.resolveFollowUpIntent(phrase, previous);
    assert.equal(result.isShortFollowUp, true, phrase);
    assert.ok(result.intentValue.startsWith("aura sohbet"));
  }
});

test("short follow-ups always request related project context", () => {
  assert.ok(source.includes("const needsRelatedContext = isShortFollowUp ||"));
});


test("adaptive token budget keeps short answers fast and detailed requests complete", () => {
  assert.ok(source.includes("max_tokens:resolveAnswerTokenBudget(value,effectiveMode)"));
  assert.equal(sandbox.resolveAnswerTokenBudget("Merhaba"), 320);
  assert.equal(sandbox.resolveAnswerTokenBudget("Fotosentez klorofil nedir?"), 320);
  assert.equal(sandbox.resolveAnswerTokenBudget("Bu konuyu adım adım ve detaylı açıkla"), 640);
  assert.equal(sandbox.resolveAnswerTokenBudget("A".repeat(501)), 640);
  assert.equal(sandbox.resolveAnswerTokenBudget("Kod yaz", "code"), 1000);
  assert.equal(sandbox.resolveAnswerTokenBudget("Oyun geliştir", "background-code"), 650);
});

test("factual answer review catches short empty and clearly unrelated drafts", () => {
  assert.equal(sandbox.shouldReviewAnswer("Fotosentez klorofil nedir?", "Fotosentez, klorofil sayesinde ışık enerjisini kullanarak besin üretme sürecidir."), false);
  assert.equal(sandbox.shouldReviewAnswer("Fotosentez klorofil nedir?", "Bu konu oldukça önemlidir ve günlük yaşamda sıkça karşımıza çıkar."), true);
  assert.equal(sandbox.shouldReviewAnswer("Fotosentez klorofil nedir?", "Kısa."), true);
});

test("answer review skips non-factual chat and preserves long factual review", () => {
  assert.equal(sandbox.shouldReviewAnswer("Merhaba, nasılsın?", "İyiyim, teşekkürler."), false);
  assert.equal(sandbox.shouldReviewAnswer("Fotosentez nedir? " + "Ayrıntı ".repeat(70), "Bitkiler ışık enerjisini kullanır."), true);
});

test("factual review recognizes common Turkish who-when-where-how-many questions", () => {
  for (const question of [
    "Türkiye'nin başkenti nerede bulunur?",
    "Cumhuriyet ne zaman ilan edildi?",
    "Bir insanın kaç kemiği vardır?",
    "Dünya'nın en büyük okyanusu hangisidir?",
    "Fotosentez ne işe yarar?"
  ]) {
    assert.equal(sandbox.shouldReviewAnswer(question, "Bu yanıt konuya yeterince değinmiyor ve soruyu doğrudan açıklamıyor."), true, question);
  }
});

test("generation timing records first token and total inference duration", () => {
  assert.match(source, /const generationStartedAt = Date\.now\(\)/);
  assert.match(source, /if \(partial && firstTokenAt === null\) firstTokenAt = Date\.now\(\)/);
  assert.match(source, /timeToFirstTokenMs:/);
  assert.match(source, /generationMs:/);
  assert.match(source, /onProgress\(timing\)/);
});

test("renderer displays first-token and total generation timings", () => {
  assert.ok(rendererSource.includes('p?.stage === "metrics"'));
  assert.ok(rendererSource.includes("generationMetrics.timeToFirstTokenMs"));
  assert.ok(rendererSource.includes("generationMetrics.generationMs"));
});


test("YouTube Shorts requests expose the real render tool and avoid the marketing-only video tool", () => {
  assert.match(source, /if\(youtube\) add\(\["youtube_studio_get_profile","youtube_studio_save_profile","youtube_studio_create_plan","youtube_studio_list_plans","youtube_studio_render_plan"\]\)/);
  assert.match(source, /if \(youtube\) \{[\s\S]*?toolHints\.push\("youtube_studio_get_profile", "youtube_studio_create_plan", "youtube_studio_render_plan", "youtube_studio_list_plans"\)/);
  assert.doesNotMatch(source, /const marketing=\/[^;]*(?:shorts|video)/);
});


test("explicit update command requests silent install and automatic restart", () => {
  const mainPath = path.join(__dirname, "..", "desktop", "main.cjs");
  const mainSource = fs.readFileSync(mainPath, "utf8");
  assert.match(mainSource, /case 'desktop_update_latest': return checkAuraLatestUpdate\(\{installWhenReady:true\}\)/);
  assert.match(mainSource, /autoUpdater\.quitAndInstall\(true, true\)/);
  assert.match(mainSource, /auraUpdateInstallRequested = true;[\s\S]*?installDownloadedAuraUpdate\(\);/);
  assert.match(mainSource, /auraActiveRenderJobs > 0/);
  assert.match(mainSource, /backgroundTasks\.size > 0/);
  assert.doesNotMatch(mainSource, /buttons: \['Şimdi yeniden başlat', 'Daha sonra'\]/);
});


test("explicit Shorts requests always enter the render pipeline instead of replying with a caption only", () => {
  assert.match(source, /function isExplicitVideoCreationIntent\(value\)/);
  assert.match(source, /const videoCreationIntent = isExplicitVideoCreationIntent\(value\)/);
  assert.ok(source.indexOf("const videoCreationIntent = isExplicitVideoCreationIntent(value)") < source.indexOf("const generalToolIntent ="));
  assert.match(source, /saniye\(\?:lik\)\?/);
  assert.match(source, /await desktopCall\("youtube_studio_create_plan", plan\)/);
  assert.match(source, /await desktopCall\("youtube_studio_render_plan", \{ planId:planId \}\)/);
  assert.match(source, /outputs.length !== 2/);
  assert.match(source, /Video oluşturulmuş gibi gösterilmedi/);
});




test("Shorts script generation has a deterministic fallback with bilingual scenes", () => {
  const helper = extract("function extractVideoTopic(", "\nexport async function askLocalAI");
  const sandbox = {};
  vm.runInNewContext(helper + "\nthis.buildFallbackVideoPlan = buildFallbackVideoPlan;", sandbox);
  const plan = sandbox.buildFallbackVideoPlan("15 saniyelik video\nKonu: Disiplin, motivasyondan daha güçlüdür.", 15);
  assert.match(plan.topic, /Disiplin/);
  assert.ok(plan.scriptTr.length > 40);
  assert.ok(plan.scriptEn.length > 40);
  assert.equal(plan.scenesTr.length, 6);
  assert.equal(plan.scenesEn.length, 6);
  assert.equal(plan.durationSeconds, 15);
  assert.match(source, /\}, 45000, "video senaryosu hazırlama"\)/);
  assert.match(source, /buildFallbackVideoPlan\(value, requestedDuration\)/);
  assert.match(source, /max_tokens:1200, stream:false/);
});

test("video fallback keeps the requested topic instead of defaulting to discipline", () => {
  const helper = extract("function extractVideoTopic(", "\nexport async function askLocalAI");
  const sandbox = {};
  vm.runInNewContext(helper + "\nthis.buildFallbackVideoPlan = buildFallbackVideoPlan;", sandbox);
  const plan = sandbox.buildFallbackVideoPlan("15 saniyelik video\nKonu: Otobüste mahsur kalan stickman", 15);
  assert.match(plan.topic, /Otobüste mahsur kalan stickman/);
  assert.match(plan.scenesTr.join(" "), /Otobüste mahsur kalan stickman/);
});

test("video storyboard prompt explicitly locks every scene to the user's topic and language", () => {
  assert.match(source, /kullanıcının verdiği ana konuyu asla değiştirme/i);
  assert.match(source, /dilleri karıştırma/i);
  assert.match(source, /max_tokens:1200, stream:false/);
});

test("Windows speech refuses cross-language fallback voices", () => {
  const mainSource = fs.readFileSync(path.join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  assert.match(mainSource, /if\(\$v\.Count -eq 0\).*Yanlış dilde seslendirme yapılmadı/);
  assert.doesNotMatch(mainSource, /istenen dil paketi yok; varsayılan ses kullanıldı/);
});

test("Shorts renderer chooses scene-specific environments and character actions", () => {
  const shortsSource = fs.readFileSync(path.join(__dirname, "..", "desktop", "shorts-renderer.cjs"), "utf8");
  assert.match(shortsSource, /function sceneKind\(i\)/);
  assert.match(shortsSource, /palettes=\{desk:/);
  assert.match(shortsSource, /celebrate=/);
  assert.match(shortsSource, /sitting=/);
});

test("Windows TTS promise is syntactically closed and returns the requested language metadata", () => {
  const mainSource = fs.readFileSync(path.join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  assert.match(mainSource, /resolve\(String\(stdout\|\|''\)\.trim\(\)\)\)\);/);
  assert.match(mainSource, /bytes:bytes\.length,language/);
});


test("video manifest accurately describes scene-specific environments", () => {
  const shortsSource = fs.readFileSync(path.join(__dirname, "..", "desktop", "shorts-renderer.cjs"), "utf8");
  assert.match(shortsSource, /scene-specific vector environments/);
  assert.doesNotMatch(shortsSource, /procedural parallax city backgrounds/);
});


test("web research removes request instructions and creates focused currency searches", () => {
  const desktopSource = fs.readFileSync(path.join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  const start = desktopSource.indexOf("function cleanResearchQuery(");
  const end = desktopSource.indexOf("async function searchBingRss(", start);
  const sandbox = {};
  vm.runInNewContext(desktopSource.slice(start, end) + "\nthis.cleanResearchQuery=cleanResearchQuery;this.researchQueryVariants=researchQueryVariants;this.scoreResearchResult=scoreResearchResult;", sandbox);
  const query = sandbox.cleanResearchQuery("Bugünkü dolar kurunu internetten araştır, en az 3 kaynak göster ve kaynak bağlantılarını ekle.");
  assert.match(query, /dolar/i);
  assert.doesNotMatch(query, /kaynak|internet|araştır/i);
  assert.ok(sandbox.researchQueryVariants("Bugünkü dolar kurunu internetten araştır").some(x => /tcmb/i.test(x)));
  assert.ok(sandbox.researchQueryVariants("Bugünkü dolar kurunu internetten araştır").length >= 3);
});

test("currency relevance filter rejects unrelated game results", () => {
  const desktopSource = fs.readFileSync(path.join(__dirname, "..", "desktop", "main.cjs"), "utf8");
  const start = desktopSource.indexOf("function cleanResearchQuery(");
  const end = desktopSource.indexOf("async function searchBingRss(", start);
  const sandbox = {};
  vm.runInNewContext(desktopSource.slice(start, end) + "\nthis.scoreResearchResult=scoreResearchResult;", sandbox);
  assert.ok(sandbox.scoreResearchResult("Bugünkü dolar kurunu", {title:"Sprunki Game online",snippet:"Play free game",url:"https://sprunkin.com"}) < 0);
  assert.ok(sandbox.scoreResearchResult("Bugünkü dolar kurunu", {title:"USD TRY exchange rate today",snippet:"US Dollar to Turkish Lira",url:"https://example.com"}) >= 1);
});


test("research formatter warns when fewer than three independent domains are available", () => {
  const answer = researchSandbox.formatWebResearchAnswer("Bugünkü dolar kuru, en az 3 kaynak göster", {
    results: [
      {title:"Kaynak bir",snippet:"Kur bilgisi",url:"https://www.example.com/a"},
      {title:"Kaynak iki",snippet:"Başka sayfa",url:"https://example.com/b"}
    ]
  });
  assert.match(answer, /Araştırma eksik/);
  assert.match(answer, /1 farklı alan adından/);
});
