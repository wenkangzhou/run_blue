import type { ActivitySplit, StravaActivity } from '@/types';
import { getPrimaryPersonalRecord } from './activityAchievements';

export type RaceExecutionPattern =
  | 'negative-split'
  | 'even-split'
  | 'controlled-positive-split'
  | 'isolated-disruption'
  | 'late-fade'
  | 'marked-late-fade'
  | 'unknown';

export interface RaceSplitAnomaly {
  kilometer: number;
  paceSecondsPerKm: number;
  slowerThanAverageSecondsPerKm: number;
  recoveredAfterward: boolean;
  inSecondHalf: boolean;
  excessSeconds: number;
}

export interface RaceExecutionAssessment {
  pattern: RaceExecutionPattern;
  quality: 'excellent' | 'good' | 'fair' | 'poor';
  analyzedDistanceMeters: number;
  averagePaceSecondsPerKm: number;
  firstHalfTimeSeconds: number;
  secondHalfTimeSeconds: number;
  splitDifferenceSeconds: number;
  adjustedSplitDifferenceSeconds: number;
  firstHalfPaceSecondsPerKm: number;
  secondHalfPaceSecondsPerKm: number;
  firstHalfHeartRate?: number;
  secondHalfHeartRate?: number;
  heartRateChange?: number;
  balancedPositiveSplitLimitSeconds: number;
  slowSection?: { start: number; end: number; pace: number; netRise?: number };
  anomalies: RaceSplitAnomaly[];
}

function isPositiveFinite(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function getValidSplits(splits: ActivitySplit[] | undefined): ActivitySplit[] {
  return (splits ?? [])
    .filter((split) => isPositiveFinite(split.distance) && isPositiveFinite(split.moving_time))
    .sort((a, b) => a.split - b.split);
}

function getBalancedPositiveSplitLimitSeconds(distanceMeters: number): number {
  if (distanceMeters >= 40_000) return 300;
  if (distanceMeters >= 20_000) return 180;
  if (distanceMeters >= 9_500) return 90;
  return 45;
}

interface HalfAccumulator {
  distance: number;
  time: number;
  heartRateTime: number;
  heartRateDuration: number;
}

function addSplitPortion(
  accumulator: HalfAccumulator,
  split: ActivitySplit,
  distance: number
) {
  if (distance <= 0) return;
  const fraction = distance / split.distance;
  const time = split.moving_time * fraction;
  accumulator.distance += distance;
  accumulator.time += time;
  if (isPositiveFinite(split.average_heartrate)) {
    accumulator.heartRateTime += split.average_heartrate * time;
    accumulator.heartRateDuration += time;
  }
}

function getAverageHeartRate(accumulator: HalfAccumulator): number | undefined {
  return accumulator.heartRateDuration > 0 && accumulator.heartRateDuration >= accumulator.time * 0.8
    ? accumulator.heartRateTime / accumulator.heartRateDuration
    : undefined;
}

function findRaceSplitAnomalies(
  splits: ActivitySplit[],
  averagePaceSecondsPerKm: number,
  halfDistanceMeters: number
): RaceSplitAnomaly[] {
  const anomalies: RaceSplitAnomaly[] = [];
  let distanceCursor = 0;
  splits.forEach((split, index) => {
    const splitMidpoint = distanceCursor + split.distance / 2;
    distanceCursor += split.distance;
    if (split.distance < 800) return;

    const pace = split.moving_time / split.distance * 1000;
    const slowerBy = pace - averagePaceSecondsPerKm;
    if (slowerBy < 120) return;

    const following = splits.slice(index + 1, index + 4).filter((item) => item.distance >= 800);
    const recoveredAfterward = following.some((nextSplit) =>
      nextSplit.moving_time / nextSplit.distance * 1000 <= averagePaceSecondsPerKm + 45
    );
    anomalies.push({
      kilometer: split.split,
      paceSecondsPerKm: pace,
      slowerThanAverageSecondsPerKm: slowerBy,
      recoveredAfterward,
      inSecondHalf: splitMidpoint > halfDistanceMeters,
      excessSeconds: slowerBy * split.distance / 1000,
    });
  });
  return anomalies;
}

/**
 * Race execution is evaluated as a race, not as a long training run. The
 * first/second-half split is the primary signal; isolated very slow kilometers
 * are kept separate so a stop followed by recovery is not treated as a
 * continuous late-race collapse.
 */
export function getRaceExecutionAssessment(
  activity: Pick<StravaActivity, 'distance' | 'splits_metric'>
): RaceExecutionAssessment | null {
  const splits = getValidSplits(activity.splits_metric);
  if (splits.length < 4) return null;

  const splitDistance = splits.reduce((sum, split) => sum + split.distance, 0);
  const analyzedDistanceMeters = Math.min(activity.distance, splitDistance);
  if (!isPositiveFinite(activity.distance) || Math.abs(splitDistance - activity.distance) > Math.min(500, activity.distance * 0.02)
    || splits.some((split, index) => split.split !== index + 1)) return null;

  const halfDistance = analyzedDistanceMeters / 2;
  const first: HalfAccumulator = { distance: 0, time: 0, heartRateTime: 0, heartRateDuration: 0 };
  const second: HalfAccumulator = { distance: 0, time: 0, heartRateTime: 0, heartRateDuration: 0 };
  let cursor = 0;
  for (const split of splits) {
    if (cursor >= analyzedDistanceMeters) break;
    const usableDistance = Math.min(split.distance, analyzedDistanceMeters - cursor);
    const firstDistance = Math.max(0, Math.min(cursor + usableDistance, halfDistance) - cursor);
    addSplitPortion(first, split, firstDistance);
    addSplitPortion(second, split, usableDistance - firstDistance);
    cursor += usableDistance;
  }

  if (first.distance < halfDistance * 0.98 || second.distance < halfDistance * 0.98) return null;

  const firstHalfPaceSecondsPerKm = first.time / first.distance * 1000;
  const secondHalfPaceSecondsPerKm = second.time / second.distance * 1000;
  const averagePaceSecondsPerKm = (first.time + second.time) / analyzedDistanceMeters * 1000;
  const splitDifferenceSeconds = second.time - first.time;
  const firstHalfHeartRate = getAverageHeartRate(first);
  const secondHalfHeartRate = getAverageHeartRate(second);
  const heartRateChange = firstHalfHeartRate !== undefined && secondHalfHeartRate !== undefined
    ? secondHalfHeartRate - firstHalfHeartRate
    : undefined;
  const balancedPositiveSplitLimitSeconds = getBalancedPositiveSplitLimitSeconds(analyzedDistanceMeters);
  const anomalies = findRaceSplitAnomalies(splits, averagePaceSecondsPerKm, halfDistance);
  const recoveredAnomalyAdjustment = anomalies
    .filter((anomaly) => anomaly.recoveredAfterward)
    .reduce(
      (sum, anomaly) => sum + (anomaly.inSecondHalf ? -anomaly.excessSeconds : anomaly.excessSeconds),
      0
    );
  const adjustedSplitDifferenceSeconds = splitDifferenceSeconds + recoveredAnomalyAdjustment;
  const recoveredAnomalyExplainsSplit = anomalies.some((anomaly) => anomaly.recoveredAfterward)
    && Math.abs(splitDifferenceSeconds) > balancedPositiveSplitLimitSeconds
    && Math.abs(adjustedSplitDifferenceSeconds) <= balancedPositiveSplitLimitSeconds;

  let pattern: RaceExecutionPattern;
  let quality: RaceExecutionAssessment['quality'];
  if (recoveredAnomalyExplainsSplit) {
    pattern = 'isolated-disruption';
    quality = 'good';
  } else if (splitDifferenceSeconds <= -30) {
    pattern = 'negative-split';
    quality = 'excellent';
  } else if (Math.abs(splitDifferenceSeconds) <= 60) {
    pattern = 'even-split';
    quality = 'excellent';
  } else if (splitDifferenceSeconds <= balancedPositiveSplitLimitSeconds) {
    pattern = 'controlled-positive-split';
    quality = 'excellent';
  } else {
    const severeSlowdown = splitDifferenceSeconds > balancedPositiveSplitLimitSeconds * 2;
    if (severeSlowdown) {
      pattern = 'marked-late-fade';
      quality = 'poor';
    } else {
      pattern = 'late-fade';
      quality = 'fair';
    }
  }

  return {
    pattern,
    quality,
    analyzedDistanceMeters,
    averagePaceSecondsPerKm,
    firstHalfTimeSeconds: first.time,
    secondHalfTimeSeconds: second.time,
    splitDifferenceSeconds,
    adjustedSplitDifferenceSeconds,
    firstHalfPaceSecondsPerKm,
    secondHalfPaceSecondsPerKm,
    firstHalfHeartRate,
    secondHalfHeartRate,
    heartRateChange,
    balancedPositiveSplitLimitSeconds,
    slowSection: pattern === 'marked-late-fade' || pattern === 'late-fade'
      ? findSlowSection(splits, halfDistance, firstHalfPaceSecondsPerKm) : undefined,
    anomalies,
  };
}

// Report an observed stretch, not a guessed moment of exhaustion. Ignore a
// single stop and partial kilometers, and name only splits wholly in the back half.
function findSlowSection(splits: ActivitySplit[], halfway: number, referencePace: number) {
  let cursor = 0;
  let run = 0;
  for (const [i, split] of splits.entries()) {
    const pace = split.moving_time * 1000 / split.distance;
    run = cursor >= halfway && Math.abs(split.distance - 1000) <= 50 && pace >= referencePace * 1.08 ? run + 1 : 0;
    cursor += split.distance;
    if (run === 3) {
      const window = splits.slice(i - 2, i + 1);
      const netRise = window.every(s => Number.isFinite(s.elevation_difference))
        ? Math.round(window.reduce((n, s) => n + (s.elevation_difference ?? 0), 0)) : undefined;
      return { start: window[0].split, end: split.split, netRise,
        pace: window.reduce((n, s) => n + s.moving_time, 0) * 1000 / window.reduce((n, s) => n + s.distance, 0) };
    }
  }
}

function formatDuration(seconds: number): string {
  const rounded = Math.round(Math.abs(seconds));
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const remainder = rounded % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    : `${minutes}:${String(remainder).padStart(2, '0')}`;
}

function formatPace(secondsPerKm: number): string {
  const rounded = Math.round(secondsPerKm);
  return `${Math.floor(rounded / 60)}'${String(rounded % 60).padStart(2, '0')}"`;
}

export function formatRaceExecutionSummary(
  assessment: RaceExecutionAssessment,
  locale: string
): string {
  const en = locale.startsWith('en');
  const firstTime = formatDuration(assessment.firstHalfTimeSeconds);
  const secondTime = formatDuration(assessment.secondHalfTimeSeconds);
  const difference = formatDuration(assessment.splitDifferenceSeconds);
  const firstPace = formatPace(assessment.firstHalfPaceSecondsPerKm);
  const secondPace = formatPace(assessment.secondHalfPaceSecondsPerKm);
  if (assessment.pattern === 'marked-late-fade' || assessment.pattern === 'late-fade') {
    const a = assessment;
    const hr = a.firstHalfHeartRate !== undefined && a.secondHalfHeartRate !== undefined
      ? (Math.abs(a.secondHalfHeartRate - a.firstHalfHeartRate) <= 2
        ? (en ? ` Despite the slower pace, average HR barely changed (${Math.round(a.firstHalfHeartRate)} → ${Math.round(a.secondHalfHeartRate)} bpm).`
          : `虽然速度降了，两段平均心率却很接近（${Math.round(a.firstHalfHeartRate)} → ${Math.round(a.secondHalfHeartRate)} bpm）。`)
        : (en ? ` Average HR: ${Math.round(a.firstHalfHeartRate)} → ${Math.round(a.secondHalfHeartRate)} bpm.` : `两段平均心率 ${Math.round(a.firstHalfHeartRate)} → ${Math.round(a.secondHalfHeartRate)} bpm。`))
      : (en ? ' Comparable HR is unavailable.' : '缺少可比的分段心率。');
    return en
      ? `Over the recorded distance, the second half took ${difference} longer in moving time: ${firstPace}/km → ${secondPace}/km.${hr}`
      : `按记录距离平分，后半程比前半程多用 ${difference}（移动用时），均配从 ${firstPace}/公里降到 ${secondPace}/公里。${hr}`;
  }

  const verdict = en
    ? ({
        'negative-split': `The second half was ${difference} faster: an excellent negative split and very strong race execution.`,
        'even-split': 'The two halves were almost even, showing excellent pacing control.',
        'controlled-positive-split': `The second half was only ${difference} slower, which is still an excellent controlled finish for this race distance.`,
        'isolated-disruption': 'The apparent half-to-half gap was mainly caused by one isolated disruption. Pace returned afterward, showing good in-race adjustment rather than a continuous collapse.',
        unknown: 'There is not enough split evidence to judge race execution.',
      } as const)[assessment.pattern]
    : ({
        'negative-split': `后半程比前半程快 ${difference}，跑出了负分割，比赛执行非常出色。`,
        'even-split': '前后半程几乎等速，配速控制非常出色。',
        'controlled-positive-split': `后半程只比前半程慢 ${difference}，对这个比赛距离仍属于控制很好的正分割，完成非常出色。`,
        'isolated-disruption': '前后半程的表面差异主要来自一次局部中断；恢复后重新回到比赛节奏，说明临场调整能力不错，不能把它归为持续跑崩。',
        unknown: '分段证据不足，暂时无法判断比赛执行。',
      } as const)[assessment.pattern];

  const halves = en
    ? `First half ${firstTime} (${firstPace}/km), second half ${secondTime} (${secondPace}/km).`
    : `前半程 ${firstTime}（${firstPace}/km），后半程 ${secondTime}（${secondPace}/km）。`;
  const anomaly = assessment.anomalies.find((item) => item.recoveredAfterward);
  if (!anomaly) return [verdict, halves].join(en ? ' ' : '');

  const anomalyPace = formatPace(anomaly.paceSecondsPerKm);
  const anomalyGap = Math.round(anomaly.slowerThanAverageSecondsPerKm);
  const anomalyText = en
    ? `Kilometer ${anomaly.kilometer} slowed to ${anomalyPace}/km (${anomalyGap}s/km slower than average), then pace recovered.`
    : `第 ${anomaly.kilometer} 公里降到 ${anomalyPace}/km，比均配慢 ${anomalyGap} 秒/公里，随后恢复配速。`;
  return [verdict, anomalyText.trim(), halves].join(en ? ' ' : '');
}

export function roadRaceRecap(activity: StravaActivity, assessment: RaceExecutionAssessment | null, locale: string) {
  const en = locale.startsWith('en');
  const headline = assessment ? formatRaceExecutionSummary(assessment, locale)
    : en ? 'Not enough continuous splits to compare the two halves.' : '缺少完整分段，暂时无法比较前后半程的配速。';
  const record = getPrimaryPersonalRecord(activity);
  const achievement = record ? (en ? `${record.name} personal best: ${formatDuration(record.elapsedTimeSeconds)}.`
    : `${record.name} 个人最佳：${formatDuration(record.elapsedTimeSeconds)}。`) : undefined;
  const section = assessment?.slowSection;
  const terrain = section?.netRise !== undefined && section.netRise >= 30
    ? (en ? `This stretch gained a net ${section.netRise} m; compare it with a similarly uphill stretch before judging the pace loss.`
      : `这段海拔净升 ${section.netRise} 米，宜先对照坡度相近的赛段，再看掉速幅度。`) : undefined;
  const review = section ? (en
    ? `Km ${section.start}–${section.end} averaged ${formatPace(section.pace)}/km, all three slower than the first-half average. ${terrain ?? 'Was that a climb, an aid station, or a pace you could no longer hold on the flat?'}`
    : `第 ${section.start}–${section.end} 公里均配 ${formatPace(section.pace)}/公里，连续三公里慢于前半程均配。${terrain ?? '回想这一段：是在爬坡、过补给站，还是平路上也很难维持原来的节奏？'}`) : undefined;
  return { headline, achievement, review, summary: [headline, review, achievement].filter(Boolean).join(en ? ' ' : '') };
}
