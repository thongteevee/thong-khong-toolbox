// Agent rules and skills installed from public GitHub repos (AGENTS.md, CLAUDE.md, DESIGN.md, SKILL.md, ...).
// Files are only read as text and added to chat prompts; nothing from a repo is ever run.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const API = () => process.env.GITHUB_API_BASE || 'https://api.github.com';
const RAW = () => process.env.GITHUB_RAW_BASE || 'https://raw.githubusercontent.com';
const RULE_FILE = /(^|\/)(AGENTS|CLAUDE|GEMINI|DESIGN|SKILL)\.md$/i;
const MAX_FILE = 20000;   // chars kept per file
const MAX_PROMPT = 40000; // chars of installed rules per prompt
const MAX_FILES = 40;

// "owner/repo", "github.com/owner/repo" or a full github.com URL (any extra path is ignored).
function parseRepo(input) {
  const s = String(input || '').trim().replace(/\.git$/, '');
  const m = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)/i) || s.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (!m || m[1] === '.' || m[2] === '.' || m[1] === '..' || m[2] === '..') throw new Error('Paste a GitHub repo, like github.com/owner/repo.');
  return { owner: m[1], repo: m[2] };
}

async function getJson(url, fetchImpl) {
  const r = await fetchImpl(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'roundtable' } });
  if (r.status === 404) throw new Error('That repo was not found, or it is private.');
  if (r.status === 403 || r.status === 429) throw new Error('GitHub is limiting requests right now. Try again in a few minutes.');
  if (!r.ok) throw new Error(`GitHub answered ${r.status}.`);
  return r.json();
}

async function getText(owner, repo, ref, file, fetchImpl) {
  const r = await fetchImpl(`${RAW()}/${owner}/${repo}/${encodeURIComponent(ref)}/${file.split('/').map(encodeURIComponent).join('/')}`, { headers: { 'user-agent': 'roundtable' } });
  if (!r.ok) throw new Error(`Could not read ${file} (${r.status}).`);
  return (await r.text()).replace(/\r\n/g, '\n');
}

// Repo facts and the rule files it has, each with its first lines.
async function previewRepo(input, { fetchImpl = fetch } = {}) {
  const { owner, repo } = parseRepo(input);
  const meta = await getJson(`${API()}/repos/${owner}/${repo}`, fetchImpl);
  const ref = meta.default_branch || 'main';
  const tree = await getJson(`${API()}/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`, fetchImpl);
  const paths = (tree.tree || []).filter((t) => t.type === 'blob' && RULE_FILE.test(t.path) && t.path.split('/').length <= 4 && !/(^|\/)\./.test(t.path)) // hidden folders hold copies for other agent apps
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path)).slice(0, MAX_FILES);
  const files = await Promise.all(paths.map(async (t) => {
    const text = await getText(owner, repo, ref, t.path, fetchImpl).catch(() => '');
    return { path: t.path, size: t.size || text.length, preview: text.slice(0, 600) };
  }));
  return {
    repo: { fullName: meta.full_name || `${owner}/${repo}`, url: meta.html_url || `https://github.com/${owner}/${repo}`,
      description: meta.description || '', stars: meta.stargazers_count || 0, license: meta.license?.spdx_id || '', ref },
    files: files.filter((f) => f.preview),
  };
}

function createRulesStore(file) {
  const load = () => { try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(v) ? v : []; } catch { return []; } };
  const save = (list) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(list, null, 1)); fs.renameSync(file + '.tmp', file); };
  return {
    list: () => load().map(({ text, ...r }) => ({ ...r, chars: text.length, firstLine: text.split('\n').find((l) => l.trim()) || '' })),
    // The server fetches every file itself; text sent by a page is never trusted.
    async install(input, paths, { fetchImpl = fetch } = {}) {
      const { owner, repo } = parseRepo(input);
      const meta = await getJson(`${API()}/repos/${owner}/${repo}`, fetchImpl);
      const ref = meta.default_branch || 'main';
      const wanted = [...new Set((Array.isArray(paths) ? paths : []).map(String))].filter((p) => RULE_FILE.test(p) && !p.includes('..'));
      if (!wanted.length) throw new Error('Pick at least one file to install.');
      const list = load();
      const added = [];
      for (const p of wanted.slice(0, MAX_FILES)) {
        const text = (await getText(owner, repo, ref, p, fetchImpl)).slice(0, MAX_FILE);
        const repoName = meta.full_name || `${owner}/${repo}`;
        const old = list.findIndex((r) => r.repo === repoName && r.path === p);
        const rule = { id: old >= 0 ? list[old].id : crypto.randomBytes(6).toString('hex'), repo: repoName, path: p, license: meta.license?.spdx_id || '',
          enabled: true, installedAt: Date.now(), text };
        if (old >= 0) list[old] = rule; else list.push(rule);
        added.push(rule.id);
      }
      save(list);
      return added;
    },
    set(id, { enabled }) { const list = load(); const r = list.find((x) => x.id === id); if (!r) return false; r.enabled = !!enabled; save(list); return true; },
    remove(id) { const list = load(); const next = list.filter((x) => x.id !== id); if (next.length === list.length) return false; save(next); return true; },
    // Enabled rules for a prompt, newest last, capped.
    promptText() {
      let out = '';
      for (const r of load().filter((x) => x.enabled)) {
        const block = `--- From github.com/${r.repo} (${r.path}) ---\n${r.text.trim()}\n`;
        if (out.length + block.length > MAX_PROMPT) break;
        out += block;
      }
      return out;
    },
  };
}

module.exports = { parseRepo, previewRepo, createRulesStore, RULE_FILE };
