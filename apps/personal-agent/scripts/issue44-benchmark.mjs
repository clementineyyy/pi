import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const baselineRoot = process.argv[2];
const optimizedRoot = process.argv[3];
const reportRoot = process.argv[4];
if (!baselineRoot || !optimizedRoot || !reportRoot) throw new Error('Pass baseline root, optimized root, and report directory.');
const baseModelEndpoint = process.env.AGENT_MODEL_ENDPOINT?.trim();
if (!baseModelEndpoint || !process.env.AGENT_MODEL_API_KEY?.trim() || !process.env.AGENT_MODEL_ID?.trim())
  throw new Error('A model endpoint, model ID, and credential must be configured in the process environment.');

const prompts = [
  { level: 'L1', text: 'How many minutes are in 2.5 hours? Show the arithmetic briefly.' },
  { level: 'L1', text: 'Convert 37 degrees Celsius to Fahrenheit and show the formula.' },
  { level: 'L1', text: 'Define idempotency in one short paragraph with a simple example.' },
  { level: 'L1', text: 'A list has 14, 17, 20, and 25. What is its median?' },
  { level: 'L1', text: 'Summarize this sentence in one line: Durable tasks keep accepted work recoverable after process restarts.' },
  { level: 'L2', text: 'Use public web search to verify the current Node.js Active LTS major and compare it with the current release. Prefer the official release schedule, cite URLs, and note if the sources disagree.' },
  { level: 'L2', text: 'Search the official npm documentation and verify what `npm ci` does with package-lock.json compared with `npm install`. Summarize the practical distinction with source URLs.' },
  { level: 'L2', text: 'Use GitHub documentation to verify how one issue is marked as blocked by another, then compare the native dependency representation with a textual fallback. Cite the source.' },
  { level: 'L2', text: 'Search official PostgreSQL documentation and compare REPEATABLE READ with SERIALIZABLE isolation. Verify one anomaly each prevents or permits, and cite URLs.' },
  { level: 'L2', text: 'Use current official browser documentation to verify whether a website can read notifications created by other desktop applications. Compare the supported web notification API with that request and cite sources.' },
  { level: 'L3', text: 'Use official Node.js documentation to analyze this incident: after enabling HTTP keep-alive, requests began failing after a proxy idle timeout while CPU stayed normal. Give the likely causal chain, an alternative explanation, and two checks.' },
  { level: 'L3', text: 'Search official durable-workflow or database documentation and analyze this incident: a task is accepted, the process crashes, and an external payment is charged twice on retry. Explain the likely cause, safeguards, and what evidence to inspect.' },
  { level: 'L3', text: 'Use official web-platform documentation to analyze duplicate notifications after reconnect: the server replays events and the client renders them without deduplication IDs. Explain the causal chain and compare two fixes.' },
  { level: 'L3', text: 'Search official cache documentation and analyze this incident: hit rate fell after timestamps were added to cache keys. Explain the likely cause, one alternative, and a verification plan.' },
  { level: 'L3', text: 'Use official scheduler or queue documentation to analyze why workers can remain idle while queued jobs wait. Give a causal trace, a minimal fix, and a way to verify the fix.' },
  { level: 'L4', text: 'Research current official guidance for reliable retries in durable task systems. Compare at least three primary sources on idempotency, backoff, retry limits, observability, and failure cases; cite each source and distinguish facts from recommendations.' },
  { level: 'L4', text: 'Prepare an in-depth migration plan for moving an append-only event log from local disk to replicated object storage. Research current primary-source guidance on consistency and durability, and cover recovery, validation, rollout, rollback, and unresolved assumptions with citations.' },
  { level: 'L4', text: 'Research current primary-source guidance for testing conversational agents that call tools. Cover multi-step tool use, tool failures, interruptions, permission boundaries, and blind quality measurement; cite sources and identify gaps.' },
  { level: 'L4', text: 'Develop a detailed architecture review of current multi-tenant task-service practices using at least three primary sources. Cover isolation, authorization, persistence, scheduling, resource limits, and operational signals, with citations.' },
  { level: 'L4', text: 'Compare synchronous handling, durable queues, and workflow engines for long-running user tasks. Research current documentation from at least three relevant projects, cite sources, and state what evidence would change the choice.' },
];
assert.equal(prompts.length, 20);

const reportDirectory = resolve(reportRoot);
await mkdir(reportDirectory, { recursive: true });
const scratchDirectory = await mkdtemp(join(tmpdir(), 'pi-issue44-benchmark-'));
const proxies = [];
const totals = { requests: 0, inputTokens: 0, outputTokens: 0, retrievalToolCalls: 0, toolCalls: 0 };

function usageFromBody(body) {
  const usage = { inputTokens: 0, outputTokens: 0, toolCalls: 0, retrievalToolCalls: 0 };
  const names = new Set();
  const lines = body.split(/\r?\n/u).flatMap((line) => line.startsWith('data: ') ? [line.slice(6)] : []);
  for (const line of lines) {
    if (line === '[DONE]') continue;
    let value;
    try { value = JSON.parse(line); } catch { continue; }
    if (typeof value.usage?.prompt_tokens === 'number') usage.inputTokens = value.usage.prompt_tokens;
    if (typeof value.usage?.completion_tokens === 'number') usage.outputTokens = value.usage.completion_tokens;
    for (const choice of value.choices ?? []) {
      for (const call of choice.delta?.tool_calls ?? choice.message?.tool_calls ?? []) {
        const key = `${call.index ?? call.id ?? names.size}`;
        if (names.has(key)) continue;
        names.add(key);
        usage.toolCalls++;
        const name = call.function?.name ?? '';
        if (/search|read|lookup|fetch|retrieve|inspect|browse|list_memory/iu.test(name)) usage.retrievalToolCalls++;
      }
    }
  }
  return usage;
}

async function createCountingProxy(targetEndpoint) {
  const target = new URL(targetEndpoint);
  const counters = { requests: 0, inputTokens: 0, outputTokens: 0, retrievalToolCalls: 0, toolCalls: 0 };
  const proxy = createServer(async (incoming, outgoing) => {
    let requestBody = '';
    for await (const chunk of incoming) requestBody += chunk.toString();
    try {
      const incomingUrl = new URL(incoming.url ?? '/', 'http://proxy.local');
      const upstreamUrl = new URL(target.origin);
      upstreamUrl.pathname = incomingUrl.pathname;
      upstreamUrl.search = target.search ? `${target.search}&${incomingUrl.search.slice(1)}` : incomingUrl.search;
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (!value || ['host', 'connection', 'content-length'].includes(name.toLowerCase())) continue;
        headers.set(name, Array.isArray(value) ? value.join(', ') : value);
      }
      const upstream = await fetch(upstreamUrl, { method: incoming.method, headers, ...(requestBody ? { body: requestBody } : {}) });
      outgoing.writeHead(upstream.status, Object.fromEntries(upstream.headers));
      let responseBody = '';
      if (upstream.body) {
        const reader = upstream.body.getReader();
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          const text = Buffer.from(next.value).toString();
          responseBody += text;
          outgoing.write(next.value);
        }
      }
      outgoing.end();
      if (upstream.ok) {
        const measured = usageFromBody(responseBody);
        counters.requests++;
        counters.inputTokens += measured.inputTokens;
        counters.outputTokens += measured.outputTokens;
        counters.toolCalls += measured.toolCalls;
        counters.retrievalToolCalls += measured.retrievalToolCalls;
      }
    } catch {
      if (!outgoing.headersSent && !outgoing.destroyed) outgoing.writeHead(502).end('Benchmark model proxy failed.');
      else if (!outgoing.destroyed) outgoing.destroy();
    }
  });
  await new Promise((resolveListen, rejectListen) => {
    proxy.once('error', rejectListen);
    proxy.listen(0, '127.0.0.1', () => { proxy.off('error', rejectListen); resolveListen(); });
  });
  const address = proxy.address();
  const result = { proxy, counters, base: `http://127.0.0.1:${address.port}${target.pathname}` };
  proxies.push(result);
  return result;
}

async function closeHttp(server) {
  if (!server.listening) return;
  await new Promise((resolveClose, rejectClose) => {
    server.close((error) => error ? rejectClose(error) : resolveClose());
    server.closeAllConnections();
  });
}

async function runPhase(phase, sourceRoot) {
  const endpointProxy = await createCountingProxy(baseModelEndpoint);
  const classifierProxy = process.env.AGENT_PERMISSION_MODEL_ENDPOINT?.trim()
    ? await createCountingProxy(process.env.AGENT_PERMISSION_MODEL_ENDPOINT.trim())
    : undefined;
  const progressPath = join(reportDirectory, `${phase}-progress.json`);
  let records = [];
  try { records = JSON.parse(await readFile(progressPath, 'utf8')); } catch {}
  const entries = prompts.flatMap((prompt, promptIndex) => [1, 2, 3].map((replicate) => ({ ...prompt, promptIndex, replicate })));
  for (const item of entries) {
    if (records.some((record) => record.promptIndex === item.promptIndex + 1 && record.replicate === item.replicate && ['succeeded', 'timed_out'].includes(record.state))) continue;
    while (true) {
    const runId = randomUUID();
    const dataDirectory = join(scratchDirectory, `${phase}-${runId}`);
    const env = {
      ...process.env,
      AGENT_MODEL_ENDPOINT: endpointProxy.base,
      AGENT_STORAGE_PATH: join(dataDirectory, 'agent.sqlite'),
      AGENT_SESSION_ARCHIVE_DIR: join(dataDirectory, 'sessions'),
      AGENT_MEMORY_DIR: join(dataDirectory, 'memory'),
      AGENT_CAPABILITY_PACKAGE_DIR: join(dataDirectory, 'capabilities'),
      AGENT_COORDINATOR_STATE_DIR: join(dataDirectory, 'coordinator'),
      AGENT_WORKER_COUNT: '1',
      AGENT_HOST: '127.0.0.1',
      PORT: '0',
    };
    if (classifierProxy) env.AGENT_PERMISSION_MODEL_ENDPOINT = classifierProxy.base;
    const modulePath = join(sourceRoot, 'apps', 'personal-agent', 'src', 'server', 'server.ts');
    const { startPersonalAgentServer } = await import(pathToFileURL(modulePath).href);
    const server = await startPersonalAgentServer({ hostname: '127.0.0.1', port: 0, env });
    const before = [endpointProxy.counters, ...(classifierProxy ? [classifierProxy.counters] : [])]
      .map((counter) => ({ ...counter }));
    const startedAt = performance.now();
    try {
      const requestId = `issue44-${phase}-${item.promptIndex}-${item.replicate}-${runId}`;
      const submitted = await fetch(`http://127.0.0.1:${server.port}/api/tasks`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, request: item.text, mode: item.level === 'L4' ? 'research' : 'chat' }),
      });
      const submittedBody = await submitted.text();
      if (!submitted.ok) throw new Error(`Task submission failed with HTTP ${submitted.status}: ${submittedBody}`);
      const submittedTask = JSON.parse(submittedBody);
      const taskId = submittedTask.coordinatedTaskId ?? submittedTask.id;
      if (typeof taskId !== 'string') throw new Error('The task submission response omitted its task id.');
      let task;
      const deadline = Date.now() + 600_000;
      do {
        const response = await fetch(`http://127.0.0.1:${server.port}/api/tasks/${encodeURIComponent(taskId)}`);
        if (response.ok) {
          task = await response.json();
          if (task.state === 'succeeded' || task.state === 'failed') break;
        }
        if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${phase} run ${item.promptIndex + 1}.${item.replicate}.`);
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
      } while (true);
      const elapsedMs = performance.now() - startedAt;
      const after = [endpointProxy.counters, ...(classifierProxy ? [classifierProxy.counters] : [])]
        .map((counter) => ({ ...counter }));
      const delta = after.reduce((total, current, index) => {
        const previous = before[index];
        total.requests += current.requests - previous.requests;
        total.inputTokens += current.inputTokens - previous.inputTokens;
        total.outputTokens += current.outputTokens - previous.outputTokens;
        total.toolCalls += current.toolCalls - previous.toolCalls;
        total.retrievalToolCalls += current.retrievalToolCalls - previous.retrievalToolCalls;
        return total;
      }, { requests: 0, inputTokens: 0, outputTokens: 0, toolCalls: 0, retrievalToolCalls: 0 });
      const record = {
        phase, promptIndex: item.promptIndex + 1, replicate: item.replicate, level: item.level,
        request: item.text, state: task.state, durationMs: elapsedMs,
        providerRequests: delta.requests, agentLoops: delta.requests,
        retrievals: delta.retrievalToolCalls, toolCalls: delta.toolCalls,
        inputTokens: delta.inputTokens, outputTokens: delta.outputTokens,
        answer: task.summary ?? '', failure: task.failure ?? '',
      };
      records = records.filter((previous) => previous.promptIndex !== record.promptIndex || previous.replicate !== record.replicate);
      records.push(record);
      await writeFile(progressPath, JSON.stringify(records, null, 2));
      process.stdout.write(`${phase} ${item.promptIndex + 1}/20 replicate ${item.replicate}: ${Math.round(elapsedMs)} ms, ${delta.inputTokens + delta.outputTokens} tokens, ${record.retrievals} retrieval calls, ${record.agentLoops} agent loops, ${task.state}\n`);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (error.message.includes('HTTP 503')) {
        process.stdout.write(`${phase} ${item.promptIndex + 1}/20 replicate ${item.replicate}: transient HTTP 503: ${error.message}; retrying this sample\n`);
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 20_000));
        continue;
      } else if (error.message.startsWith('Timed out waiting for')) {
        const record = {
          phase, promptIndex: item.promptIndex + 1, replicate: item.replicate, level: item.level,
          request: item.text, state: 'timed_out', durationMs: 600_000,
          providerRequests: 0, agentLoops: 0, retrievals: 0, toolCalls: 0,
          inputTokens: 0, outputTokens: 0, answer: '', failure: 'Still running after ten minutes.',
        };
        records = records.filter((previous) => previous.promptIndex !== record.promptIndex || previous.replicate !== record.replicate);
        records.push(record);
        await writeFile(progressPath, JSON.stringify(records, null, 2));
        process.stdout.write(`${phase} ${item.promptIndex + 1}/20 replicate ${item.replicate}: timed out at ten minutes\n`);
      } else throw error;
    } finally {
      await server.close();
      await rm(dataDirectory, { recursive: true, force: true });
    }
    break;
    }
  }
  if (records.length !== 60) {
    await writeFile(progressPath, JSON.stringify(records, null, 2));
    throw new Error(`${phase} has missing samples; rerun the script to retry them.`);
  }
  return records;
}

try {
  const baseline = await runPhase('baseline', baselineRoot);
  const optimized = await runPhase('optimized', optimizedRoot);
  const all = [...baseline, ...optimized];
  const blind = all.map((record, index) => ({
    blindId: `B${String(index + 1).padStart(3, '0')}`,
    promptIndex: record.promptIndex,
    level: record.level,
    request: record.request,
    answer: record.answer,
  }));
  const blindMap = Object.fromEntries(all.map((record, index) => [`B${String(index + 1).padStart(3, '0')}`, {
    phase: record.phase, promptIndex: record.promptIndex, replicate: record.replicate,
  }]));
  for (let index = blind.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [blind[index], blind[other]] = [blind[other], blind[index]];
  }
  await writeFile(join(reportDirectory, 'runs.json'), JSON.stringify(all, null, 2));
  await writeFile(join(reportDirectory, 'blind-review.json'), JSON.stringify(blind, null, 2));
  await writeFile(join(reportDirectory, 'blind-map.json'), JSON.stringify(blindMap, null, 2));
  const summarize = (records) => {
    const durations = records.map((record) => record.durationMs).sort((a, b) => a - b);
    const median = durations.length % 2 === 1
      ? durations[(durations.length - 1) / 2]
      : (durations[durations.length / 2 - 1] + durations[durations.length / 2]) / 2;
    return {
      runs: records.length,
      meanDurationMs: durations.reduce((sum, value) => sum + value, 0) / durations.length,
      medianDurationMs: median,
      totalInputTokens: records.reduce((sum, record) => sum + record.inputTokens, 0),
      totalOutputTokens: records.reduce((sum, record) => sum + record.outputTokens, 0),
      totalTokens: records.reduce((sum, record) => sum + record.inputTokens + record.outputTokens, 0),
      totalRetrievals: records.reduce((sum, record) => sum + record.retrievals, 0),
      totalAgentLoops: records.reduce((sum, record) => sum + record.agentLoops, 0),
    };
  };
  const baselineSummary = summarize(baseline);
  const optimizedSummary = summarize(optimized);
  const summary = {
    prompts: prompts.length,
    repetitionsPerPrompt: 3,
    baseline: baselineSummary,
    optimized: optimizedSummary,
    meanReductionPercent: (1 - optimizedSummary.meanDurationMs / baselineSummary.meanDurationMs) * 100,
    medianReductionPercent: (1 - optimizedSummary.medianDurationMs / baselineSummary.medianDurationMs) * 100,
    tokenChangePercent: (optimizedSummary.totalTokens / baselineSummary.totalTokens - 1) * 100,
    meanTargetMet: optimizedSummary.meanDurationMs <= baselineSummary.meanDurationMs / 2,
    medianTargetMet: optimizedSummary.medianDurationMs <= 25_000,
    tokenTargetMet: optimizedSummary.totalTokens <= baselineSummary.totalTokens * 1.1,
    confidenceMetric: 'Personal Agent exposes no supported measurable confidence signal.',
    blindQualityReview: 'Pending ratings in blind-review.json; compare ratings before reading blind-map.json.',
  };
  await writeFile(join(reportDirectory, 'summary.json'), JSON.stringify(summary, null, 2));
  process.stdout.write(`\n${JSON.stringify(summary, null, 2)}\n`);
} finally {
  for (const item of proxies) await closeHttp(item.proxy);
  await rm(scratchDirectory, { recursive: true, force: true });
}
