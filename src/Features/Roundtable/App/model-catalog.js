const fs = require('fs'), os = require('os'), path = require('path');
function readCodexCatalog(file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json')) {
  try {
    const result = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (result.models || []).filter((model) => typeof model.slug === 'string' && model.visibility !== 'hide')
      .map((model) => ({ id: model.slug, label: model.display_name || model.slug,
        efforts: ['default', ...(model.supported_reasoning_levels || []).map((level) => level.effort).filter((effort) => typeof effort === 'string')] }));
  } catch { return []; }
}
module.exports = { readCodexCatalog };
