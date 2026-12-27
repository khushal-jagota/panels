// bin/panels of a release loads this first. The release build writes the JSON file beside it.
const { registerHooks } = require('node:module');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const sources = require('./stripped_source.json');
const root = pathToFileURL(join(__dirname, '../..')).href + '/';
registerHooks({
  load(url, context, next_load) {
    const source = url.startsWith(root) ? sources[url.slice(root.length)] : undefined;
    return source === undefined
      ? next_load(url, context)
      : { format: 'module', source, shortCircuit: true };
  },
});
