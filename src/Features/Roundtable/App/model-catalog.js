const fs = require('fs'), os = require('os'), path = require('path');
// Optimization: cache parsed catalog entries by (file, mtimeMs, size, ino) so repeated GET /api/model-catalog/gpt
// and autoTurn() lookups skip synchronous disk reads + JSON.parse when models_cache.json has not changed.
const catalogCache = new Map();
function readCodexCatalog(file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json')) {
  /* Old uncached implementation replaced by mtime/size-validated cache below:
  try {
    const result = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (result.models || []).filter((model) => typeof model.slug === 'string' && model.visibility !== 'hide')
      .map((model) => ({ id: model.slug, label: model.display_name || model.slug,
        efforts: ['default', ...(model.supported_reasoning_levels || []).map((level) => level.effort).filter((effort) => typeof effort === 'string')] }));
  } catch { return []; }
  */
  try {
    const stats = fs.statSync(file);
    const stamp = `${stats.mtimeMs}:${stats.size}:${stats.ino}`;
    const cached = catalogCache.get(file);
    if (cached && cached.stamp === stamp) return cached.models;
    const result = JSON.parse(fs.readFileSync(file, 'utf8'));
    const models = (result.models || []).filter((model) => typeof model.slug === 'string' && model.visibility !== 'hide')
      .map((model) => ({ id: model.slug, label: model.display_name || model.slug,
        efforts: ['default', ...(model.supported_reasoning_levels || []).map((level) => level.effort).filter((effort) => typeof effort === 'string')] }));
    catalogCache.set(file, { stamp, models });
    return models;
  } catch {
    catalogCache.delete(file);
    return [];
  }
}
module.exports = { readCodexCatalog };
