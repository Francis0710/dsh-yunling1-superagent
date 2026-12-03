/**
 * `superagent_doctor` — environment and capability self-check (§21.5).
 *
 * Runs on the host, never mutates state, and reports one row per capability a
 * stranger needs before trusting the plugin: runtime fit, the services the tool
 * surface depends on, the presence endpoint, and the durable ledger file.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_ROOT = fileURLToPath(new URL('..', import.meta.url))

/** @returns {{ version: string | null, engines: Record<string, string> | null }} */
function readPackage() {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'package.json'), 'utf8'))
    return {
      version: typeof parsed.version === 'string' ? parsed.version : null,
      engines: typeof parsed.engines === 'object' && parsed.engines !== null ? parsed.engines : null,
    }
  } catch {
    return { version: null, engines: null }
  }
}

/** @returns {string | null} the running DSH runtime version, read from the install tree. */
function runtimeVersion() {
  const bases = []
  const resources = typeof process.resourcesPath === 'string' ? process.resourcesPath : null
  if (resources !== null) {
    bases.push(path.join(resources, 'app.asar', 'node_modules'))
    bases.push(path.join(resources, 'app.asar.unpacked', 'node_modules'))
    bases.push(path.join(resources, 'app', 'node_modules'))
  }
  if (typeof process.execPath === 'string' && process.execPath.length > 0) {
    bases.push(path.join(path.dirname(process.execPath), 'resources', 'app.asar', 'node_modules'))
    bases.push(path.join(path.dirname(process.execPath), 'resources', 'app.asar.unpacked', 'node_modules'))
  }
  if (typeof process.env.DSH_INSTALL_DIR === 'string' && process.env.DSH_INSTALL_DIR.length > 0) {
    bases.push(path.join(process.env.DSH_INSTALL_DIR, 'node_modules'))
  }
  for (const base of bases) {
    try {
      const file = path.join(base, '@deepseek-ai', 'dsh-app-boot', 'package.json')
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (typeof parsed.version === 'string') return parsed.version
    } catch {
      /* try next candidate */
    }
  }
  return null
}

/** @param {string} directory */
function writable(directory) {
  try {
    fs.accessSync(directory, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * @param {{ ctx: object, store: object }} deps
 * @returns {Promise<{ok: boolean, version: string | null, checks: object[]}>}
 */
export async function doctorReport({ ctx, store, session }) {
  const pkg = readPackage()
  const runtime = runtimeVersion()
  const service = name => (ctx !== null && typeof ctx === 'object' && typeof ctx.get === 'function' ? ctx.get(name) : undefined)
  const sessions = service('sessions')
  const subagents = service('subagents')
  const worktrees = service('worktrees')
  const userQuestions = service('userQuestions')
  const connection = service('connection')
  const checks = []

  const push = (id, label, ok, detail) => checks.push({ id, label, ok: ok === true, detail: String(detail ?? '') })

  push('plugin', '插件版本', pkg.version !== null, pkg.version ?? 'package.json 不可读')
  const enginesDsh = typeof pkg.engines?.dsh === 'string' ? pkg.engines.dsh : null
  const runtimeOk = runtime !== null && /^0\.2\.(2-rc|3-alpha)/.test(runtime)
  push('runtime', 'DSH 运行时版本', runtimeOk, `runtime=${runtime ?? '未知'}；声明 ${enginesDsh ?? '（无）'}`)
  push('platform', '平台', true, `${process.platform}/${process.arch} · node ${process.version}`)
  push('cwd', '工作目录可写', writable(process.cwd()), process.cwd())
  push('sessions', 'sessions 服务', typeof sessions?.list === 'function', typeof sessions?.list === 'function' ? `${sessions.list().length} 个会话` : '不可用')
  push('userquestions', 'userQuestions 服务', typeof userQuestions?.askTimed === 'function', typeof userQuestions?.askTimed === 'function' ? 'ask/askTimed 可用' : '不可用')
  push('subagents', 'subagents 服务', typeof subagents?.startActivation === 'function', typeof subagents?.resolveMaxDepth === 'function' ? `maxDepth=${String(subagents.resolveMaxDepth())}` : '不可用')
  push('worktrees', 'worktrees 服务', worktrees !== undefined && worktrees !== null, worktrees === undefined || worktrees === null ? '不可用（可延后）' : '可用')

  let snapshotPath = null
  try {
    const view = session === undefined || session === null ? null : await store.view(session)
    snapshotPath = view?.path ?? null
  } catch {
    snapshotPath = null
  }
  const storeOk = typeof snapshotPath === 'string' && writable(path.dirname(snapshotPath))
  push('store', '账本快照目录', storeOk, snapshotPath ?? '无法解析快照路径')

  let presenceOk = false
  try {
    const { presenceSnapshot } = await import('./presence.js')
    const payload = await presenceSnapshot({ ctx, store })
    presenceOk = payload.ok === true
    const children = Array.isArray(payload.roots) ? payload.roots.reduce((n, root) => n + root.children.length, 0) : 0
    push('presence', 'presence 数据源', presenceOk, presenceOk ? `可见子代理 ${children} 个` : payload.error?.code ?? 'UNKNOWN')
  } catch (error) {
    push('presence', 'presence 数据源', false, String(error?.message ?? error))
  }
  const fetchRoutes = connection !== undefined && connection !== null ? connection.fetch : undefined
  push('route', '认证 fetch 路由', typeof fetchRoutes?.register === 'function', typeof fetchRoutes?.register === 'function' ? 'connection.fetch 可用（/api/superagent/presence）' : '不可用')

  const ok = checks.every(check => check.ok || check.id === 'worktrees')
  return { ok, version: pkg.version, platform: `${process.platform}/${process.arch}`, node: process.version, checks }
}