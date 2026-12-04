// Compatibility re-export for the GitHub Copilot CLI adapter & auth helpers (backed by cli-adapters.js).
const {
  EXTRA_ADAPTERS,
  parseStreamEvent,
  readCopilotConfig,
  checkCopilotAuth,
} = require('./cli-adapters');

module.exports = {
  copilotAdapter: EXTRA_ADAPTERS.copilot,
  parseCopilotLine: (o) => parseStreamEvent(o, 'Copilot error'),
  readCopilotConfig,
  checkCopilotAuth,
};
