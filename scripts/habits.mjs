// Builds assets/habits.svg and assets/habits-light.svg from the GitHub GraphQL API.
// Needs GH_TOKEN. With the repo scope, private contributions are counted too.
// Repository names never appear in the output, only aggregates.
import { writeFile } from 'node:fs/promises';

const TOKEN = process.env.GH_TOKEN;
const DAYS = Number(process.env.HABITS_DAYS ?? 60);
const TZ = process.env.HABITS_TZ ?? 'Asia/Seoul';
const OUT = process.env.HABITS_OUT ?? 'assets';
if (!TOKEN) throw new Error('GH_TOKEN is required');

const gql = async (query, variables) => {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  return json.data;
};

const since = new Date(Date.now() - DAYS * 86400000).toISOString();
const { viewer } = await gql(
  `query($from: DateTime!) {
    viewer {
      id
      contributionsCollection(from: $from) {
        commitContributionsByRepository(maxRepositories: 100) {
          repository { owner { login } name primaryLanguage { name color } }
        }
      }
    }
  }`,
  { from: since },
);

// Feature branch work only reaches the default branch as squash merges, so PR commits are read too.
const commits = new Map();
const add = (oid, date, lang, repo) => {
  if (!commits.has(oid)) commits.set(oid, { date: new Date(date), lang, repo });
};

// Private org contributions come back as restricted counts, so repositories are listed directly.
const repoList = new Map();
for (const { repository: r } of viewer.contributionsCollection.commitContributionsByRepository) repoList.set(`${r.owner.login}/${r.name}`, r);
let repoCursor = null;
for (let page = 0; page < 5; page++) {
  const data = await gql(
    `query($after: String) {
      viewer { repositoriesContributedTo(first: 100, after: $after, includeUserRepositories: true, contributionTypes: [COMMIT, PULL_REQUEST]) {
        nodes { owner { login } name pushedAt primaryLanguage { name color } }
        pageInfo { hasNextPage endCursor }
      } }
    }`,
    { after: repoCursor },
  );
  const page_ = data.viewer.repositoriesContributedTo;
  for (const r of page_.nodes) if (new Date(r.pushedAt) >= new Date(since)) repoList.set(`${r.owner.login}/${r.name}`, r);
  if (!page_.pageInfo.hasNextPage) break;
  repoCursor = page_.pageInfo.endCursor;
}

for (const r of repoList.values()) {
  let cursor = null;
  for (let page = 0; page < 10; page++) {
    const data = await gql(
      `query($owner: String!, $name: String!, $since: GitTimestamp!, $author: ID!, $after: String) {
        repository(owner: $owner, name: $name) {
          defaultBranchRef { target { ... on Commit {
            history(since: $since, author: { id: $author }, first: 100, after: $after) {
              nodes { oid authoredDate }
              pageInfo { hasNextPage endCursor }
            }
          } } }
        }
      }`,
      { owner: r.owner.login, name: r.name, since, author: viewer.id, after: cursor },
    );
    const history = data.repository?.defaultBranchRef?.target?.history;
    if (!history) break;
    for (const { oid, authoredDate } of history.nodes) add(oid, authoredDate, r.primaryLanguage, `${r.owner.login}/${r.name}`);
    if (!history.pageInfo.hasNextPage) break;
    cursor = history.pageInfo.endCursor;
  }
}

const repos = new Set();
for (const c of commits.values()) if (c.repo) repos.add(c.repo);
let prCursor = null;
for (let page = 0; page < 10; page++) {
  const data = await gql(
    `query($from: DateTime!, $after: String) {
      viewer { contributionsCollection(from: $from) {
        pullRequestContributions(first: 50, after: $after) {
          nodes { pullRequest {
            repository { owner { login } name primaryLanguage { name color } }
            commits(first: 100) { nodes { commit { oid authoredDate author { user { id } } } } }
          } }
          pageInfo { hasNextPage endCursor }
        }
      } }
    }`,
    { from: since, after: prCursor },
  );
  const prs = data.viewer.contributionsCollection.pullRequestContributions;
  for (const { pullRequest: pr } of prs.nodes) {
    if (!pr) continue;
    for (const { commit } of pr.commits.nodes) {
      if (commit.author?.user?.id !== viewer.id || new Date(commit.authoredDate) < new Date(since)) continue;
      add(commit.oid, commit.authoredDate, pr.repository.primaryLanguage, `${pr.repository.owner.login}/${pr.repository.name}`);
    }
  }
  if (!prs.pageInfo.hasNextPage) break;
  prCursor = prs.pageInfo.endCursor;
}

const local = date => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23', weekday: 'short' })
      .formatToParts(date)
      .map(p => [p.type, p.value]),
  );
  return { hour: Number(parts.hour), weekday: parts.weekday };
};

const hours = Array(24).fill(0);
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const weekdays = Object.fromEntries(WEEKDAYS.map(d => [d, 0]));
const langs = new Map();
for (const c of commits.values()) {
  const { hour, weekday } = local(c.date);
  hours[hour]++;
  weekdays[weekday]++;
  if (c.lang) {
    const entry = langs.get(c.lang.name) ?? { name: c.lang.name, color: c.lang.color ?? '#999999', count: 0 };
    entry.count++;
    langs.set(c.lang.name, entry);
  }
}

const total = commits.size;
const repoCount = repos.size;
const peakHour = hours.indexOf(Math.max(...hours));
const busiestDay = WEEKDAYS.reduce((a, b) => (weekdays[b] > weekdays[a] ? b : a), WEEKDAYS[0]);
const persona =
  peakHour < 5 ? 'Midnight hacker' : peakHour < 12 ? 'Early bird' : peakHour < 18 ? 'Daytime coder' : 'Night owl';
const langTotal = [...langs.values()].reduce((s, l) => s + l.count, 0) || 1;
const topLangs = [...langs.values()].sort((a, b) => b.count - a.count).slice(0, 5);

const W = 980;
const H = 300;
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmtHour = h => `${String(h).padStart(2, '0')}:00`;

const render = theme => {
  const dark = theme === 'dark';
  const T = dark
    ? { bg: '#1a1b27', title: '#F3F3F7', sub: '#9A9AAE', body: '#CFCFDC', grid: '#2c2d3a', glow: 0.35 }
    : { bg: '#FFFFFF', title: '#1F2030', sub: '#6B6B80', body: '#3A3B4A', grid: '#ECECF3', glow: 0.32 };
  const c1 = dark ? '#FF9AD5' : '#E0559F';
  const c2 = dark ? '#C79BFF' : '#A77BEA';

  // hours chart
  const hx = 28, hy = 118, hw = 520, hh = 118;
  const max = Math.max(1, ...hours);
  const slot = hw / 24;
  const bars = hours
    .map((n, h) => {
      const bh = Math.max(n ? 4 : 2, (n / max) * hh);
      const op = n ? 1 : 0.25;
      return `<rect x="${(hx + h * slot + 2).toFixed(1)}" y="${(hy + hh - bh).toFixed(1)}" width="${(slot - 4).toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="url(#bar)" opacity="${op}"/>`;
    })
    .join('');
  const hourLabels = [0, 6, 12, 18, 23]
    .map(h => `<text x="${(hx + h * slot + slot / 2).toFixed(1)}" y="${hy + hh + 18}" text-anchor="middle" class="l">${h}h</text>`)
    .join('');

  // weekdays
  const wx = 600, wy = 118;
  const wmax = Math.max(1, ...Object.values(weekdays));
  const week = WEEKDAYS.map((d, i) => {
    const r = 9 + (weekdays[d] / wmax) * 8;
    const cx = wx + i * 50 + 16;
    return `<circle cx="${cx}" cy="${wy + 18}" r="${r.toFixed(1)}" fill="${c2}" fill-opacity="${weekdays[d] ? 0.85 : 0.2}"/><text x="${cx}" y="${wy + 50}" text-anchor="middle" class="l">${d[0]}</text>`;
  }).join('');

  // languages
  const lx = 600, ly = 212, lw = 352;
  let offset = 0;
  const stack = topLangs
    .map(l => {
      const w = (l.count / langTotal) * lw;
      const seg = `<rect x="${(lx + offset).toFixed(1)}" y="${ly}" width="${Math.max(w - 2, 2).toFixed(1)}" height="10" rx="5" fill="${l.color}"/>`;
      offset += w;
      return seg;
    })
    .join('');
  const legend = topLangs
    .map((l, i) => {
      const x = lx + (i % 3) * 128;
      const y = ly + 32 + Math.floor(i / 3) * 20;
      return `<circle cx="${x + 5}" cy="${y - 4}" r="4.5" fill="${l.color}"/><text x="${x + 15}" y="${y}" class="b">${esc(l.name)} <tspan class="l">${Math.round((l.count / langTotal) * 100)}%</tspan></text>`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Coding habits">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient>
    <linearGradient id="bar" x1="0" y1="1" x2="0" y2="0"><stop offset="0%" stop-color="${c2}"/><stop offset="100%" stop-color="${c1}"/></linearGradient>
    <radialGradient id="glow" cx="0.9" cy="0.1" r="0.6"><stop offset="0%" stop-color="${c2}" stop-opacity="${T.glow}"/><stop offset="100%" stop-color="${c2}" stop-opacity="0"/></radialGradient>
  </defs>
  <style>
    .t{font:700 20px ${FONT};fill:${T.title}}
    .s{font:500 13px ${FONT};fill:${T.sub}}
    .h{font:600 12px ${FONT};fill:${T.sub};letter-spacing:.04em}
    .b{font:500 12.5px ${FONT};fill:${T.body}}
    .l{font:500 11px ${FONT};fill:${T.sub}}
    .p{font:700 12px ${FONT};fill:${c1}}
  </style>
  <rect x="1" y="1" width="${W - 2}" height="${H - 2}" rx="20" fill="${T.bg}"/>
  <rect x="1" y="1" width="${W - 2}" height="${H - 2}" rx="20" fill="url(#glow)"/>
  <rect x="1" y="1" width="${W - 2}" height="${H - 2}" rx="20" fill="none" stroke="url(#g)" stroke-opacity="${dark ? 0.6 : 0.85}" stroke-width="1.5"/>
  <text x="28" y="50" class="t">Coding Habits</text>
  <text x="28" y="74" class="s">${total} commits across ${repoCount} repos in the last ${DAYS} days</text>
  <rect x="${W - 28 - 150}" y="32" width="150" height="28" rx="14" fill="${c1}" fill-opacity="0.16" stroke="${c1}" stroke-opacity="0.55"/>
  <text x="${W - 28 - 75}" y="51" text-anchor="middle" class="p">${persona}</text>
  <text x="${hx}" y="104" class="h">BY HOUR</text>
  <text x="${hx + hw}" y="104" text-anchor="end" class="l">Peak at ${fmtHour(peakHour)}</text>
  <line x1="${hx}" y1="${hy + hh}" x2="${hx + hw}" y2="${hy + hh}" stroke="${T.grid}"/>
  ${bars}
  ${hourLabels}
  <text x="${wx}" y="104" class="h">BY WEEKDAY</text>
  <text x="${W - 28}" y="104" text-anchor="end" class="l">Busiest on ${busiestDay}</text>
  ${week}
  <text x="${lx}" y="${ly - 10}" class="h">LANGUAGES</text>
  ${stack}
  ${legend}
</svg>
`;
};

await writeFile(`${OUT}/habits.svg`, render('dark'));
await writeFile(`${OUT}/habits-light.svg`, render('light'));
console.log(`habits: ${total} commits, ${repoCount} repos, peak ${peakHour}h, ${topLangs.length} languages`);
