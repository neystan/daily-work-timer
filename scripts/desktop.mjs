// Keep the Windows source-build toolchain, Cargo cache and build outputs on the user-selected F: drive.
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const developmentRoot = process.env.DAILY_TIMER_DEVTOOLS || 'F:\\DevTools';
const cargoHome = join(developmentRoot, 'cargo');
const rustupHome = join(developmentRoot, 'rustup');
const cargoBinary = join(cargoHome, 'bin', 'cargo.exe');
const targetDirectory = join(developmentRoot, 'cargo-targets', 'daily-work-timer');
const tempDirectory = join(developmentRoot, 'Temp');
const [command = 'dev', ...args] = process.argv.slice(2);

if (process.platform !== 'win32') {
  console.error('This desktop build wrapper currently targets Windows 11 x64. Browser preview uses npm run dev.');
  process.exit(1);
}
if (!existsSync(cargoBinary) && command !== 'info') {
  console.error(`Rust is not ready at ${cargoBinary}. See docs/development/windows-toolchain.md.`);
  process.exit(1);
}
mkdirSync(targetDirectory, { recursive: true });
mkdirSync(tempDirectory, { recursive: true });
const environment = {
  ...process.env,
  CARGO_HOME: cargoHome,
  RUSTUP_HOME: rustupHome,
  CARGO_TARGET_DIR: targetDirectory,
  CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || '4',
  TEMP: tempDirectory,
  TMP: tempDirectory,
  PATH: `${join(cargoHome, 'bin')};${process.env.PATH || ''}`,
};

const executable = command === 'cargo' ? cargoBinary : process.execPath;
const argumentsList = command === 'cargo'
  ? args
  : [join(projectDirectory, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), command, ...args];
const child = spawn(executable, argumentsList, { cwd: projectDirectory, env: environment, stdio: 'inherit' });
child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
