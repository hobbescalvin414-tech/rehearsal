import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const home = resolve(root, '.runtime')
const profile = join(home, 'profiles', 'web')
const modules = join(profile, 'node_modules')

function run(args, quiet = false) {
  const result = spawnSync('dsh', ['web', ...args], {
    env: { ...process.env, DSH_HOME: home },
    stdio: ['inherit', quiet ? 'ignore' : 'inherit', 'inherit'],
    shell: process.platform === 'win32'
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

// Use a separate profile so the normal web and desktop profiles stay untouched.
run(['--dump-config'], true)
mkdirSync(modules, { recursive: true })
const plugin = join(modules, 'dsh-rehearsal')
if (!existsSync(plugin)) symlinkSync(join(root, 'packages', 'dsh'), plugin, 'junction')
const patch = join(profile, 'rehearsal.yml')
writeFileSync(patch, '- insert:\n    - id: rehearsal\n      name: dsh-rehearsal\n')
run(['--patch', patch, '--port', '0', ...(process.argv.includes('--no-open') ? ['--no-open'] : [])])

