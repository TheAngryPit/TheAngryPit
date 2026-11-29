import assert from 'node:assert/strict';
import test from 'node:test';
import { collectUpstream, creditFor } from '../scripts/upstream.mjs';

const work = 'Reported by @TheAngryPit.\n\n## Worked on by\n\n- @TheAngryPit\n\n<!-- openclaw-publication:example -->';
const bot = { user: { login: 'roboclaw-bot' } };

test('credits the public worked-on footer even after a report line', () => {
  assert.equal(creditFor({ ...bot, body: work }), 'worked-on-by');
  assert.equal(creditFor({ ...bot, body: 'Reported by @TheAngryPit.' }), null);
  assert.equal(creditFor({ ...bot, body: '## Worked on by\n- @TheAngryPit-other\n## Mentions\n- @TheAngryPit' }), null);
  assert.equal(creditFor({ ...bot, body: 'Requested and co-authored by @TheAngryPit.' }), 'explicit-contribution');
});

test('counts each merged third-party PR once and keeps authorship distinct', async () => {
  const makePR = (repo, number, author, body) => ({
    html_url: `https://github.com/${repo}/pull/${number}`,
    user: { login: author }, body, pull_request: { merged_at: '2026-11-24T13:02:14Z' },
  });
  const authored = makePR('openclaw/openclaw', 10, 'TheAngryPit', '');
  const own = makePR('TheAngryPit/fork', 11, 'TheAngryPit', '');
  const credited = makePR('openclaw/openclaw', 204071, 'roboclaw-bot', work);
  const reported = makePR('openclaw/openclaw', 12, 'roboclaw-bot', 'Reported by @TheAngryPit.');
  const result = await collectUpstream({ fetchImpl: async (url) => {
    const q = url.searchParams.get('q');
    assert.match(q, /^is:public is:pr is:merged /);
    const items = q.includes('author:') ? [authored, own] : [authored, credited, reported];
    return Response.json({ incomplete_results: false, total_count: items.length, items });
  } });
  assert.deepEqual([result.total, result.direct, result.credited], [2, 1, 1]);
  assert.deepEqual(result.repositories, [{ repo: 'openclaw/openclaw', count: 2 }]);
  assert.ok(result.prs.some(pr => pr.url.endsWith('/204071') && pr.credit === 'worked-on-by'));
});
