import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const tempDir = path.join(os.tmpdir(), 'runblue-aiPrompt-test');
mkdirSync(tempDir, { recursive: true });

function compileLibFile(sourceFile, outputFile) {
  const sourcePath = path.resolve(sourceFile);
  const source = readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  writeFileSync(path.join(tempDir, outputFile), compiled);
}

compileLibFile('src/lib/weather.ts', 'weather.js');
compileLibFile('src/lib/activityAchievements.ts', 'activityAchievements.js');
compileLibFile('src/lib/activityHighlights.ts', 'activityHighlights.js');
compileLibFile('src/lib/raceExecution.ts', 'raceExecution.js');
compileLibFile('src/lib/trailAnalysis.ts', 'trailAnalysis.js');
compileLibFile('src/lib/heartRateZones.ts', 'heartRateZones.js');
compileLibFile('src/lib/aiPrompt.ts', 'aiPrompt.js');

writeFileSync(
  path.join(tempDir, 'trainingAnalysis.js'),
  `exports.formatPace = function formatPace(secondsPerKm) {
    const total = Math.round(secondsPerKm || 0);
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return minutes + "'" + String(seconds).padStart(2, "0") + '"';
  };
  exports.formatTime = function formatTime(seconds) {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    if (hrs > 0) return hrs + ':' + String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
    return mins + ':' + String(secs).padStart(2, '0');
  };
  exports.getWorkoutTypeLabel = function getWorkoutTypeLabel(workoutType, locale) {
    const zh = {
      race: '比赛',
      interval: '间歇',
      fartlek: '法特莱克',
      threshold: '阈值跑',
      tempo: '节奏跑',
      progression: '渐进跑',
      'long-run': '长距离',
      workout: '训练',
      easy: '轻松跑',
      recovery: '恢复跑',
      hill: '坡跑',
      treadmill: '跑步机',
      mixed: '混合训练',
      unknown: '未识别',
    };
    const en = {
      race: 'Race',
      interval: 'Interval',
      fartlek: 'Fartlek',
      threshold: 'Threshold',
      tempo: 'Tempo',
      progression: 'Progression',
      'long-run': 'Long run',
      workout: 'Workout',
      easy: 'Easy run',
      recovery: 'Recovery run',
      hill: 'Hill workout',
      treadmill: 'Treadmill run',
      mixed: 'Mixed workout',
      unknown: 'Unclassified',
    };
    return locale && locale.startsWith('en') ? en[workoutType] : zh[workoutType];
  };`
);

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === '@/types') return {};
  if (request === './trainingAnalysis') return require(path.join(tempDir, 'trainingAnalysis.js'));
  if (request === './weather') return require(path.join(tempDir, 'weather.js'));
  if (request === './activityAchievements') return require(path.join(tempDir, 'activityAchievements.js'));
  if (request === './activityHighlights') return require(path.join(tempDir, 'activityHighlights.js'));
  if (request === './heartRateZones') return require(path.join(tempDir, 'heartRateZones.js'));
  return originalLoad.call(this, request, parent, isMain);
};

test.after(() => {
  Module._load = originalLoad;
});

const { buildProfessionalPrompt } = require(path.join(tempDir, 'aiPrompt.js'));

test('trail race prompt uses climbing and terrain-adjusted effort without road split verdicts', () => {
  const activity = makeActivity({
    id: 20991619385,
    name: '秋季越野挑战',
    distance: 2000,
    moving_time: 900,
    total_elevation_gain: 120,
    splits_metric: [
      { split: 1, distance: 1000, moving_time: 500, elevation_difference: 100 },
      { split: 2, distance: 1000, moving_time: 400, elevation_difference: -100 },
    ],
  });
  const distances = Array.from({ length: 41 }, (_, index) => index * 50);
  const altitudes = distances.map((distance) => distance <= 1000 ? 100 + distance * 0.1 : 200 - (distance - 1000) * 0.1);
  const prompt = buildProfessionalPrompt(
    activity,
    { distance: { data: distances }, altitude: { data: altitudes } },
    makeProfile(),
    makeClassification({ isRace: true, isTrail: true, raceType: '越野赛', workoutType: 'race', intensity: 'extreme' }),
    'zh'
  );
  assert.match(prompt, /依据：用户确认/);
  assert.match(prompt, /第 1 公里：爬升 100 米、下降 0 米/);
  assert.match(prompt, /第 2 公里：爬升 0 米、下降 100 米/);
  assert.match(prompt, /估算等强配速/);
  assert.match(prompt, /并非 Strava 官方 GAP/);
  assert.doesNotMatch(prompt, /比赛前后半程|全马后半程只慢约 5 分钟|历史平均配速/);
});

test('trail race prompt does not fabricate equivalent pace without altitude stream', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity({ name: '越野赛', distance: 2000, moving_time: 900, total_elevation_gain: 120 }),
    null,
    makeProfile(),
    makeClassification({ isRace: true, isTrail: true, raceType: '越野赛', workoutType: 'race', intensity: 'extreme' }),
    'zh'
  );
  assert.match(prompt, /无法可靠估算等强配速，禁止编造/);
  assert.doesNotMatch(prompt, /等效平路距离/);
});

test('32 km prompt uses detected phases without assuming a race simulation', () => {
  const splits = Array.from({ length: 32 }, (_, index) => {
    const pace = index < 10 ? 360 : index < 20 ? 345 : index < 30 ? 330 : 285;
    return {
      split: index + 1,
      distance: 1000,
      moving_time: pace,
      elapsed_time: pace,
      average_speed: 1000 / pace,
      average_heartrate: index < 10 ? 140 : index < 20 ? 148 : 156,
    };
  });
  const prompt = buildProfessionalPrompt(
    makeActivity({
      name: 'Long run',
      distance: 32_000,
      moving_time: splits.reduce((sum, split) => sum + split.moving_time, 0),
      splits_metric: splits,
    }),
    null,
    makeProfile(),
    makeClassification({ workoutType: 'long-run', intensity: 'moderate', paceZone: 'E' }),
    'zh'
  );
  assert.match(prompt, /0–10 公里：6'00"\/km/);
  assert.match(prompt, /10–20 公里：5'45"\/km/);
  assert.match(prompt, /自适应阶段 20–32 公里：5'23"\/km/);
  assert.match(prompt, /高总量超长距离/);
  assert.match(prompt, /距离本身不能证明这是比赛模拟/);
  assert.match(prompt, /持续配速变化支持“前慢后快”结构/);
  assert.match(prompt, /全程匀速与前慢后快都属于完成良好/);
  assert.match(prompt, /不能将整堂课评价为“轻松”/);
  assert.match(prompt, /局部短距离快段也不能取代全程结论/);
  assert.doesNotMatch(prompt, /大概率为比赛专项模拟|完整 10 公里分段结构/);
});

test('long-run prompt follows non-round phase boundaries from the workout data', () => {
  const splits = Array.from({ length: 31 }, (_, index) => {
    const pace = index < 7 ? 360 : index < 22 ? 340 : 320;
    return {
      split: index + 1,
      distance: 1000,
      moving_time: pace,
      elapsed_time: pace,
      average_speed: 1000 / pace,
      average_heartrate: index < 7 ? 142 : index < 22 ? 150 : 158,
    };
  });
  const prompt = buildProfessionalPrompt(
    makeActivity({
      name: 'Adaptive long run',
      distance: 31_000,
      moving_time: splits.reduce((sum, split) => sum + split.moving_time, 0),
      splits_metric: splits,
    }),
    null,
    makeProfile(),
    makeClassification({ workoutType: 'long-run', intensity: 'moderate', paceZone: 'E' }),
    'zh'
  );

  assert.match(prompt, /自适应阶段 0–7 公里/);
  assert.match(prompt, /自适应阶段 7–22 公里/);
  assert.match(prompt, /自适应阶段 22–31 公里/);
  assert.doesNotMatch(prompt, /自适应阶段 0–10 公里/);
});

test('marathon race prompt uses race splits and never falls back to the 30 km training template', () => {
  const splits = Array.from({ length: 42 }, (_, index) => {
    const firstHalf = index < 21;
    const pace = firstHalf ? 295 : 309;
    return {
      split: index + 1,
      distance: 1000,
      moving_time: pace,
      elapsed_time: pace,
      average_speed: 1000 / pace,
      average_heartrate: firstHalf ? 158 : 164,
    };
  });
  splits.push({
    split: 43,
    distance: 666,
    moving_time: 199,
    elapsed_time: 199,
    average_speed: 666 / 199,
    average_heartrate: 164,
  });
  const prompt = buildProfessionalPrompt(
    makeActivity({
      id: 16399915541,
      name: '2025湖州马拉松',
      workout_type: 1,
      distance: 42_666,
      moving_time: 12_883,
      elapsed_time: 12_883,
      average_heartrate: 161.2,
      max_heartrate: 169,
      splits_metric: splits,
    }),
    null,
    makeProfile(),
    makeClassification({
      isRace: true,
      raceType: '马拉松',
      workoutType: 'race',
      intensity: 'extreme',
    }),
    'zh'
  );

  assert.match(prompt, /比赛前后半程/);
  assert.match(prompt, /控制良好的正分割/);
  assert.match(prompt, /全马后半程只慢约 5 分钟仍属于非常出色的控制/);
  assert.doesNotMatch(prompt, /高总量超长距离|长距离训练模板.*执行评价/);
});

function makeActivity(overrides = {}) {
  return {
    id: 1,
    name: 'Track workout',
    distance: 7600,
    moving_time: 2500,
    elapsed_time: 2520,
    total_elevation_gain: 12,
    type: 'Run',
    sport_type: 'Run',
    start_date: '2026-01-01T00:00:00Z',
    start_date_local: '2026-01-01T08:00:00Z',
    average_speed: 3.04,
    max_speed: 5,
    has_heartrate: true,
    average_heartrate: 168,
    max_heartrate: 182,
    average_temp: 18,
    map: { id: '1', polyline: null, summary_polyline: null },
    laps: [
      { distance: 1600, moving_time: 520 },
      { distance: 400, moving_time: 88 },
      { distance: 200, moving_time: 82 },
      { distance: 400, moving_time: 87 },
      { distance: 200, moving_time: 80 },
      { distance: 1600, moving_time: 560 },
    ],
    splits_metric: [
      { distance: 1000, moving_time: 360, elapsed_time: 360, elevation_difference: 0, split: 1, average_speed: 2.77 },
      { distance: 1000, moving_time: 320, elapsed_time: 320, elevation_difference: 0, split: 2, average_speed: 3.12 },
      { distance: 1000, moving_time: 355, elapsed_time: 355, elevation_difference: 0, split: 3, average_speed: 2.81 },
    ],
    ...overrides,
  };
}

function makeProfile(overrides = {}) {
  return {
    estimatedPBs: { '1k': 230, '3k': 760, '5k': 1260, '10k': 2650, '21k': 6200, '42k': 13200, reliability: 'high', sources: { '5k': 'actual', '10k': 'actual' } },
    paceZones: {
      easy: { min: 320, max: 360, description: 'easy' },
      marathon: { min: 285, max: 310, description: 'marathon' },
      threshold: { min: 255, max: 270, description: 'threshold' },
      interval: { min: 240, max: 252, description: 'interval' },
      repetition: { min: 225, max: 238, description: 'repetition' },
    },
    patterns: {
      typicalEasyRunDistance: 8000,
      typicalLongRunDistance: 18000,
      typicalWeekDistance: 50000,
      avgRunsPerWeek: 5,
      hasIntervalWorkouts: true,
      hasTempoWorkouts: true,
      hasLongRuns: true,
      hasRaceActivities: false,
      workoutTypeCounts: { interval: 2, easy: 6, 'long-run': 2 },
      trainingDeficiencies: ['训练结构均衡'],
    },
    physiologyMetrics: {},
    recentLoad: [
      { week: '2026-W1', totalDistance: 42000, totalTime: 14000, runs: 4, avgIntensity: 6 },
      { week: '2026-W2', totalDistance: 50000, totalTime: 16000, runs: 5, avgIntensity: 6 },
    ],
    similarStats: {
      count: 3,
      strictCount: 3,
      avgPace: 4.5,
      bestPace: 4.1,
      avgDistance: 7000,
      yourPaceRank: 70,
      trendDirection: 'improving',
      recentAvgPace: 4.4,
      olderAvgPace: 4.6,
      comparisonMode: 'strict',
      sampleConfidence: 'low',
    },
    thermalStats: null,
    totalRunsAnalyzed: 50,
    dateRange: { start: '2025-01-01', end: '2026-01-01' },
    ...overrides,
  };
}

function makeClassification(overrides = {}) {
  return {
    isRace: false,
    raceType: null,
    intensity: 'hard',
    paceZone: 'I',
    paceZoneConfidence: 'high',
    paceZoneExactMatch: true,
    paceZoneGapSeconds: 0,
    workoutType: 'interval',
    workoutTypeConfidence: 'high',
    workoutTypeEvidence: ['6 laps with 4 short reps', 'warmup/cooldown pattern detected'],
    structure: {
      source: 'laps',
      lapCount: 6,
      medianLapDistance: 400,
      shortRepCount: 4,
      fastRepCount: 2,
      recoveryRepCount: 2,
      hasWarmup: true,
      hasCooldown: true,
      splitPattern: 'interval',
      paceVariability: 0.18,
    },
    ...overrides,
  };
}

test('buildProfessionalPrompt uses ability-based zones and workout-type guidance', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity(),
    { distance: { type: 'distance', data: [0, 7600], series_type: 'distance', original_size: 2, resolution: 'high' } },
    makeProfile(),
    makeClassification(),
    'en',
    { height: 178, weight: 68 },
    176
  );

  assert.match(prompt, /Ability-based zone from the athlete profile:/);
  assert.match(prompt, /Do NOT use generic absolute pace cutoffs/);
  assert.match(prompt, /Workout-Type Coaching Rules/);
  assert.match(prompt, /average pace is a secondary metric/);
  assert.match(prompt, /Data Confidence/);
  assert.match(prompt, /Sample size is small/);
});

test('buildProfessionalPrompt explains alternating reps and separates execution from classification', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity(),
    null,
    makeProfile(),
    makeClassification({
      structure: {
        source: 'laps',
        lapCount: 9,
        medianLapDistance: 780,
        shortRepCount: 9,
        fastRepCount: 4,
        recoveryRepCount: 3,
        alternatingRepCount: 4,
        alternatingRecoveryCount: 3,
        alternatingStartLap: 2,
        alternatingEndLap: 8,
        workPaceAverage: 271.4,
        recoveryPaceAverage: 329,
        workPaceSpread: 27.2,
        workPaceFade: 12.9,
        hasWarmup: true,
        hasCooldown: true,
        splitPattern: 'interval',
        paceVariability: 0.13,
      },
    }),
    'zh'
  );

  assert.match(prompt, /第 2\/4\/6\/8 圈为 4 个快段/);
  assert.match(prompt, /快段极差 27 秒\/公里/);
  assert.match(prompt, /executionSummary 回答的是“完成得怎么样”/);
  assert.match(prompt, /禁止出现“被识别为\/判定为\/置信度”/);
  assert.match(prompt, /强度与完成质量必须分开表达/);
  assert.match(prompt, /轻松强度可以完成得很到位，高强度也可以完成得很到位/);
  assert.match(prompt, /不要用评分代替发现/);
});

test('buildProfessionalPrompt keeps ordinary long runs from becoming default M-pace workouts', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity({
      distance: 18010,
      moving_time: 6042,
      average_speed: 2.98,
    }),
    null,
    makeProfile(),
    makeClassification({
      intensity: 'moderate',
      paceZone: 'E',
      paceZoneConfidence: 'medium',
      workoutType: 'long-run',
      workoutTypeConfidence: 'medium',
      workoutTypeEvidence: ['distance exceeds typical long-run threshold'],
      structure: {
        source: 'splits',
        lapCount: 0,
        medianLapDistance: null,
        shortRepCount: 0,
        fastRepCount: 0,
        recoveryRepCount: 0,
        hasWarmup: true,
        hasCooldown: true,
        splitPattern: 'steady',
        paceVariability: 0.04,
      },
    }),
    'zh',
    { height: 178, weight: 68 },
    176
  );

  assert.match(prompt, /不要把普通长距离自动改造成 M 配速质量课/);
  assert.match(prompt, /不要默认建议 M 配速结尾或 M 配速穿插/);
  assert.match(prompt, /精确饮水\/电解质量不是必须项/);
  assert.match(prompt, /不要写“目标配速”/);
});

test('buildProfessionalPrompt tells the model to acknowledge uncertainty when evidence is weak', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity({ laps: undefined, splits_metric: undefined, has_heartrate: false, average_heartrate: undefined }),
    null,
    makeProfile({ similarStats: null }),
    makeClassification({
      paceZone: 'unknown',
      paceZoneConfidence: 'low',
      paceZoneExactMatch: false,
      paceZoneGapSeconds: null,
      workoutType: 'unknown',
      workoutTypeConfidence: 'low',
      workoutTypeEvidence: ['insufficient workout-structure evidence'],
      structure: {
        source: 'basic',
        lapCount: 0,
        medianLapDistance: null,
        shortRepCount: 0,
        fastRepCount: 0,
        recoveryRepCount: 0,
        hasWarmup: false,
        hasCooldown: false,
        splitPattern: 'unknown',
        paceVariability: null,
      },
    }),
    'zh',
    undefined,
    null
  );

  assert.match(prompt, /数据置信度/);
  assert.match(prompt, /缺失证据/);
  assert.match(prompt, /最佳判断/);
  assert.match(prompt, /必须在 summary 中直接说明/);
});

test('buildProfessionalPrompt asks for a concise complete summary', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity(),
    null,
    makeProfile(),
    makeClassification(),
    'zh'
  );

  assert.match(prompt, /先给最重要的结果和证据/);
  assert.match(prompt, /一句话足够就停止/);
  assert.match(prompt, /没有就返回空数组/);
  assert.doesNotMatch(prompt, /至少20字|60-120字|80-200字/);
});

test('buildProfessionalPrompt tells the model not to overstate nearest-zone hints', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity(),
    null,
    makeProfile({ estimatedPBs: { '1k': 0, '3k': 0, '5k': 1800, '10k': 0, '21k': 0, '42k': 0, reliability: 'low', sources: { '5k': 'estimated' } } }),
    makeClassification({
      paceZone: 'T',
      paceZoneConfidence: 'low',
      paceZoneExactMatch: false,
      paceZoneGapSeconds: 8,
      workoutType: 'tempo',
      workoutTypeConfidence: 'low',
      workoutTypeEvidence: ['pace is 8s/km slower than estimated threshold zone'],
    }),
    'zh'
  );

  assert.match(prompt, /最近区间提示/);
  assert.match(prompt, /软提示/);
  assert.match(prompt, /禁止表述为“落在该区间”/);
});

test('buildProfessionalPrompt localizes confidence labels in Chinese prompts', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity(),
    null,
    makeProfile(),
    makeClassification({
      workoutType: 'recovery',
      workoutTypeConfidence: 'medium',
      paceZone: 'unknown',
      paceZoneConfidence: 'low',
    }),
    'zh',
    undefined,
    176
  );

  assert.match(prompt, /主训练类型: 恢复跑（置信度: 中等）/);
  assert.doesNotMatch(prompt, /置信度: medium/);
  assert.doesNotMatch(prompt, /置信度low|置信度medium|置信度high/);
});

test('buildProfessionalPrompt keeps generic Strava workouts evidence-based', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity({ workout_type: 3 }),
    null,
    makeProfile(),
    makeClassification({
      workoutType: 'workout',
      workoutTypeConfidence: 'high',
      workoutTypeEvidence: ['Strava workout_type=3'],
    }),
    'zh'
  );

  assert.match(prompt, /主训练类型: 训练/);
  assert.match(prompt, /不要凭空编造间歇、节奏或阈值目标/);
  assert.match(prompt, /只有圈数、分段、配速或心率提供证据时才能继续推断子类型/);
});

test('buildProfessionalPrompt treats muggy but not hot weather as minor context', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity({
      average_temp: 21,
      description: 'Humidity 77%',
    }),
    null,
    makeProfile(),
    makeClassification({
      workoutType: 'recovery',
      workoutTypeConfidence: 'medium',
    }),
    'zh',
    undefined,
    176
  );

  assert.match(prompt, /热环境判断: 偏闷或偏暖/);
  assert.match(prompt, /只带来轻度的闷热负担/);
  assert.match(prompt, /不要直接写成“热应激”/);
});

test('buildProfessionalPrompt prioritizes the athlete personal same-temperature baseline', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity({ average_temp: 32, moving_time: 2640, average_heartrate: 150 }),
    null,
    makeProfile({
      thermalStats: {
        count: 6,
        currentTemperature: 32,
        averageTemperature: 31.5,
        averagePaceSeconds: 345,
        paceDifferenceSeconds: 3,
        averageHeartRate: 148,
        heartRateDifference: 2,
        sampleConfidence: 'medium',
      },
    }),
    makeClassification({ workoutType: 'easy', intensity: 'easy', paceZone: 'E' }),
    'zh',
    undefined,
    176
  );

  assert.match(prompt, /个人同温训练基线/);
  assert.match(prompt, /6 次相近训练，平均温度 31.5°C/);
  assert.match(prompt, /本次慢 3 秒\/公里/);
  assert.match(prompt, /本次高 2 bpm/);
  assert.match(prompt, /应视为高温下的正常表现，不要写成能力下降/);
});

test('buildProfessionalPrompt makes a hot-weather personal best the primary outcome', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity({
      distance: 12020,
      moving_time: 3588,
      description: 'Temperature 30.2°C, Feels like 33.1°C, Humidity 70%',
      best_efforts: [
        { name: '5K', distance: 5000, elapsed_time: 1254, pr_rank: 1 },
        { name: '1K', distance: 1000, elapsed_time: 238, pr_rank: 2 },
      ],
    }),
    null,
    makeProfile(),
    makeClassification({ workoutType: 'workout', paceZone: 'M' }),
    'zh'
  );

  assert.match(prompt, /本次刷新个人最佳/);
  assert.match(prompt, /5K: 20:54（个人最佳，第1名）/);
  assert.doesNotMatch(prompt, /1K: 3:58（个人最佳/);
  assert.match(prompt, /summary 前两句必须直接写出最重要的 PB/);
  assert.match(prompt, /PB 出现在明显热应激下/);
  assert.match(prompt, /把高温高湿作为一级训练变量/);
  assert.match(prompt, /配速\/心率解读、实际训练刺激和恢复成本/);
});

test('buildProfessionalPrompt promotes a standout continuous 5K block even without a PB', () => {
  const splits = [305, 292, 258, 253, 250, 255, 209, 325, 359, 338, 342, 300]
    .map((movingTime, index) => ({
      split: index + 1,
      distance: 1000,
      moving_time: movingTime,
      elapsed_time: movingTime + (index === 6 ? 55 : 0),
      average_speed: 1000 / movingTime,
      average_heartrate: [134, 150, 162, 170, 174, 176, 156, 162, 153, 156, 160, 164][index],
      elevation_difference: 0,
    }));
  const prompt = buildProfessionalPrompt(
    makeActivity({
      distance: 12020,
      moving_time: 3588,
      elapsed_time: 4124,
      description: 'Temperature 30.2°C, Feels like 33.1°C, Humidity 70%',
      splits_metric: splits,
      best_efforts: [
        { name: '5K', distance: 5000, moving_time: 1225, elapsed_time: 1280, pr_rank: null },
      ],
    }),
    null,
    makeProfile(),
    makeClassification({ workoutType: 'workout', paceZone: 'M' }),
    'zh'
  );

  assert.match(prompt, /本次核心连续质量段/);
  assert.match(prompt, /第3-7公里: 连续 5 km，移动用时 20:25，平均配速 4'05"\/km/);
  assert.match(prompt, /比全程平均配速快 5[34] 秒\/公里/);
  assert.match(prompt, /100% 的距离本身达到 M 区或更快/);
  assert.match(prompt, /官方最佳区间用时为 21:20/);
  assert.match(prompt, /即使它不是 PB/);
  assert.match(prompt, /明显热应激下，应明确提高对表现含金量的评价/);
});

test('buildProfessionalPrompt does not promote a relatively faster 3K that remains slower than M pace', () => {
  const splitPaces = [410, 405, 400, 395, 390, 350, 350, 350, 415];
  const prompt = buildProfessionalPrompt(
    makeActivity({
      distance: 9000,
      moving_time: 3465,
      description: 'Temperature 29°C, Feels like 33.7°C, Humidity 94%',
      splits_metric: splitPaces.map((movingTime, index) => ({
        split: index + 1,
        distance: 1000,
        moving_time: movingTime,
        elapsed_time: movingTime,
        average_speed: 1000 / movingTime,
        elevation_difference: 0,
      })),
    }),
    null,
    makeProfile(),
    makeClassification({ workoutType: 'easy', paceZone: 'E', intensity: 'easy' }),
    'zh'
  );

  assert.doesNotMatch(prompt, /## 本次核心连续质量段/);
  assert.doesNotMatch(prompt, /第6-8公里: 连续 3 km/);
  assert.match(prompt, /个人 M 区慢端（5'10"\/km）/);
  assert.match(prompt, /轻松区间内的普通提速硬造成本次亮点/);
});

test('buildProfessionalPrompt does not promote a block whose average is pulled up by isolated surges', () => {
  const splitPaces = [420, 330, 330, 330, 250, 250, 420, 420];
  const prompt = buildProfessionalPrompt(
    makeActivity({
      distance: 8000,
      moving_time: splitPaces.reduce((sum, pace) => sum + pace, 0),
      splits_metric: splitPaces.map((movingTime, index) => ({
        split: index + 1,
        distance: 1000,
        moving_time: movingTime,
        elapsed_time: movingTime,
        average_speed: 1000 / movingTime,
        elevation_difference: 0,
      })),
    }),
    null,
    makeProfile(),
    makeClassification({ workoutType: 'easy', paceZone: 'E', intensity: 'easy' }),
    'zh'
  );

  assert.doesNotMatch(prompt, /## 本次核心连续质量段/);
  assert.doesNotMatch(prompt, /第2-6公里: 连续 5 km/);
  assert.match(prompt, /至少 80% 的区间距离也必须各自达到该门槛/);
  assert.match(prompt, /被个别短促加速拉快的平均值/);
});

test('buildProfessionalPrompt separates current heat cost from cumulative recovery', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity({
      distance: 8000,
      moving_time: 2560,
      description: 'Temperature 30°C, Feels like 33°C, Humidity 78%',
    }),
    null,
    makeProfile(),
    makeClassification({
      workoutType: 'recovery',
      workoutTypeConfidence: 'low',
      intensity: 'moderate',
      paceZone: 'E',
      loadAdjustment: {
        applied: true,
        baseIntensity: 'easy',
        adjustedIntensity: 'moderate',
        sessionEffortControlled: false,
        cumulativeLoadConcern: 'high',
        thermalSeverity: 'heat-stress',
        paceContext: 'upper-easy',
        paceSecondsPerKm: 320,
        easyFastBoundarySeconds: 331,
        sameTemperaturePaceDeltaSeconds: -18,
        recentVolumeChangePercent: 269,
        recentVolumeRatio: 3.69,
        activityTrainingLoad: 40,
        current7DayTrainingLoad: 223,
        previous7DayTrainingLoad: 56,
        averageWeeklyTrainingLoad: 162,
        trainingLoadChangePercent: 298,
        trainingLoadChangeReliable: false,
        trainingLoadRatio: 1.38,
        trainingLoadState: 'high',
        trainingLoadHeartRateCoverage: 100,
        activityTrainingLoadSharePercent: 18,
        activityTrainingLoadPerHour: 45,
        relativeEffort: 42,
        averageHeartRatePercentMax: 92,
        consecutiveRunDays: 9,
        minimumRecoveryHours: 36,
      },
    }),
    'zh'
  );

  assert.match(prompt, /本次单次强度校正/);
  assert.match(prompt, /滚动训练负荷（与统计页同口径）/);
  assert.match(prompt, /本次活动: 40 负荷点（占近 7 天负荷的 18%）/);
  assert.match(prompt, /近 7 天: 223 点；上一个 7 天: 56 点；前 3 周均值: 162 点/);
  assert.match(prompt, /上一个 7 天基数过小，环比百分比置信度低；禁止引用或强调这个百分比/);
  assert.match(prompt, /相对前 3 周均值: 1.38 倍/);
  assert.match(prompt, /负荷状态: 负荷偏高；心率覆盖率: 100%/);
  assert.match(prompt, /截至本次已连续跑步 9 天/);
  assert.match(prompt, /本次 Relative Effort: 42/);
  assert.match(prompt, /本次均配: 5'20"\/km；个人配速位置: E 区较快一侧/);
  assert.match(prompt, /平均心率达到档案最大心率的 92%/);
  assert.match(prompt, /本次训练负荷密度: 45 点\/小时/);
  assert.match(prompt, /本次强度与累计恢复状态是两个不同结论/);
  assert.match(prompt, /这项校正来自本次训练本身，不来自滚动负荷/);
  assert.match(prompt, /把强度校正为至少“适中”/);
  assert.match(prompt, /建议恢复不得少于 36h/);
  assert.doesNotMatch(prompt, /\+298%/);
});

test('buildProfessionalPrompt preserves a controlled easy-session verdict under high cumulative load', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity({
      distance: 8010,
      moving_time: 3053,
      average_heartrate: 130,
      suffer_score: 21,
      description: 'Temperature 30.8°C, Feels like 35.7°C, Humidity 67%',
    }),
    null,
    makeProfile(),
    makeClassification({
      workoutType: 'recovery',
      workoutTypeConfidence: 'high',
      intensity: 'easy',
      paceZone: 'E',
      loadAdjustment: {
        applied: false,
        baseIntensity: 'easy',
        adjustedIntensity: 'easy',
        sessionEffortControlled: true,
        cumulativeLoadConcern: 'high',
        thermalSeverity: 'heat-stress',
        paceContext: 'relaxed-easy',
        paceSecondsPerKm: 381,
        easyFastBoundarySeconds: 331,
        sameTemperaturePaceDeltaSeconds: null,
        recentVolumeChangePercent: null,
        recentVolumeRatio: 1.1,
        activityTrainingLoad: 21,
        current7DayTrainingLoad: 223,
        previous7DayTrainingLoad: 56,
        averageWeeklyTrainingLoad: 162,
        trainingLoadChangePercent: 298,
        trainingLoadChangeReliable: false,
        trainingLoadRatio: 1.38,
        trainingLoadState: 'high',
        trainingLoadHeartRateCoverage: 100,
        activityTrainingLoadSharePercent: 9,
        relativeEffort: 21,
        consecutiveRunDays: 9,
        minimumRecoveryHours: 24,
      },
    }),
    'zh'
  );

  assert.match(prompt, /系统判定：本次单次努力受控/);
  assert.match(prompt, /必须先明确肯定本次执行，再讨论累计恢复压力/);
  assert.match(prompt, /不得单独把一次受控轻松跑改判为适中或高强度/);
  assert.doesNotMatch(prompt, /本次热环境强度校正/);
});

test('buildProfessionalPrompt avoids target-pace and BMI nutrition prescriptions for recovery runs', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity({
      distance: 6740,
      moving_time: 2396,
      average_heartrate: 133,
      max_heartrate: 151,
    }),
    null,
    makeProfile(),
    makeClassification({
      intensity: 'easy',
      paceZone: 'E',
      paceZoneConfidence: 'medium',
      workoutType: 'recovery',
      workoutTypeConfidence: 'low',
      workoutTypeEvidence: ['easy pace with low aerobic heart rate'],
      structure: {
        source: 'splits',
        lapCount: 0,
        medianLapDistance: null,
        shortRepCount: 0,
        fastRepCount: 0,
        recoveryRepCount: 0,
        hasWarmup: false,
        hasCooldown: false,
        splitPattern: 'steady',
        paceVariability: 0.05,
      },
    }),
    'zh',
    { height: 180, weight: 68 },
    176
  );

  assert.match(prompt, /不要把轻松\/恢复跑配速写成“目标配速”/);
  assert.match(prompt, /不要根据 BMI 推导表现结论/);
  assert.match(prompt, /不要给出精确到克数的营养处方/);
  assert.match(prompt, /不要给出精确到克数的碳水\/蛋白建议/);
  assert.match(prompt, /不要仅凭心率变化诊断脱水/);
  assert.match(prompt, /补水建议保持定性/);
});

test('buildProfessionalPrompt uses Strava max-HR zones while keeping LTHR separate', () => {
  const prompt = buildProfessionalPrompt(
    makeActivity(),
    null,
    makeProfile(),
    makeClassification(),
    'zh',
    undefined,
    176,
    undefined,
    182
  );

  assert.match(prompt, /Strava 同款，基于最大心率/);
  assert.match(prompt, /Z1 恢复: 0-118 bpm/);
  assert.match(prompt, /Z2 耐力: 119-147 bpm/);
  assert.match(prompt, /Z3 节奏: 148-162 bpm/);
  assert.match(prompt, /Z4 阈值: 163-177 bpm/);
  assert.match(prompt, /Z5 无氧: ≥ 178 bpm/);
  assert.match(prompt, /LTHR 参考值: 176 bpm/);
});
