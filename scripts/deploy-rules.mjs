// 部署 Firestore／Storage 規則，發布後讀回線上內容核對。
// 直接呼叫 Firebase Rules API，部署帳號只需要 roles/firebaserules.admin。
//
// smes-e1dc3 由多個系統共用，規則是整份覆蓋，所以發布前會先看線上那一份：
//   內容和本 repo 相同，或帶有本 repo 的發布標記 → 可以發布
//   其他情況代表別的系統改過規則 → 停下，不覆蓋
//
// 用法：ACCESS_TOKEN=... node scripts/deploy-rules.mjs [--check]
//   --check 只比對線上規則與本機檔案，不發布
//   OVERWRITE_RULES=true 略過上述保護（已人工合併兩邊規則時才使用）
//   在本機用個人 Google 帳號執行時，另外設定 QUOTA_PROJECT=smes-e1dc3
import { readFile } from 'node:fs/promises'
import process from 'node:process'

const PROJECT_ID = 'smes-e1dc3'
const API = 'https://firebaserules.googleapis.com/v1'
const MARKER = 'cagoooo-repair--'
const TARGETS = [
  { file: 'firestore.rules', release: 'cloud.firestore' },
  { file: 'storage.rules', release: `firebase.storage/${PROJECT_ID}.firebasestorage.app` },
]

const token = process.env.ACCESS_TOKEN
if (!token) throw new Error('缺少 ACCESS_TOKEN')
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
if (process.env.QUOTA_PROJECT) headers['x-goog-user-project'] = process.env.QUOTA_PROJECT
const checkOnly = process.argv.includes('--check')
const overwrite = process.env.OVERWRITE_RULES === 'true'

async function call(method, path, body) {
  const response = await fetch(`${API}/${path}`, {
    method,
    headers,
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${path} 失敗（${response.status}）：${text}`)
  return JSON.parse(text)
}

const normalize = (text) => text.replace(/\r\n/g, '\n').trim()

async function readLive({ file, release, source }) {
  const { rulesetName } = await call('GET', `projects/${PROJECT_ID}/releases/${release}`)
  const ruleset = await call('GET', rulesetName)
  const live = ruleset.source.files[0]
  return {
    same: normalize(live.content) === normalize(source),
    ours: live.name === MARKER + file,
  }
}

async function publish(targets) {
  // 兩份都通過檢查才開始，避免只發布一半
  const blocked = []
  for (const target of targets) {
    const live = await readLive(target)
    if (!live.same && !live.ours) blocked.push(target.file)
  }
  if (blocked.length > 0 && !overwrite) {
    console.log(`::error::線上規則被其他系統改過，已停止發布：${blocked.join('、')}。請先把線上內容合併進本 repo，做法見 DEPLOYMENT_RULES.md`)
    return false
  }

  // 先建立全部規則集：任一份語法有誤就會在這裡停下
  for (const target of targets) {
    const ruleset = await call('POST', `projects/${PROJECT_ID}/rulesets`, {
      source: { files: [{ name: MARKER + target.file, content: target.source }] },
    })
    target.rulesetName = ruleset.name
  }
  for (const { file, release, rulesetName } of targets) {
    const name = `projects/${PROJECT_ID}/releases/${release}`
    await call('PATCH', name, { release: { name, rulesetName } })
    console.log(`已發布 ${file} → ${release}`)
  }
  return true
}

const targets = await Promise.all(
  TARGETS.map(async (target) => ({ ...target, source: await readFile(target.file, 'utf8') })),
)

if (!checkOnly && !(await publish(targets))) {
  process.exitCode = 1
} else {
  for (const target of targets) {
    const { same } = await readLive(target)
    console.log(`${same ? '✅ 線上與檔案一致' : '❌ 線上與檔案不同'}：${target.file}`)
    if (!same) process.exitCode = 1
  }
}
