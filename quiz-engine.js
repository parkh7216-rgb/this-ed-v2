'use strict';
(function attachQuizEngine(root) {
  const RECENT_KEY = 'mc_seen_questions_v1';
  const MAX_RECENT = 120;
  const normalize = value => String(value ?? '').trim().replace(/\s+/gu, ' ').normalize('NFC');

  function shuffle(items, random = Math.random) {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.min(i, Math.floor(random() * (i + 1)));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  function isValidQuestion(item) {
    if (!item || typeof item !== 'object' || typeof item.q !== 'string' || !normalize(item.q)) return false;
    if (!Array.isArray(item.o) || item.o.length !== 5 || !item.o.every(option => typeof option === 'string' && normalize(option))) return false;
    if (new Set(item.o.map(normalize)).size !== 5) return false;
    return Number.isInteger(item.a) && item.a >= 0 && item.a < 5;
  }

  function fingerprint(item) {
    const options = Array.isArray(item?.o) ? item.o.map(normalize).sort() : [];
    const source = JSON.stringify([normalize(item?.c), normalize(item?.q), normalize(item?.p), options]);
    let first = 2166136261, second = 0x9e3779b9;
    for (let i = 0; i < source.length; i++) {
      const code = source.charCodeAt(i);
      first = Math.imul(first ^ code, 16777619);
      second = Math.imul(second ^ (code + i), 2246822519);
    }
    return `${(first >>> 0).toString(36)}.${(second >>> 0).toString(36)}`;
  }

  function rememberQuestion(recent, item) {
    const history = Array.isArray(recent) ? recent.filter(value => typeof value === 'string') : [];
    if (!isValidQuestion(item)) return history.slice(-MAX_RECENT);
    const key = fingerprint(item);
    return [...history.filter(value => value !== key), key].slice(-MAX_RECENT);
  }

  function selectQuestions(items, amount, recent = [], random = Math.random) {
    const limit = Math.max(0, Math.floor(Number(amount) || 0));
    const history = Array.isArray(recent) ? recent.filter(value => typeof value === 'string').slice(-MAX_RECENT) : [];
    const lastSeen = new Map();
    history.forEach((key, index) => lastSeen.set(key, index));
    const seenInPool = new Set();
    const pool = [];
    for (const item of items || []) {
      if (!isValidQuestion(item)) continue;
      const key = fingerprint(item);
      if (seenInPool.has(key)) continue;
      seenInPool.add(key);
      pool.push({ item, key });
    }
    const unseen = shuffle(pool.filter(entry => !lastSeen.has(entry.key)), random);
    const selected = unseen.slice(0, limit);
    if (selected.length < limit) {
      const repeatables = pool.filter(entry => lastSeen.has(entry.key));
      repeatables.sort((left, right) => lastSeen.get(left.key) - lastSeen.get(right.key));
      // Break equally old ties randomly, while always preferring the least recently seen items.
      for (let start = 0; start < repeatables.length && selected.length < limit;) {
        let end = start + 1;
        const age = lastSeen.get(repeatables[start].key);
        while (end < repeatables.length && lastSeen.get(repeatables[end].key) === age) end++;
        selected.push(...shuffle(repeatables.slice(start, end), random).slice(0, limit - selected.length));
        start = end;
      }
    }
    return { items: selected.map(entry => entry.item), recent: history };
  }

  function toExample(raw) {
    const text = normalize(raw);
    const arrow = text.indexOf('>');
    const shown = arrow < 0 ? text : normalize(text.slice(0, arrow));
    const corrected = arrow < 0 ? '' : normalize(text.slice(arrow + 1));
    return shown ? { shown, corrected } : null;
  }

  function particle(word, withFinal, withoutFinal) {
    const last = normalize(word).replace(/[\s\p{P}\p{S}]+$/gu, '').slice(-1);
    const code = last ? last.charCodeAt(0) - 0xac00 : -1;
    return code >= 0 && code <= 11171 && code % 28 !== 0 ? withFinal : withoutFinal;
  }

  function makeRuleQuestion(rule, random = Math.random) {
    const targetA = [...new Set((Array.isArray(rule?.A) ? rule.A : []).map(normalize).filter(Boolean))].map(shown => ({ shown, corrected: '', belongs: true }));
    const targetB = [];
    const seenB = new Set();
    for (const raw of Array.isArray(rule?.B) ? rule.B : []) {
      const example = toExample(raw);
      if (!example || seenB.has(example.shown)) continue;
      seenB.add(example.shown);
      targetB.push({ ...example, belongs: false });
    }
    if (targetA.length < 2 || targetB.length < 2) return null;

    const modes = shuffle(['positive', 'negative'], random);
    let target, prompt, distractorPairs;
    for (const mode of modes) {
      const candidates = mode === 'positive' ? targetA : targetB;
      const opposites = mode === 'positive' ? targetB : targetA;
      const candidateNames = new Set(candidates.map(example => normalize(example.shown)));
      const targetExamples = candidates.map(example => ({ ...example, belongs: true }));
      const oppositeExamples = opposites.filter(example => !candidateNames.has(normalize(example.shown))).map(example => ({ ...example, belongs: false }));
      const pairs = [];
      for (const chosen of targetExamples) for (const notChosen of oppositeExamples) pairs.push([chosen, notChosen]);
      for (let i = 0; i < oppositeExamples.length; i++) {
        for (let j = i + 1; j < oppositeExamples.length; j++) pairs.push([oppositeExamples[i], oppositeExamples[j]]);
      }
      const uniquePairs = new Map();
      for (const pair of pairs) {
        if (normalize(pair[0].shown) === normalize(pair[1].shown)) continue;
        const key = pair.map(example => normalize(example.shown)).sort().join('\u0000');
        if (!uniquePairs.has(key)) uniquePairs.set(key, pair);
      }
      if (targetExamples.length >= 2 && uniquePairs.size >= 4) {
        target = targetExamples;
        distractorPairs = [...uniquePairs.values()];
        prompt = mode === 'positive' ? rule.y : rule.n;
        break;
      }
      target = null;
    }
    if (!target || !prompt) return null;

    const targetPair = shuffle(target, random).slice(0, 2);
    const options = [{ pair: targetPair, correct: true }, ...shuffle(distractorPairs, random).slice(0, 4).map(pair => ({ pair, correct: false }))]
      .map(option => ({ ...option, pair: shuffle(option.pair, random) }));
    const displayed = shuffle(options, random);
    const question = `[${rule.h}] “${String(prompt).trim()}”에 해당하는 예 두 개를 바르게 묶은 것은?`;
    const answers = displayed.map((option, index) => `${['①','②','③','④','⑤'][index]} ${option.pair.map(example => example.shown).join(' / ')} — ${option.correct
      ? '두 표현 모두 물음의 기준에 해당합니다.'
      : option.pair.filter(example => !example.belongs).map(example => example.corrected && example.corrected !== example.shown
        ? `‘${example.shown}’${particle(example.shown, '은', '는')} ‘${example.corrected}’${particle(example.corrected, '으로', '로')} 고쳐야 합니다.`
        : `‘${example.shown}’${particle(example.shown, '은', '는')} 물음의 기준에 해당하지 않는 예입니다.`).join(' ')} `);
    return {
      c: rule.c,
      q: question,
      o: displayed.map(option => option.pair.map(example => example.shown).join(' / ')),
      a: displayed.findIndex(option => option.correct),
      e: `${String(rule.e || '').trim()}\n\n선지별 판단:\n${answers.join('\n')}`.trim(),
    };
  }

  const api = { RECENT_KEY, MAX_RECENT, fingerprint, isValidQuestion, makeRuleQuestion, rememberQuestion, selectQuestions };
  root.MCQuiz = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
