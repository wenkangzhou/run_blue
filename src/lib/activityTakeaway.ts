import type { StravaActivity } from '@/types';
import type { AIAnalysis } from './aiTypes';
import type { StreamAnalysis } from './streamAnalysis';
import { formatPace, formatTime, type ActivityClassification } from './trainingAnalysis';
import { getPrimaryPersonalRecord } from './activityAchievements';
import { formatSustainedEffortDistance as km, getLongRunAssessment, getProgressiveTenKmBlocks, getKeySustainedEffort } from './activityHighlights';

interface Takeaway {
  headline: string;
  nextStep?: string;
  quality?: AIAnalysis['executionQuality'];
}

/** This is the collapsed card's copy, shared by live, local and cached analyses.
 * Pick a finding before considering advice; a workout category alone is not a reason to prescribe anything. */
export function getActivityTakeaway(
  activity: StravaActivity, analysis: AIAnalysis, classification: ActivityClassification | null,
  locale: string, stream?: StreamAnalysis | null, marathonPace?: number
): Takeaway {
  const en = locale.startsWith('en');
  const dist = km(activity.distance);
  const hr = activity.average_heartrate && activity.average_heartrate > 0 ? Math.round(activity.average_heartrate) : null;
  const hrFact = hr ? (en ? `, average HR ${hr} bpm` : `，平均心率 ${hr} bpm`) : '';
  const load = classification?.loadAdjustment;
  const weeklyHigh = load?.cumulativeLoadConcern === 'high' && load.current7DayTrainingLoad != null;
  const weeklyFact = weeklyHigh
    ? (en ? `Seven-day load: ${load.current7DayTrainingLoad}` : `近 7 天负荷 ${load.current7DayTrainingLoad} 点`)
      + (load.trainingLoadRatio != null ? (en ? ` (${load.trainingLoadRatio}× the previous three-week average)` : `（前 3 周周均的 ${load.trainingLoadRatio} 倍）`) : '')
    : '';
  const nextStep = weeklyHigh
    ? (en ? `${weeklyFact}: leave the next hard effort until you feel recovered.` : `${weeklyFact}，下次强度训练等疲劳消退再安排。`)
    : undefined;
  const base = { quality: analysis.executionQuality, nextStep };
  // These summaries have already been checked against the terrain, not road pace.
  if (classification?.isTrail) return { ...base, headline: analysis.executionSummary || analysis.summary };

  const record = getPrimaryPersonalRecord(activity);
  if (record) {
    const time = formatTime(Math.round(record.elapsedTimeSeconds));
    return { ...base, headline: en ? `New ${record.name} personal best: ${time} during this ${dist} km run.`
      : `这次 ${dist} 公里跑刷新了 ${record.name} 个人最佳：${time}。` };
  }
  if (classification?.isRace) {
    if (!analysis.executionQuality) return { ...base, headline: en
      ? `${dist} km raced${hrFact}; split coverage is insufficient to compare the two halves.`
      : `比赛记录 ${dist} 公里${hrFact}，现有分段不足以比较前后半程。` };
    return { ...base, headline: analysis.executionSummary || analysis.summary };
  }

  const long = getLongRunAssessment(activity);
  if (long) {
    const blocks = getProgressiveTenKmBlocks(activity, long);
    if (blocks.length) {
      const length = blocks.length * 10;
      const pace = blocks.map((b) => formatPace(b.pace)).join(' → ');
      const spread = Math.round(Math.max(...blocks.map((b) => b.spread)));
      const heart = blocks.every((b) => b.hr !== undefined)
        ? (en ? '; block HR ' : '，各段均心率 ') + blocks.map((b) => b.hr).join(' → ') + ' bpm' : '';
      const minutes = Math.round(activity.moving_time / 60);
      return { ...base, headline: en
        ? `The first ${length} km got faster every 10 km: ${pace}/km${heart}. Kilometers within each block varied by at most ${spread}s/km; total volume was ${dist} km in ${minutes} moving minutes.`
        : `前 ${length} 公里每 10 公里提速一档：${pace}/公里${heart}。各段内最快与最慢公里最多相差 ${spread} 秒；全程 ${dist} 公里，累计跑了 ${minutes} 分钟。` };
    }
    if (long.pattern === 'unknown') return { ...base, quality: undefined, headline: en
      ? `${dist} km recorded${hrFact}; split coverage is insufficient to assess pacing.`
      : `跑了 ${dist} 公里${hrFact}；连续分段不足，无法判断配速是否稳定。` };
    if (long.pattern === 'steady' && long.averagePaceSecondsPerKm && long.paceSpreadSecondsPerKm != null) {
      const pace = formatPace(long.averagePaceSecondsPerKm), spread = Math.round(long.paceSpreadSecondsPerKm);
      const change = Math.round(long.heartRateChange ?? 0);
      const rise = change >= 10 && long.comparisonWindowKm != null
        ? (en ? ` HR was ${change} bpm higher in the closing vs opening ${long.comparisonWindowKm} km.`
          : `对比首尾各 ${Number(long.comparisonWindowKm.toFixed(1))} 公里，后段心率高 ${change} bpm。`) : '';
      return { ...base, headline: en
        ? `Pace held steady over ${dist} km: ${pace}/km on average, with a typical spread of ${spread}s/km.${rise}`
        : `${dist} 公里的配速保持均匀：全程均配 ${pace}/公里，主体公里配速波动约 ${spread} 秒。${rise}` };
    }
    return { ...base, headline: analysis.executionSummary || analysis.summary };
  }

  const reps = classification?.structure;
  if (reps && reps.alternatingRepCount >= 3 && reps.workPaceAverage && reps.workPaceFade != null && reps.workPaceSpread != null) {
    const fade = Math.round(reps.workPaceFade);
    const spread = Math.round(reps.workPaceSpread);
    const finish = fade === 0 ? (en ? 'matched the first' : '与首组同速')
      : (en ? `was ${Math.abs(fade)}s/km ${fade > 0 ? 'slower' : 'faster'} than the first` : `比首组${fade > 0 ? '慢' : '快'} ${Math.abs(fade)} 秒/公里`);
    return { ...base, nextStep: nextStep ?? (fade > 25
      ? (en ? `The last rep lost ${fade}s/km. Next time, start the reps at a pace you can repeat at the end.`
        : `末组比首组慢了 ${fade} 秒/公里，下次把首组控制在末组也能重复的配速。`) : undefined), headline: en
      ? `${reps.alternatingRepCount} work reps averaged ${formatPace(reps.workPaceAverage)}/km; the last ${finish}. Fastest to slowest: ${spread}s/km.`
      : `${reps.alternatingRepCount} 个快段平均 ${formatPace(reps.workPaceAverage)}/公里，末组${finish}；最快与最慢组相差 ${spread} 秒/公里。` };
  }
  const easy = classification?.workoutType === 'easy' || classification?.workoutType === 'recovery';
  if (easy && classification.intensity === 'easy' && !load?.applied && !stream?.hasHRDrift && !['fair', 'poor'].includes(analysis.executionQuality ?? '')) {
    const streak = weeklyHigh && load.consecutiveRunDays > 1 ? load.consecutiveRunDays : null;
    const label = en ? (hr ? 'easy effort' : 'recorded') : (hr ? '轻松跑' : '跑步');
    return { ...base, quality: hr || stream?.segments.some(s => s.avgHR > 0) ? base.quality : undefined, headline: en
      ? `${dist} km ${label}${hrFact}.${streak ? ` This was running day ${streak} in a row.` : ''}`
      : `这次 ${dist} 公里${label}${hrFact}。${streak ? `这是连续跑步的第 ${streak} 天。` : ''}` };
  }
  if (!easy && marathonPace && analysis.executionQuality !== 'poor' && analysis.executionQuality !== 'fair') {
    const effort = getKeySustainedEffort(activity, marathonPace);
    if (effort) return { ...base, headline: en
      ? `Splits ${effort.startSplit}–${effort.endSplit}: ${km(effort.distanceMeters)} km sustained at ${formatPace(effort.averagePaceSecondsPerKm)}/km.`
      : `第 ${effort.startSplit}–${effort.endSplit} 公里连续跑出 ${km(effort.distanceMeters)} 公里的快段，均配 ${formatPace(effort.averagePaceSecondsPerKm)}/公里。` };
  }
  // Preserve a measured warning rather than diluting it with a generic completion label.
  if (easy && stream?.hasHRDrift) return { ...base, headline: en
    ? `Second-half HR rose by ${Math.round(stream.avgHRDrift)} bpm on this ${dist} km run.`
    : `这次 ${dist} 公里跑的后半程心率比前半程高 ${Math.round(stream.avgHRDrift)} bpm。` };
  if (easy && load?.applied && load.averageHeartRatePercentMax != null && hr) return { ...base, headline: en
    ? `This ${dist} km run averaged ${hr} bpm (${load.averageHeartRatePercentMax}% of your profile maximum); its load was above easy effort.`
    : `这次 ${dist} 公里平均心率 ${hr} bpm（个人最大心率的 ${load.averageHeartRatePercentMax}%），本次负荷高于轻松跑。` };
  const finding = analysis.executionSummary?.trim();
  if (finding && /\d/.test(finding) && !/本次主要训练已完成|The planned work was completed/i.test(finding)) {
    return { ...base, headline: finding };
  }
  return { ...base, quality: undefined, headline: en
    ? `${dist} km recorded${hrFact}; no clear segment-level finding.`
    : `跑了 ${dist} 公里${hrFact}，没有足够证据评价某一段的表现。` };
}
