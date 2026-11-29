import { fileURLToPath } from 'node:url';
import { USERNAME } from './data.mjs';
import { commitSnapshot } from './refresh.mjs';

const OUT = fileURLToPath(new URL('../data/', import.meta.url));
const API = 'https://api.github.com/search/issues';
const format = 'is:public is:pr is:merged';

export function creditFor(pr, username = USERNAME) {
  if (pr.user?.login?.toLowerCase() === username.toLowerCase()) return 'authored';
  const body = pr.body || '';
  const mention = new RegExp('(?:^|[^\\w-])@' + username + '(?![\\w-])', 'i');
  const lines = body.split(/\r?\n/);
  const footer = lines.findLastIndex(line => /^#{1,6}\s+worked on by\s*:?\s*#*\s*$/i.test(line.trim()));
  if (footer !== -1) {
    for (const line of lines.slice(footer + 1)) {
      if (/^\s*(?:#|<!--)/.test(line)) break;
      if (/^\s*[-*+]\s+/.test(line) && mention.test(line)) return 'worked-on-by';
    }
  }
  const direct = /^(?:[-*]\s*)?(?:built with|original (?:contribution|design|implementation|patch|work)|reported and (?:initial patch contributed|patched|fixed) by|requested and co-authored by|proposed and directed by|co-authored by|implemented by|designed and implemented by|patch (?:contributed|written) by)\b/i;
  const nominated = lines.some(line => {
    const text = line.trim().replace(/^\*\*|^>\s*/g, '');
    const identifiesContributor = mention.test(text) || /\bV[ií]tor Cepeda Lopes\b/i.test(text);
    const originalWork = /\b(?:original (?:design|implementation|patch|contribution)|co-author attribution)\b/i.test(text);
    return identifiesContributor && (direct.test(text) || originalWork && /\b(?:belongs? to|credit(?:ed)? (?:to|as)|co-authored by)\b/i.test(text)) && text.length <= 600;
  });
  return nominated ? 'explicit-contribution' : null;
}

async function search(query, headers, fetchImpl) {
  const items = [];
  let total;
  for (let page = 1; ; page++) {
    const url = new URL(API);
    url.search = new URLSearchParams({ q: query, per_page: '100', page: String(page), sort: 'created', order: 'asc' });
    const response = await fetchImpl(url, { headers, redirect: 'error', signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`GitHub upstream search returned HTTP ${response.status}`);
    const data = await response.json();
    if (data.incomplete_results !== false || !Array.isArray(data.items) || !Number.isSafeInteger(data.total_count) || data.total_count < 0 || data.total_count > 1000) {
      throw new Error('GitHub upstream search is incomplete or exceeds its pagination limit');
    }
    total ??= data.total_count;
    if (total !== data.total_count) throw new Error('Upstream search changed during pagination');
    items.push(...data.items);
    if (page >= Math.ceil(total / 100)) break;
  }
  if (items.length !== total || new Set(items.map(item => item.html_url)).size !== total) {
    throw new Error('Upstream search pagination returned missing or duplicated PRs');
  }
  return items;
}

export async function collectUpstream({ token, fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  const headers = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'theangrypit-github-profile-refresh' };
  if (token) headers.authorization = `Bearer ${token}`;
  const authored = await search(`${format} author:${USERNAME}`, headers, fetchImpl);
  const credited = await search(`${format} "${USERNAME}" in:body`, headers, fetchImpl);
  const extraQueries = [`${format} "Vitor Cepeda Lopes" in:body`, `${format} "Vítor Cepeda Lopes" in:body`];
  for (const query of extraQueries) credited.push(...await search(query, headers, fetchImpl));
  const seen = new Set();
  const prs = [];
  for (const item of [...authored, ...credited]) {
    const url = item.html_url;
    const found = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(url || '');
    const mergedAt = item.pull_request?.merged_at;
    if (!found || !Number.isFinite(Date.parse(mergedAt))) throw new Error('Merged PR record lacks a valid GitHub URL or merge date');
    const repo = found[1];
    if (repo.split('/')[0].toLowerCase() === USERNAME.toLowerCase() || seen.has(url.toLowerCase())) continue;
    const credit = creditFor(item);
    if (!credit) continue;
    seen.add(url.toLowerCase());
    prs.push({ repo, url, mergedAt, author: item.user.login, credit });
  }
  prs.sort((a, b) => b.mergedAt.localeCompare(a.mergedAt) || a.url.localeCompare(b.url));
  const repos = new Map();
  for (const pr of prs) repos.set(pr.repo, (repos.get(pr.repo) || 0) + 1);
  const directCount = prs.filter(pr => pr.credit === 'authored').length;
  return {
    schemaVersion: 1,
    username: USERNAME,
    retrievedAt: now().toISOString(),
    total: prs.length,
    authoredMerged: authored.length,
    direct: directCount,
    credited: prs.length - directCount,
    repositories: [...repos].map(([repo, count]) => ({ repo, count })).sort((a, b) => b.count - a.count || a.repo.localeCompare(b.repo)),
    prs,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const data = await collectUpstream({ token: process.env.GITHUB_TOKEN });
    await commitSnapshot(OUT, { 'upstream.json': data });
    console.log(`Verified ${data.total} merged public upstream PRs: ${data.direct} authored, ${data.credited} with public attribution.`);
  } catch (error) {
    console.error(`Upstream refresh failed; existing data was preserved. ${error.message}`);
    process.exitCode = 1;
  }
}
