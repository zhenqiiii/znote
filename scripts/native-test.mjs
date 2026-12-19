import { execFileSync } from 'node:child_process'
if (process.platform === 'darwin') execFileSync('bash', ['tests/files.sh'], { stdio: 'inherit' })
if (process.platform === 'win32')
  execFileSync('dotnet', ['run', '--project', 'tests/Windows/Files.csproj'], { stdio: 'inherit' })
