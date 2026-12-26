const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadSpeechHarness(options = {}) {
  const speakLog = [];
  let cancelCount = 0;
  let resumeCount = 0;
  let voices = Array.isArray(options.voices) ? options.voices : [{ lang: "he-IL", name: "Hebrew Test" }];
  const utterances = [];
  const feedback = [];
  const timers = new Map();
  let timerId = 0;

  const context = {
    console,
    navigator: options.navigator,
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    SpeechSynthesisUtterance: options.noUtterance ? undefined : class FakeSpeechSynthesisUtterance {
      constructor(text) {
        this.text = text;
        this.lang = "";
        this.voice = null;
      }
    },
    speechSynthesis: options.noSpeechSynthesis ? undefined : {
      _listeners: {},
      speaking: false,
      pending: false,
      paused: options.paused === true,
      getVoices() { return voices; },
      resume() { resumeCount += 1; this.paused = false; },
      addEventListener(type, handler) {
        this._listeners[type] = handler;
      },
      removeEventListener(type) {
        delete this._listeners[type];
      },
      speak(utterance) {
        utterances.push(utterance);
        this.speaking = true;
        speakLog.push({
          text: utterance.text,
          lang: utterance.lang,
          voiceName: utterance.voice?.name || "",
          voiceLang: utterance.voice?.lang || "",
        });
      },
      cancel() {
        cancelCount += 1;
        this.speaking = false;
        if (options.cancelEmitsError) utterances.at(-1)?.onerror?.({ error: "canceled" });
      },
    },
    IvriQuestApp: {
      runtime: {
        state: {
          speech: {
            enabled: options.enabled !== false,
          },
        },
        helpers: {
          isUiLocked() {
            return options.uiLocked === true;
          },
          renderAll() {},
          t(key) { return key; },
          setFeedback(value) { feedback.push(value); },
        },
      },
    },
  };

  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  const source = fs.readFileSync(path.join(__dirname, "..", "app", "speech.js"), "utf8");
  vm.runInContext(source, context);

  return {
    speech: context.IvriQuestApp.speech,
    speakLog,
    utterances,
    feedback,
    timers,
    setVoices(next) { voices = next; },
    fireTimer() { const fn = timers.values().next().value; fn?.(); },
    getResumeCount() { return resumeCount; },
    getCancelCount() {
      return cancelCount;
    },
  };
}

test("buildHebrewSpeechText prefers explicit override, then niqqud, then plain", () => {
  const { speech } = loadSpeechHarness();

  assert.equal(
    speech.buildHebrewSpeechText({
      plain: "שלום",
      niqqud: "שָׁלוֹם",
      speechOverridePlain: "שלום לך",
      speechOverrideNiqqud: "שָׁלוֹם לְךָ",
    }),
    "שָׁלוֹם לְךָ"
  );

  assert.equal(
    speech.buildHebrewSpeechText({
      plain: "שלום",
      niqqud: "שָׁלוֹם",
    }),
    "שָׁלוֹם"
  );

  assert.equal(
    speech.buildHebrewSpeechText({
      plain: "שלום",
    }),
    "שלום"
  );
});

test("desktop support requires a Hebrew voice and utterance support", () => {
  const supported = loadSpeechHarness();
  assert.equal(supported.speech.isSupported(), true);

  const noHebrewVoice = loadSpeechHarness({
    voices: [{ lang: "en-US", name: "English Test" }],
  });
  assert.equal(noHebrewVoice.speech.isSupported(), false);

  const noUtterance = loadSpeechHarness({ noUtterance: true });
  assert.equal(noUtterance.speech.isSupported(), false);
});

test("speak leaves an idle queue intact, cancels prior speech and uses the Hebrew voice", () => {
  const { speech, speakLog, getCancelCount } = loadSpeechHarness();

  const payload = speech.buildSpeechPayload({
    plain: "שלום",
    niqqud: "שָׁלוֹם",
    source: "answer",
  });

  assert.equal(speech.speak(payload), true);
  assert.equal(getCancelCount(), 0);
  assert.equal(speakLog.length, 1);
  assert.deepEqual(speakLog[0], {
    text: "שָׁלוֹם",
    lang: "he-IL",
    voiceName: "Hebrew Test",
    voiceLang: "he-IL",
  });
  assert.equal(speech.speak(payload), true);
  assert.equal(getCancelCount(), 1);
  assert.equal(speakLog.length, 2);
});

test("speak no-ops when speech is disabled or the UI is locked", () => {
  const disabled = loadSpeechHarness({ enabled: false });
  const payload = disabled.speech.buildSpeechPayload({
    plain: "שלום",
    source: "answer",
  });
  assert.equal(disabled.speech.speak(payload), false);
  assert.equal(disabled.speakLog.length, 0);

  const locked = loadSpeechHarness({ uiLocked: true });
  const lockedPayload = locked.speech.buildSpeechPayload({
    plain: "שלום",
    source: "answer",
  });
  assert.equal(locked.speech.speak(lockedPayload), false);
  assert.equal(locked.speakLog.length, 0);
});

test("forced speech can play on explicit prompt requests even when automatic speech is disabled", () => {
  const { speech, speakLog } = loadSpeechHarness({ enabled: false });
  const payload = speech.buildSpeechPayload({
    plain: "שלום",
    niqqud: "שָׁלוֹם",
    source: "prompt",
  });

  assert.equal(speech.speak(payload, { force: true }), true);
  assert.equal(speakLog.length, 1);
  assert.equal(speakLog[0].text, "שָׁלוֹם");
});

test("applyTtsRespellings respells kamatz-katan words the he-IL voices misread", () => {
  const { speech } = loadSpeechHarness();
  const respell = (text) => speech.applyTtsRespellings(text).normalize("NFC");
  const nfc = (text) => text.normalize("NFC");

  // standalone כל with common attached prefixes → cholam
  assert.equal(respell("וְכָל תֵּל אָבִיב שָׁם"), nfc("וְכֹל תֵּל אָבִיב שָׁם"));
  assert.equal(respell("בְּכָל יוֹם"), nfc("בְּכֹל יוֹם"));
  assert.equal(respell("כָּל־הַכָּבוֹד"), nfc("כֹּל־הַכָּבוֹד"));
  assert.equal(respell("הַכָּל בְּסֵדֶר"), nfc("הַכֹּל בְּסֵדֶר"));

  // תכנית family → cholam male
  assert.equal(respell("הַתָּכְנִית הַזֹּאת"), nfc("הַתּוֹכְנִית הַזֹּאת"));
  assert.equal(respell("תָּכְנִיּוֹת רַבּוֹת"), nfc("תּוֹכְנִיּוֹת רַבּוֹת"));

  // ozen family and kamatz before chataf-kamatz
  assert.equal(respell("אָזְנַיִם"), nfc("אוֹזְנַיִם"));
  assert.equal(respell("צָהֳרַיִם"), nfc("צֹהֳרַיִם"));
  assert.equal(respell("בַּצָּהֳרַיִם"), nfc("בַּצֹּהֳרַיִם"));

  // words that merely contain the letters must stay untouched
  assert.equal(respell("כַּלְכָּלָה"), nfc("כַּלְכָּלָה"));
  assert.equal(respell("מִיכָל בָּאָה"), nfc("מִיכָל בָּאָה"));
  assert.equal(respell("הֵיכָל גָּדוֹל"), nfc("הֵיכָל גָּדוֹל"));

  // plain (unpointed) text has no kamatz to respell
  assert.equal(respell("וכל תל אביב"), "וכל תל אביב");
});

test("applyTtsRespellings removes quotation apostrophes without changing Hebrew loanwords", () => {
  const { speech } = loadSpeechHarness();
  const sentence = "בַּמּוֹדָעָה כָּתְבוּ 'שְׁנֵי חֲדָרִים מוּאָרִים', בְּפֹעַל זֶה מַחְסָן עִם חַלּוֹן.";

  assert.equal(
    speech.applyTtsRespellings(sentence),
    "בַּמּוֹדָעָה כָּתְבוּ שְׁנֵי חֲדָרִים מוּאָרִים, בְּפֹעַל זֶה מַחְסָן עִם חַלּוֹן."
  );
  assert.equal(
    speech.applyTtsRespellings("קְרִינְג' בְּרָמוֹת; זֶה פִיצֶ'ר."),
    "קְרִינְג' בְּרָמוֹת; זֶה פִיצֶ'ר."
  );
});

test("applyTtsRespellings gives brunch and שולם stable phonetic speech forms", () => {
  const { speech } = loadSpeechHarness();

  assert.equal(
    speech.applyTtsRespellings("חִכִּינוּ שָׁעָה לַבְּרַנְץ' אֲבָל הָאֹכֶל הָיָה סוֹף הַדֶּרֶךְ."),
    "חִכִּינוּ שָׁעָה לַבְּרַנְטְשׁ אֲבָל הָאֹכֶל הָיָה סוֹף הַדֶּרֶךְ."
  );
  assert.equal(speech.applyTtsRespellings("שֻׁלַּם"), "שׁוּלַּם");
});

test("applyTtsRespellings gives פאטוץ׳ a stable patootsh ending", () => {
  const { speech } = loadSpeechHarness();
  assert.equal(speech.applyTtsRespellings("פָּאטוּץ'!"), "פָּאטוּטְשׁ!");
  assert.equal(speech.applyTtsRespellings("פאטוץ׳"), "פָּאטוּטְשׁ");
});

test("buildHebrewSpeechText applies TTS respellings to every text source", () => {
  const { speech } = loadSpeechHarness();
  const nfc = (text) => text.normalize("NFC");

  assert.equal(
    speech.buildHebrewSpeechText({ niqqud: "וְכָל תֵּל אָבִיב" }).normalize("NFC"),
    nfc("וְכֹל תֵּל אָבִיב")
  );
  assert.equal(
    speech.buildHebrewSpeechText({
      niqqud: "וְכָל תֵּל אָבִיב",
      speechOverrideNiqqud: "הַתָּכְנִית",
    }).normalize("NFC"),
    nfc("הַתּוֹכְנִית")
  );
});


test("playback refreshes the native voice after its inventory changes and resumes a paused queue", () => {
  const harness = loadSpeechHarness({ paused: true, voices: [{ lang: "he-IL", name: "Old" }] });
  const { speech, speakLog } = harness;
  speech.primeVoices();
  harness.setVoices([{ lang: "iw_IL", name: "Fresh", localService: true }]);
  assert.equal(speech.speak(speech.buildSpeechPayload({ plain: "שלום" })), true);
  assert.equal(speakLog[0].voiceName, "Fresh");
  assert.equal(harness.getResumeCount(), 1);
});

test("iPhone and desktop-mode iPad can request the system Hebrew voice when none is enumerated", () => {
  for (const navigator of [{ userAgent: "iPhone" }, { platform: "MacIntel", maxTouchPoints: 5 }]) {
    const { speech, speakLog, utterances } = loadSpeechHarness({ navigator, voices: [] });
    assert.equal(speech.isSupported(), true);
    assert.equal(speech.speak(speech.buildSpeechPayload({ plain: "שלום" }), { force: true, rate: 0.65 }), true);
    assert.equal(speakLog[0].lang, "he-IL");
    assert.equal(speakLog[0].voiceName, "");
    assert.equal(utterances[0].rate, 0.65);
  }
});

test("voice failure retries with a fresh alternate and preserves sentence and slow rate", () => {
  const { speech, utterances, feedback, timers } = loadSpeechHarness({ voices: [
    { lang: "he-IL", name: "Remote", localService: false },
    { lang: "he-IL", name: "Local", localService: true },
  ] });
  speech.speak(speech.buildSpeechPayload({ plain: "מה שלומך היום?" }), { force: true, rate: 0.65 });
  assert.equal(utterances[0].voice.name, "Local");
  utterances[0].onerror({ error: "voice-unavailable" });
  assert.equal(utterances[1].voice.name, "Remote");
  assert.equal(utterances[1].text, utterances[0].text);
  assert.equal(utterances[1].rate, 0.65);
  utterances[1].onstart();
  assert.equal(timers.size, 0);
  utterances[1].onend();
  assert.equal(feedback.length, 0);
});

test("stalled playback retries once without an explicit voice and reports failure", () => {
  const { speech, utterances, feedback, timers, fireTimer } = loadSpeechHarness({ cancelEmitsError: true });
  speech.speak(speech.buildSpeechPayload({ plain: "שלום" }), { force: true });
  fireTimer();
  assert.equal(utterances.length, 2);
  assert.equal(utterances[1].voice, null);
  fireTimer();
  assert.equal(utterances.length, 2);
  assert.equal(timers.size, 0);
  assert.equal(feedback[0].sentence, "speech.playbackFailed");
});

test("navigation cancels pending speech and stale callbacks cannot replay the old question", () => {
  const { speech, utterances, timers, feedback } = loadSpeechHarness({ cancelEmitsError: true });
  speech.speak(speech.buildSpeechPayload({ plain: "שלום" }), { force: true });
  speech.cancel();
  utterances[0].onerror({ error: "voice-unavailable" });
  assert.equal(utterances.length, 1);
  assert.equal(timers.size, 0);
  assert.equal(feedback.length, 0);
});

test("autoplay denial does not keep retrying against the browser's gesture requirement", () => {
  const { speech, utterances, feedback } = loadSpeechHarness();
  speech.speak(speech.buildSpeechPayload({ plain: "שלום" }), { force: true });
  utterances[0].onerror({ error: "not-allowed" });
  assert.equal(utterances.length, 1);
  assert.equal(feedback[0].sentence, "speech.playbackFailed");
});


test("a new tap tries the fallback directly after a failed asynchronous retry", () => {
  const { speech, utterances } = loadSpeechHarness();
  const payload = speech.buildSpeechPayload({ plain: "שלום" });
  speech.speak(payload, { force: true });
  utterances[0].onerror({ error: "voice-unavailable" });
  utterances[1].onerror({ error: "not-allowed" });
  speech.speak(payload, { force: true });
  assert.equal(utterances.length, 3);
  assert.equal(utterances[2].voice, null);
  utterances[2].onstart();
  utterances[2].onend();
});
