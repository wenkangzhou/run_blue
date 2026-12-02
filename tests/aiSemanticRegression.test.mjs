import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AI_SEMANTIC_REGRESSION_CASES } from './fixtures/aiSemanticRegressionCases.mjs';

const require = createRequire(import.meta.url);
const tempDir = path.join(os.tmpdir(), 'runblue-ai-semantic-regression-test');
mkdirSync(tempDir, { recursive: true });

function compileLibFile(sourceFile, outputFile) {
  const source = readFileSync(path.resolve(sourceFile), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  writeFileSync(path.join(tempDir, outputFile), compiled);
}

[
  'dates',
  'heartRateZones',
  'trainingZones',
  'weather',
  'trailAnalysis',
  'trainingAnalysis',
  'trainingStressEvidence',
  'trainingStress',
  'activityAchievements',
  'activityHighlights',
  'raceExecution',
  'aiComparison',
  'aiFallbackAnalysis',
  'activityTakeaway',
  'aiConsistencyValidator',
  'aiResponseParser',
].forEach((name) => compileLibFile(`src/lib/${name}.ts`, `${name}.js`));
compileLibFile('src/components/AIAnalysisCard.tsx', 'AIAnalysisCard.js');

let cardData;
let language = 'zh';
const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === '@/types') return {};
  if (request === '@/hooks/useAIAnalysis') return { useAIAnalysis: () => cardData };
  if (request === 'react-i18next') return { useTranslation: () => ({
    t: (key, fallback) => typeof fallback === 'string' ? fallback : fallback?.defaultValue ?? key,
    i18n: { language },
  }) };
  if (request.startsWith('@/lib/')) return require(path.join(tempDir, request.slice(6) + '.js'));
  if (path.basename(parent?.filename ?? '') === 'AIAnalysisCard.js' && ['react', 'react/jsx-runtime', 'lucide-react'].includes(request)) return require(require.resolve(request));
  return originalLoad.call(this, request, parent, isMain);
};

test.after(() => {
  Module._load = originalLoad;
});

const {
  calculatePaceZones,
  classifyActivity,
} = require(path.join(tempDir, 'trainingAnalysis.js'));
const { adjustClassificationForTrainingStress } = require(path.join(tempDir, 'trainingStress.js'));
const { getActivityPersonalRecords, getPrimaryPersonalRecord } = require(path.join(tempDir, 'activityAchievements.js'));
const { getKeySustainedEffort, getLongRunAssessment } = require(path.join(tempDir, 'activityHighlights.js'));
const { getRaceExecutionAssessment } = require(path.join(tempDir, 'raceExecution.js'));
const { generateFallbackAnalysis } = require(path.join(tempDir, 'aiFallbackAnalysis.js'));
const { parseAIResponse, normalizeAIAnalysisForDisplay } = require(path.join(tempDir, 'aiResponseParser.js'));
const { AIAnalysisCard } = require(path.join(tempDir, 'AIAnalysisCard.js'));

function makeProfile() {
  return {
    totalRunsAnalyzed: 1000,
    estimatedPBs: { '5k': 1260, '10k': 2578, '21k': 5743, '42k': 12711 },
    paceZones: calculatePaceZones(1260),
    patterns: {
      typicalEasyRunDistance: 8000,
      typicalLongRunDistance: 20000,
      typicalWeekDistance: 50000,
      avgRunsPerWeek: 5,
      hasIntervalWorkouts: true,
      hasTempoWorkouts: true,
      hasLongRuns: true,
      hasRaceActivities: true,
      workoutTypeCounts: {},
      trainingDeficiencies: [],
    },
    physiologyMetrics: {},
    recentLoad: [
      { week: 'w1', totalDistance: 50000, totalTime: 0, runs: 5, avgIntensity: 5 },
      { week: 'w2', totalDistance: 50000, totalTime: 0, runs: 5, avgIntensity: 5 },
      { week: 'w3', totalDistance: 50000, totalTime: 0, runs: 5, avgIntensity: 5 },
      { week: 'w4', totalDistance: 50000, totalTime: 0, runs: 5, avgIntensity: 5 },
    ],
    thermalStats: null,
    similarStats: null,
    dateRange: { start: '2025-01-01', end: '2026-01-01' },
  };
}

// Render the actual collapsed view, not just the metrics used by the generator.
function firstScreen(c, { provider = false, streams = null, locale = 'zh' } = {}) {
  const a = c.activity, p = makeProfile();
  const cls = adjustClassificationForTrainingStress(a, p, classifyActivity(a, p.paceZones, 'medium', 176), makeTrainingLoadContext(c.trainingLoad));
  const raw = provider ? parseAIResponse(JSON.stringify({
    summary: '完成训练。', executionSummary: '整体完成得不错。', suggestions: ['坚持就是胜利！'],
    intensity: cls.intensity, recoveryHours: 24,
  }), a, p, cls, locale, streams) : generateFallbackAnalysis(a, p, cls, locale, streams);
  language = locale;
  cardData = { analysis: normalizeAIAnalysisForDisplay(raw, a, cls, locale, p.paceZones, null, streams),
    classification: cls, trainingStats: p, consentReady: true, fallbackReason: '' };
  return renderToStaticMarkup(createElement(AIAnalysisCard, { activity: a, streams }))
    .replace(/<[^>]+>/g, ' ').replace(/&(?:quot|#x27);/g, (s) => s === '&quot;' ? '"' : "'").replace(/\s+/g, ' ');
}

const sample = (id) => AI_SEMANTIC_REGRESSION_CASES.find((c) => c.id === id);
for (const provider of [false, true]) {
  test(`collapsed card selects the evidence before generic advice (provider=${provider})`, () => {
    const render = (id) => firstScreen(sample(id), { provider });
    const pb = render('19265678216');
    assert.match(pb, /完成得怎么样.*?5K 个人最佳：20:54/);
    assert.ok(pb.indexOf('5K 个人最佳') < pb.indexOf('这是什么训练'));
    assert.doesNotMatch(pb, /正常完成|坚持就是胜利|接下来做什么/);
    const long = render('20400849331');
    assert.match(long, /前 30 公里每 10 公里提速一档：6'00" → 5'45" → 5'30"/);
    assert.match(long, /140 → 148 → 156 bpm/);
    assert.match(long, /全程 32 公里，累计跑了 \d+ 分钟/);
    assert.doesNotMatch(long, /45 秒|最后3公里/);
    const easy = render('19395075517'), streak = render('19329411284');
    assert.match(easy, /9 公里轻松跑，平均心率 135/);
    assert.doesNotMatch(easy, /接下来做什么|累计负荷偏高/);
    assert.match(streak, /130 bpm。.*?第 9 天/);
    assert.match(streak, /接下来做什么.*?223 点.*?1.38 倍/);
  });
}

test('a progression with its first change at 8 km is not called ten-kilometer steps', () => {
  const base = sample('20400849331').activity;
  const splits = base.splits_metric.map((split, index) => {
    const seconds = index < 8 ? 360 : index < 20 ? 345 : 320;
    return { ...split, moving_time: seconds, elapsed_time: seconds, average_speed: 1000 / seconds };
  });
  const total = splits.reduce((n, s) => n + s.moving_time, 0);
  const result = firstScreen({ activity: { ...base, splits_metric: splits, average_speed: base.distance / total, moving_time: total, elapsed_time: total } });
  assert.doesNotMatch(result, /每 10 公里提速/);
  assert.match(result, /对比开头和末尾各 6 公里：后程比前段快 40 秒/);
});

test('an easy run without heart rate does not get an unsupported positive verdict', () => {
  const base = sample('19395075517').activity;
  const result = firstScreen({ activity: { ...base, has_heartrate: false, average_heartrate: undefined,
    splits_metric: base.splits_metric.map(s => ({ ...s, average_heartrate: undefined })) } });
  assert.match(result, /待判断.*?9 公里跑步/);
  assert.doesNotMatch(result, /良好|平均心率|接下来做什么/);
});

test('short trail with full altitude reports the split count, not missing altitude', () => {
  const distances = Array.from({ length: 101 }, (_, i) => i * 50);
  const activity = { ...sample('19395075517').activity, name: '短途越野赛', workout_type: 1,
    distance: 5000, moving_time: 2300, elapsed_time: 2300, total_elevation_gain: 200,
    splits_metric: Array.from({ length: 5 }, (_, i) => ({split: i+1, distance: 1000, moving_time: 460, elapsed_time: 460})) };
  const streams = { distance: { data: distances }, altitude: { data: distances.map(d => d * .04) } };
  const result = firstScreen({ activity }, { streams });
  assert.match(result, /待判断.*?累计爬升 200 米.*?5 个可比较的公里分段/);
  assert.doesNotMatch(result, /海拔覆盖不足/);
  assert.match(firstScreen({ activity }), /海拔覆盖不足/);
  assert.match(firstScreen({ activity }, { streams, locale: 'en' }), /Only 5 full-length splits/);
});

test('trail takeaway leads with the change in grade-adjusted pace, supported by comparable HR', () => {
  const base = sample('19395075517').activity;
  const distances = Array.from({ length: 181 }, (_, i) => i * 50);
  const splits = base.splits_metric.map((split, i) => {
    const seconds = i < 6 ? 400 : 475;
    return { ...split, moving_time: seconds, elapsed_time: seconds, average_speed: 1000 / seconds, average_heartrate: i < 6 ? 148 : 160 };
  });
  const total = splits.reduce((sum, s) => sum + s.moving_time, 0);
  const activity = { ...base, name: '山径越野赛', workout_type: 1, moving_time: total, elapsed_time: total,
    average_speed: base.distance / total, total_elevation_gain: 360, splits_metric: splits };
  const streams = { distance: { data: distances }, altitude: { data: distances.map(d => d * .04) } };
  for (const provider of [false, true]) {
    const result = firstScreen({ activity }, { streams, provider });
    assert.match(result, /完成得怎么样.*?需改进.*?后段等强配速明显下降/);
    assert.match(result, /第 1–3 公里.*?第 7–9 公里.*?慢约 19%.*?高 12 bpm/);
    assert.doesNotMatch(result, /整体完成得不错|应结合爬升|间歇结构/);
  }
});

function makeTrainingLoadContext(load) {
  if (!load) return undefined;
  return {
    activityLoad: load.activityLoad,
    maxHeartRate: 182,
    summary: {
      current7DayLoad: load.current7DayLoad,
      previous7DayLoad: load.previous7DayLoad,
      averageWeeklyLoad: load.averageWeeklyLoad,
      loadRatio: load.loadRatio,
      changePercent: load.changePercent,
      state: load.state,
      changeReliability: load.changeReliability,
      heartRateCoverage: 100,
      latestRunDaysAgo: 0,
      consecutiveRunDays: load.consecutiveRunDays,
      weeks: [],
    },
  };
}

function assertPatterns(text, patterns = [], message) {
  for (const pattern of patterns) assert.match(text, pattern, message);
}

function assertExcludedPatterns(text, patterns = [], message) {
  for (const pattern of patterns) assert.doesNotMatch(text, pattern, message);
}

for (const regressionCase of AI_SEMANTIC_REGRESSION_CASES) {
  test(`${regressionCase.id}: ${regressionCase.title}`, () => {
    const profile = makeProfile();
    const baseClassification = classifyActivity(
      regressionCase.activity,
      profile.paceZones,
      'medium',
      176
    );
    const classification = adjustClassificationForTrainingStress(
      regressionCase.activity,
      profile,
      baseClassification,
      makeTrainingLoadContext(regressionCase.trainingLoad)
    );
    const analysis = generateFallbackAnalysis(
      regressionCase.activity,
      profile,
      classification,
      'zh'
    );
    const expected = regressionCase.expected;
    const label = `activity ${regressionCase.id}`;

    if (expected.workoutType) assert.equal(classification.workoutType, expected.workoutType, label);
    if (expected.intensity) assert.equal(classification.intensity, expected.intensity, label);
    if (expected.alternatingRepCount !== undefined) {
      assert.equal(classification.structure.alternatingRepCount, expected.alternatingRepCount, label);
    }
    if (expected.minimumRecoveryHours !== undefined) {
      assert.equal(classification.loadAdjustment.minimumRecoveryHours, expected.minimumRecoveryHours, label);
    }

    if (expected.keyEffort === null) {
      assert.equal(
        getKeySustainedEffort(regressionCase.activity, profile.paceZones.marathon.max),
        null,
        label
      );
    }
    if (expected.primaryPersonalRecord) {
      assert.equal(getPrimaryPersonalRecord(regressionCase.activity)?.name, expected.primaryPersonalRecord, label);
      assert.equal(getActivityPersonalRecords(regressionCase.activity).length, expected.personalRecordCount, label);
    }
    if (expected.longRunPattern || expected.longRunMethod) {
      const longRun = getLongRunAssessment(regressionCase.activity);
      assert.ok(longRun, label);
      if (expected.longRunPattern) assert.equal(longRun.pattern, expected.longRunPattern, label);
      if (expected.longRunMethod) assert.equal(longRun.analysisMethod, expected.longRunMethod, label);
    }
    if (expected.racePattern || expected.raceQuality) {
      const race = getRaceExecutionAssessment(regressionCase.activity);
      assert.ok(race, label);
      if (expected.racePattern) assert.equal(race.pattern, expected.racePattern, label);
      if (expected.raceQuality) assert.equal(race.quality, expected.raceQuality, label);
    }

    assertPatterns(analysis.summary, expected.summaryIncludes, label);
    assertExcludedPatterns(analysis.summary, expected.summaryExcludes, label);
    assertPatterns(analysis.executionSummary, expected.executionIncludes, label);
    assertExcludedPatterns(analysis.executionSummary, expected.executionExcludes, label);
  });
}
