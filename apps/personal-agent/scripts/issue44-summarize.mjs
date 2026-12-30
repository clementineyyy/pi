import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const reportDirectory = resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('Pass the benchmark report directory.');
const [runs, blindMap, ratings] = await Promise.all([
  readJson(join(reportDirectory, 'runs.json')),
  readJson(join(reportDirectory, 'blind-map.json')),
  readJson(join(reportDirectory, 'ratings.json')),
]);
if (ratings.length !== 120 || Object.keys(blindMap).length !== 120) throw new Error('The anonymous review must contain 120 mapped ratings.');

for (const rating of ratings) if (!blindMap[rating.blindId]) throw new Error(`No mapping for ${rating.blindId}.`);
const qualityByPhase = Object.fromEntries(['baseline', 'optimized'].map((phase) => [phase, summarizeRatings(
  ratings.filter((rating) => blindMap[rating.blindId].phase === phase),
)]));
const qualityByLevel = Object.fromEntries(['L1', 'L2', 'L3', 'L4'].map((level) => [level, Object.fromEntries(
  ['baseline', 'optimized'].map((phase) => [phase, summarizeRatings(ratings.filter((rating) => {
    const assignment = blindMap[rating.blindId];
    if (assignment.phase !== phase) return false;
    const run = runs.find((item) => item.phase === phase && item.promptIndex === assignment.promptIndex && item.replicate === assignment.replicate);
    return run?.level === level;
  }))]),
)]));
const byPhase = Object.fromEntries(['baseline', 'optimized'].map((phase) => [phase, summarizeRuns(runs.filter((run) => run.phase === phase))]));
const report = {
  prompts: 20,
  repetitionsPerPrompt: 3,
  baseline: byPhase.baseline,
  optimized: byPhase.optimized,
  meanReductionPercent: (1 - byPhase.optimized.meanDurationMs / byPhase.baseline.meanDurationMs) * 100,
  medianReductionPercent: (1 - byPhase.optimized.medianDurationMs / byPhase.baseline.medianDurationMs) * 100,
  tokenChangePercent: (byPhase.optimized.totalTokens / byPhase.baseline.totalTokens - 1) * 100,
  meanTargetMet: byPhase.optimized.meanDurationMs <= byPhase.baseline.meanDurationMs / 2,
  medianTargetMet: byPhase.optimized.medianDurationMs <= 25_000,
  tokenTargetMet: byPhase.optimized.totalTokens <= byPhase.baseline.totalTokens * 1.1,
  confidenceMetric: 'Personal Agent exposes no supported measurable confidence signal.',
  blindQualityReview: '120 answers rated by one blinded model evaluator; this does not measure inter-rater agreement.',
  qualityByPhase,
  qualityByLevel,
};
await writeFile(join(reportDirectory, 'summary.json'), JSON.stringify(report, null, 2));

const seconds = (ms) => (ms / 1000).toFixed(1);
const percent = (value) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
const speedChange = (reduction) => `${Math.abs(reduction).toFixed(2)}% ${reduction >= 0 ? 'faster' : 'slower'}`;
const qualityRow = (label, key) => `| ${label} | ${qualityByPhase.baseline[key].toFixed(2)} | ${qualityByPhase.optimized[key].toFixed(2)} | ${(qualityByPhase.optimized[key] - qualityByPhase.baseline[key] >= 0 ? '+' : '') + (qualityByPhase.optimized[key] - qualityByPhase.baseline[key]).toFixed(2)} |`;
const lines = [
  '# Issue #44 Personal Agent performance experiment',
  '',
  `Run date: ${new Date().toISOString().slice(0, 10)}. The experiment used 20 fixed prompts, three repetitions per prompt, the same model and provider configuration, and 60 runs per phase.`,
  '',
  'These measurements cover the earlier shared-stage reminder implementation. They do not measure the independent per-budget reminder implementation added afterward.',
  '',
  '## Results',
  '',
  '| Metric | Baseline | Optimized | Change |',
  '| --- | ---: | ---: | ---: |',
  `| Mean response time | ${seconds(byPhase.baseline.meanDurationMs)} s | ${seconds(byPhase.optimized.meanDurationMs)} s | ${speedChange(report.meanReductionPercent)} |`,
  `| Median response time | ${seconds(byPhase.baseline.medianDurationMs)} s | ${seconds(byPhase.optimized.medianDurationMs)} s | ${speedChange(report.medianReductionPercent)} |`,
  `| Total tokens | ${byPhase.baseline.totalTokens.toLocaleString()} | ${byPhase.optimized.totalTokens.toLocaleString()} | ${percent(report.tokenChangePercent)} |`,
  `| Agent loops | ${byPhase.baseline.totalAgentLoops} | ${byPhase.optimized.totalAgentLoops} | ${percent((byPhase.optimized.totalAgentLoops / byPhase.baseline.totalAgentLoops - 1) * 100)} |`,
  `| Retrieval tool calls | ${byPhase.baseline.totalRetrievals} | ${byPhase.optimized.totalRetrievals} | ${percent((byPhase.optimized.totalRetrievals / byPhase.baseline.totalRetrievals - 1) * 100)} |`,
  `| Ten-minute timeouts | ${byPhase.baseline.timeouts} | ${byPhase.optimized.timeouts} | ${byPhase.optimized.timeouts - byPhase.baseline.timeouts} |`,
  '',
  'The mean target (at least 50% faster) failed. The 25 second median target failed. The 10% token ceiling passed. These results do not support accepting the performance requirement.',
  '',
  '## Quality and tradeoffs',
  '',
  '| Blinded score (1–5) | Baseline | Optimized | Difference |',
  '| --- | ---: | ---: | ---: |',
  qualityRow('Correctness', 'correctness'),
  qualityRow('Completeness', 'completeness'),
  qualityRow('Verifiability', 'verifiability'),
  '',
  'Scores by task level:',
  '',
  '| Level | Baseline correctness / completeness / verifiability | Optimized correctness / completeness / verifiability |',
  '| --- | ---: | ---: |',
  ...['L1', 'L2', 'L3', 'L4'].map((level) => {
    const baseline = qualityByLevel[level].baseline;
    const optimized = qualityByLevel[level].optimized;
    return `| ${level} | ${baseline.correctness.toFixed(2)} / ${baseline.completeness.toFixed(2)} / ${baseline.verifiability.toFixed(2)} | ${optimized.correctness.toFixed(2)} / ${optimized.completeness.toFixed(2)} / ${optimized.verifiability.toFixed(2)} |`;
  }),
  '',
  'One model evaluator rated all 120 answers before the group mapping was read. This is a blinded single-rater comparison, not an independent human panel, and it provides no inter-rater agreement estimate. The product exposes no supported measurable confidence signal, so confidence change cannot be quantified.',
  '',
  '## Method and limits',
  '',
  'Elapsed time was measured from immediately before task submission to the terminal task state. Token counts came from successful provider responses observed by a local counting proxy; provider billed cost was unavailable. Agent loop counts equal successful provider requests. The baseline records are the previously completed matching 20-prompt, three-repetition group; only optimized runs were rerun after changing reminders. Three tasks in each phase reached the ten-minute timeout and remain in the timing distribution. Provider 503 errors were retried until a sample succeeded or timed out.',
  '',
  'Raw answers, anonymized IDs, mappings, ratings, and per-run measurements are in the ignored local directory `apps/personal-agent/.personal-agent-data/issue44-benchmark-continuous-reminder/`.',
  '',
];
await writeFile(resolve('apps/personal-agent/docs/issue-44-performance-report.md'), lines.join('\n'));
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

function summarizeRatings(values) {
  if (values.length === 0) return { count: 0, correctness: 0, completeness: 0, verifiability: 0 };
  return {
    count: values.length,
    correctness: values.reduce((sum, rating) => sum + rating.correctness, 0) / values.length,
    completeness: values.reduce((sum, rating) => sum + rating.completeness, 0) / values.length,
    verifiability: values.reduce((sum, rating) => sum + rating.verifiability, 0) / values.length,
  };
}

function summarizeRuns(values) {
  const durations = values.map((run) => run.durationMs).sort((a, b) => a - b);
  const medianDurationMs = durations.length % 2 === 1
    ? durations[(durations.length - 1) / 2]
    : (durations[durations.length / 2 - 1] + durations[durations.length / 2]) / 2;
  return {
    runs: values.length,
    meanDurationMs: durations.reduce((sum, value) => sum + value, 0) / durations.length,
    medianDurationMs,
    totalInputTokens: values.reduce((sum, run) => sum + run.inputTokens, 0),
    totalOutputTokens: values.reduce((sum, run) => sum + run.outputTokens, 0),
    totalTokens: values.reduce((sum, run) => sum + run.inputTokens + run.outputTokens, 0),
    totalRetrievals: values.reduce((sum, run) => sum + run.retrievals, 0),
    totalAgentLoops: values.reduce((sum, run) => sum + run.agentLoops, 0),
    timeouts: values.filter((run) => run.state === 'timed_out').length,
  };
}
