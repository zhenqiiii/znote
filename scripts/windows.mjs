import { execFileSync } from 'node:child_process'
import { mkdir, readFile, copyFile } from 'node:fs/promises'

const { version } = JSON.parse(await readFile('package.json', 'utf8'))
execFileSync('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', '../.build/znote-sync.exe', '.'], {
  cwd: 'sync',
  stdio: 'inherit',
  env: { ...process.env, CGO_ENABLED: '0', GOOS: 'windows', GOARCH: 'amd64' },
})
const publish = [
  'publish',
  'windows/Znote.csproj',
  '-c',
  'Release',
  '-o',
  '.build/win-x64',
  '-p:Version=' + version,
  '-p:UseSharedCompilation=false',
]
if (process.argv.includes('--no-restore')) publish.push('--no-restore')
execFileSync('dotnet', publish, { stdio: 'inherit' })
await mkdir('release', { recursive: true })
const executable = 'release/Znote-v' + version + '-Windows-x64.exe'
await copyFile('.build/win-x64/Znote.exe', executable)
console.log('已生成 ' + executable)
