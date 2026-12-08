'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const MCQuiz = require('../quiz-engine.js');

const dataContext = vm.createContext({ window: {} });
for (const file of ['question-data.js', 'extra-questions.js', 'scan-passage-questions.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), dataContext, { filename: file });
  if (file === 'question-data.js') vm.runInContext('globalThis.data = { rules: R, bank: P };', dataContext);
}
const { rules, bank } = dataContext.data;
const staticQuestions = [
  ...bank,
  ...dataContext.window.EXTRA_PASSAGE_QUESTIONS,
  ...dataContext.window.SCAN_PASSAGE_QUESTIONS.flatMap(group => group.questions),
];

function question(q, seed) {
  return { c: 'test', q, o: Array.from({ length: 5 }, (_, index) => `${seed}-${index}`), a: seed % 5, e: '해설' };
}

function displayedB(rule) {
  return new Set(rule.B.map(raw => {
    const text = String(raw).trim(), arrow = text.indexOf('>');
    return (arrow < 0 ? text : text.slice(0, arrow)).trim();
  }));
}

function assertOneClassAnswer(rule, item, target) {
  const answer = item.o[item.a].split(' / ').map(value => value.trim());
  assert.equal(answer.length, 2);
  assert.ok(answer.every(value => target.has(value)), `${rule.h} answer must contain two examples from the asked category`);
  for (let index = 0; index < item.o.length; index++) {
    if (index === item.a) continue;
    assert.ok(item.o[index].split(' / ').some(value => !target.has(value)), `${rule.h} distractor ${index} must include a counterexample`);
  }
}

test('every rule produces an answerable question with exactly five distinct options', () => {
  for (const rule of rules) {
    for (let attempt = 0; attempt < 40; attempt++) {
      const item = MCQuiz.makeRuleQuestion(rule);
      assert.ok(item, `${rule.h} should have enough examples`);
      assert.equal(item.o.length, 5, `${rule.h} should show five choices`);
      assert.equal(new Set(item.o).size, 5, `${rule.h} should not duplicate choices`);
      assert.ok(Number.isInteger(item.a) && item.a >= 0 && item.a < 5, `${rule.h} should have a valid answer index`);
      assert.match(item.q, /예 두 개를 바르게 묶은 것은/u);
      assert.match(item.e, /선지별 판단/u);
      assert.ok(MCQuiz.isValidQuestion(item));
    }
  }
});

test('each rule keeps target categories disjoint and has exactly one correct pair in both question directions', () => {
  for (const rule of rules) {
    const targetA = new Set(rule.A.map(value => String(value).trim()));
    const targetB = displayedB(rule);
    assert.ok([...targetA].every(value => !targetB.has(value)), `${rule.h} A/B examples must not overlap`);
    for (const [prompt, random] of [[rule.y, () => 0.999999], [rule.n, () => 0]]) {
      const item = MCQuiz.makeRuleQuestion(rule, random);
      assert.ok(item.q.includes(prompt), `${rule.h} should use the requested criterion`);
      assertOneClassAnswer(rule, item, prompt === rule.y ? targetA : targetB);
    }
  }
});

test('a rule can safely mix plain B examples with wrong>correct pairs', () => {
  const rule = {
    c: '혼합 자료', h: '제1항', A: ['바른말1', '바른말2', '바른말3', '바른말4', '바른말5'],
    B: ['잘못말>바른말1', '반대말1', '반대말2', '반대말3', '반대말4'],
    y: '바른 범주에 드는 것은?', n: '반대 범주에 드는 것은?', e: '범주 기준을 적용합니다.',
  };
  const targetA = new Set(rule.A), targetB = displayedB(rule);
  for (const [prompt, random, target] of [[rule.y, () => 0.999999, targetA], [rule.n, () => 0, targetB]]) {
    const item = MCQuiz.makeRuleQuestion(rule, random);
    assert.ok(item.q.includes(prompt));
    assertOneClassAnswer(rule, item, target);
  }
});

test('rule examples generate many different combinations rather than a fixed repeated item', () => {
  const variants = Array.from({ length: 80 }, () => MCQuiz.makeRuleQuestion(rules[0]));
  assert.ok(new Set(variants.map(MCQuiz.fingerprint)).size >= 15);
});

test('all static spelling-bank questions already satisfy the five-choice invariant', () => {
  assert.ok(staticQuestions.length >= 30);
  for (const [index, item] of staticQuestions.entries()) {
    assert.ok(MCQuiz.isValidQuestion(item), `static question ${index} must have five distinct options and a valid answer`);
  }
});

test('question history avoids repeats until the available pool is exhausted, then chooses least-recent items', () => {
  const pool = Array.from({ length: 8 }, (_, index) => question(`문항 ${index}`, index));
  const first = MCQuiz.selectQuestions(pool, 4, []);
  assert.deepEqual(first.recent, [], 'selecting is not the same as answering');
  const firstHistory = first.items.reduce(MCQuiz.rememberQuestion, first.recent);
  const second = MCQuiz.selectQuestions(pool, 4, firstHistory);
  assert.equal(first.items.length, 4);
  assert.equal(second.items.length, 4);
  assert.equal(new Set([...first.items, ...second.items].map(MCQuiz.fingerprint)).size, 8);
  const secondHistory = second.items.reduce(MCQuiz.rememberQuestion, firstHistory);
  const third = MCQuiz.selectQuestions(pool, 4, secondHistory);
  assert.deepEqual(third.items.map(MCQuiz.fingerprint).sort(), first.items.map(MCQuiz.fingerprint).sort());
});

test('the answer history records only individual answered items and caps itself at 120 unique fingerprints', () => {
  const items = Array.from({ length: 130 }, (_, index) => question(`기록 문항 ${index}`, index));
  const first = MCQuiz.rememberQuestion([], items[0]);
  assert.equal(first.length, 1);
  assert.deepEqual(MCQuiz.rememberQuestion(first, items[0]), first, 'answering the same item again must not duplicate its fingerprint');
  const history = items.reduce(MCQuiz.rememberQuestion, []);
  assert.equal(history.length, MCQuiz.MAX_RECENT);
  assert.equal(new Set(history).size, MCQuiz.MAX_RECENT);
  assert.equal(history.at(-1), MCQuiz.fingerprint(items.at(-1)));
});

test('fingerprints ignore answer-option order and invalid questions never enter a selected set', () => {
  const valid = question('검증 문항', 7);
  const reordered = { ...valid, o: [...valid.o].reverse() };
  assert.equal(MCQuiz.fingerprint(valid), MCQuiz.fingerprint(reordered));
  const invalid = { ...valid, o: valid.o.slice(0, 1) };
  assert.equal(MCQuiz.isValidQuestion(invalid), false);
  const result = MCQuiz.selectQuestions([invalid, valid], 5, []);
  assert.deepEqual(result.items, [valid]);
});
