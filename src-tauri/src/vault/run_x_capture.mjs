import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';

const { spawnSync } = childProcess;

childProcess.spawnSync = (command, args, options) => {
  if (command !== 'ego-browser' || args?.length !== 1 || args[0] !== 'nodejs' || typeof options?.input !== 'string') {
    return spawnSync(command, args, options);
  }

  // Older vault scripts lose the login regexp's slash escapes when building the browser script.
  const script = options.input.replace('//i/flow/login|/login/', String.raw`/\/i\/flow\/login|\/login/`);
  // The early returns must be inside a function when Ego Browser evaluates the script in its REPL.
  const input = `await (async () => {\n${script}\n})()`;
  return spawnSync(command, args, { ...options, input });
};
syncBuiltinESMExports();

await import(pathToFileURL(process.argv[1]).href);
