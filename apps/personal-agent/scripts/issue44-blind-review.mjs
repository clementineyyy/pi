import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const reportDirectory = resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('Pass the benchmark report directory.');
const endpoint = process.env.AGENT_MODEL_ENDPOINT?.trim();
const model = process.env.AGENT_MODEL_ID?.trim();
const apiKey = process.env.AGENT_MODEL_API_KEY?.trim();
if (!endpoint || !model || !apiKey) throw new Error('A model endpoint, model ID, and credential must be configured.');

const reviewPath = join(reportDirectory, 'blind-review.json');
const ratingsPath = join(reportDirectory, 'ratings.json');
const reviews = JSON.parse(await readFile(reviewPath, 'utf8'));
let ratings = [];
try { ratings = JSON.parse(await readFile(ratingsPath, 'utf8')); } catch {}
const rated = new Set(ratings.map((rating) => rating.blindId));
const url = new URL(endpoint);
url.pathname = `${url.pathname.replace(/\/+$/u, '')}/chat/completions`;

for (let index = 0; index < reviews.length; index += 2) {
  const batch = reviews.slice(index, index + 2).filter((review) => !rated.has(review.blindId));
  if (batch.length === 0) continue;
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'You are a blinded evaluator. Score each answer from 1 to 5 for correctness, completeness against the request, and verifiability of claims and citations. Use 3 for mixed or uncertain quality. Penalize fabricated citations, unsupported specifics, omissions, and failure to answer. Do not infer group identity. Return only JSON: {"ratings":[{"blindId":"...","correctness":1,"completeness":1,"verifiability":1,"note":"brief evidence-based reason"}]}.',
        },
        { role: 'user', content: JSON.stringify(batch) },
      ],
    }),
  });
  if (!response.ok) throw new Error(`Blind review request failed with HTTP ${response.status}: ${await response.text()}`);
  const body = await response.json();
  const content = body.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('Blind review model returned no JSON content.');
  const parsed = JSON.parse(content);
  for (const rating of parsed.ratings) {
    if (!batch.some((review) => review.blindId === rating.blindId)) throw new Error(`Unexpected blind ID ${rating.blindId}.`);
    if (![rating.correctness, rating.completeness, rating.verifiability].every((value) => Number.isInteger(value) && value >= 1 && value <= 5))
      throw new Error(`Invalid score for ${rating.blindId}.`);
    ratings.push(rating);
    rated.add(rating.blindId);
  }
  await writeFile(ratingsPath, JSON.stringify(ratings, null, 2));
  process.stdout.write(`Rated ${Math.min(index + 2, reviews.length)}/${reviews.length} anonymous answers.\n`);
}

if (ratings.length !== reviews.length) throw new Error(`Expected ${reviews.length} ratings, received ${ratings.length}.`);
