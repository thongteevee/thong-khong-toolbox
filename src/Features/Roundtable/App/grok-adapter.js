// Compatibility re-export for the Grok CLI adapter & auth helpers (backed by cli-adapters.js).
const {
  EXTRA_ADAPTERS,
  parseStreamEvent,
  readGrokAuthFile,
  parseGrokAbout,
  checkGrokAuth,
} = require('./cli-adapters');

module.exports = {
  grokAdapter: EXTRA_ADAPTERS.grok,
  parseGrokLine: (o) => parseStreamEvent(o, 'Grok error'),
  readGrokAuthFile,
  parseGrokAbout,
  checkGrokAuth,
};
