import { spawn } from 'node:child_process';

const services = [
  { name: 'api', workspace: '@product-name/api' },
  { name: 'dashboard', workspace: '@product-name/dashboard' },
];

const children = services.map((service) => {
  const child = spawn('npm', ['run', 'dev', '-w', service.workspace], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  child.on('exit', (code) => {
    if (code !== null && code !== 0) {
      process.stderr.write(`${service.name} exited with code ${String(code)}\n`);
    }
  });
  return child;
});

function shutdown(signal) {
  for (const child of children) {
    if (!child.killed) {
      child.kill(signal);
    }
  }
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
