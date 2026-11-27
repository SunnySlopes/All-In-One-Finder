#!/usr/bin/env node
// Dispatch to the platform root build script (build-win.bat / build-macos.sh / build-linux.sh).
// Cross-OS packaging is intentionally unsupported — run on the target OS.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const platform = process.platform;

let command;
let args;
if (platform === 'win32') {
  command = path.join(root, 'build-win.bat');
  args = [];
} else if (platform === 'darwin') {
  command = 'bash';
  args = [path.join(root, 'build-macos.sh')];
} else if (platform === 'linux') {
  command = 'bash';
  args = [path.join(root, 'build-linux.sh')];
} else {
  console.error(`Unsupported platform for Tauri packaging: ${platform}`);
  console.error('Use build-win.bat / build-macos.sh / build-linux.sh on the matching OS.');
  process.exit(1);
}

const result = spawnSync(command, args, { stdio: 'inherit', cwd: root, shell: platform === 'win32' });
process.exit(result.status ?? 1);
