import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, lstat, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { MAX_EVIDENCE_BYTES, measureArtifact, tapFailureNames } from '../../protocol/artifact-evidence.mjs'

const exec = promisify(execFile)
// The arguments after the script are data; never interpolate Worker input into shell code.
const script = 'set -eu; mkdir /tmp/work; cd /tmp/work; if [ -f /base.tar ]; then tar -xf /base.tar; fi; git apply -- /evidence/change.patch; exec node --test --test-reporter=tap -- "$@"'
const validPath = (path) => typeof path === 'string' && path.length <= 200
  && /^(?:[a-zA-Z0-9_][\w.-]*\/)*[a-zA-Z0-9_][\w.-]*\.(?:cjs|mjs|js)$/.test(path)

export async function rerunNodeTap({ config, workspace, patch, tests }) {
  if (!Array.isArray(tests) || !tests.length || tests.length > 16 || !tests.every(validPath)) {
    return { failure: '测试文件清单无效：只支持相对路径下的 Node 测试文件。' }
  }
  const image = config?.dockerImage
  if (typeof image !== 'string' || !/^[\w./:-]+@sha256:[a-f0-9]{64}$/.test(image)) {
    return { failure: '宿主未配置固定镜像的隔离验证器；未运行测试。' }
  }
  const archive = workspace && Object.hasOwn(config.bases ?? {}, workspace) ? config.bases[workspace] : undefined
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_CONFIG: process.env.DOCKER_CONFIG,
    ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}) }
  const options = { env, encoding: 'buffer', timeout: 45_000, maxBuffer: MAX_EVIDENCE_BYTES }
  const dir = await mkdtemp(join(tmpdir(), 'whale-verification-'))
  const container = `whale-verify-${randomUUID()}`
  try {
    const mounts = ['--mount', `type=bind,src=${dir},dst=/evidence,readonly`]
    if (archive !== undefined) {
      if (typeof archive !== 'string' || !isAbsolute(archive) || archive.includes(',')
        || !await lstat(archive).then((stat) => stat.isFile() && stat.size <= 100 * 1024 ** 2).catch(() => false)) {
        return { failure: '宿主配置的基线归档不可用。' }
      }
      mounts.push('--mount', `type=bind,src=${archive},dst=/base.tar,readonly`)
    }
    await chmod(dir, 0o755)
    await writeFile(join(dir, 'change.patch'), patch, { mode: 0o444 })
    await chmod(join(dir, 'change.patch'), 0o444)
    let stdout
    let success = false
    try {
      ;({ stdout } = await exec('docker', ['run', '--rm', '--pull=never', '--name', container,
        '--network=none', '--read-only', '--user=65534:65534', '--pids-limit=64', '--memory=256m', '--cpus=1',
        '--cap-drop=ALL', '--security-opt=no-new-privileges', '--ulimit', 'core=0',
        '--tmpfs', '/tmp:rw,nosuid,nodev,size=192m,mode=1777', '--env', 'HOME=/tmp',
        ...mounts, '--entrypoint', '/bin/sh', image, '-c', script, 'whale-verify', ...new Set(tests)], options))
      success = true
    } catch (error) {
      if (error?.code !== 1) return { failure: '隔离复跑不可用、已超时或超出输出上限；未确认测试结果。' }
      stdout = error.stdout
    }
    let counts
    try { counts = await measureArtifact('test', stdout) } catch {
      return { failure: '复跑未产生完整的 TAP 报告：补丁可能无法应用到宿主基线，或测试未成功启动。' }
    }
    return { counts, ...(counts.failed ? { failedTests: tapFailureNames(stdout).slice(0, 16) } : {}), ...(!success || counts.failed || !counts.passed
      ? { failure: '宿主复跑未通过：存在失败，或没有实际通过的测试。' } : {}) }
  } finally {
    await exec('docker', ['rm', '-f', container], { ...options, timeout: 5_000 }).catch(() => {})
    await rm(dir, { recursive: true, force: true })
  }
}
