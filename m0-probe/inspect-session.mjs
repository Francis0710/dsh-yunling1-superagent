#!/usr/bin/env node
// M0 evidence reader: scan the append-only zstd session log (concatenated frames),
// print tool calls that never got a result, and the byte size of each tool/result meta.
//
// Usage:
//   node inspect-session.mjs [sessionDirOrFile]
// Default: newest session log under %USERPROFILE%/.dsh/sessions/**/session*.jsonl.zstd
//
// Requires Node >= 22.15 (zlib zstd) or the DSH bundled Electron node:
//   "%DSH_NODE_EXECUTABLE%" --expose-internals inspect-session.mjs

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import zlib from 'node:zlib'

const MAGIC = 0xfd2fb528

/** Return [{start,end}] of concatenated zstd frames; throws on corrupt block types. */
function scanFrames(buf) {
  const frames = []
  let start = 0
  while (start + 8 <= buf.length) {
    if (buf.readUInt32LE(start) !== MAGIC) throw new Error(`not a zstd frame at byte ${start}`)
    let off = start + 4
    const fhd = buf[off++]
    const fcsFlag = (fhd >> 6) & 3
    const singleSegment = (fhd >> 5) & 1
    const checksum = (fhd >> 2) & 1
    const dictFlag = fhd & 3
    if (singleSegment === 0) off += 1 // window descriptor
    off += dictFlag === 1 ? 1 : dictFlag === 2 ? 2 : dictFlag === 3 ? 4 : 0
    off += fcsFlag === 0 ? (singleSegment ? 1 : 0) : fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8
    for (;;) {
      if (off + 3 > buf.length) return { frames, torn: start }
      const header = buf.readUIntLE(off, 3)
      off += 3
      const last = (header & 1) !== 0
      const type = (header >> 1) & 3
      const size = header >>> 3
      if (type === 3) throw new Error(`reserved block type at byte ${off - 3}`)
      off += type === 1 ? 1 : size
      if (last) break
    }
    if (checksum) off += 4
    if (off > buf.length) return { frames, torn: start }
    frames.push({ start, end: off })
    start = off
  }
  return { frames }
}

function readEvents(file) {
  const buf = fs.readFileSync(file)
  const { frames, torn } = scanFrames(buf)
  const events = []
  for (const { start, end } of frames) {
    const text = zlib.zstdDecompressSync(buf.subarray(start, end)).toString('utf8')
    for (const line of text.split('\n')) if (line.trim() !== '') events.push(JSON.parse(line))
  }
  return { events, frames: frames.length, torn, bytes: buf.length }
}

function newestLog() {
  const root = path.join(os.homedir(), '.dsh', 'sessions')
  const found = []
  for (const ws of fs.readdirSync(root)) {
    const dir = path.join(root, ws)
    if (!fs.statSync(dir).isDirectory()) continue
    for (const session of fs.readdirSync(dir)) {
      const d = path.join(dir, session)
      if (!fs.statSync(d).isDirectory()) continue
      const f = fs.readdirSync(d).find(n => /^session.*\.jsonl(\.zstd)?$/.test(n))
      if (f) found.push({ file: path.join(d, f), mtime: fs.statSync(path.join(d, f)).mtimeMs })
    }
  }
  found.sort((a, b) => b.mtime - a.mtime)
  return found[0]?.file
}

const arg = process.argv.slice(2).find(a => !a.startsWith('--'))
const file = arg ? (fs.statSync(arg).isDirectory() ? newestLogIn(arg) : arg) : newestLog()
if (!file) throw new Error('no session log found')
const { events, frames, torn, bytes } = readEvents(file)

const calls = new Map()
for (const e of events) {
  if (e.type === 'tool/call') calls.set(e.data.callId, { name: e.data.name, at: e.time })
  if (e.type === 'tool/result') calls.delete(e.data.message.toolCallId)
}
const names = new Map()
for (const e of events) if (e.type === 'tool/call') names.set(e.data.callId, e.data.name)
// meta lives on the tool/result event (data.meta); message.meta only exists on older writers.
const metas = events.filter(e => e.type === 'tool/result' && (e.data.meta !== undefined || e.data.message.meta !== undefined))
  .map(e => ({ name: names.get(e.data.message.toolCallId) ?? '?', callId: e.data.message.toolCallId, metaBytes: Buffer.byteLength(JSON.stringify(e.data.meta ?? e.data.message.meta)) }))

// --grep=<text>: count raw occurrences (e.g. --grep=user-question-reply).
const grepArg = process.argv.find(a => a.startsWith('--grep='))?.slice('--grep='.length)
const raw = events.map(e => JSON.stringify(e)).join('\n')
const grepCount = grepArg === undefined ? undefined : raw.split(grepArg).length - 1

// Sources of user-authored messages; a plugin ask() must NOT produce user-question-reply.
const userMessageSources = {}
for (const e of events) {
  if (e.type !== 'user/message') continue
  const kind = e.data?.source?.kind ?? '(none)'
  userMessageSources[kind] = (userMessageSources[kind] ?? 0) + 1
}

console.log(JSON.stringify({
  file,
  bytes,
  frames,
  tornAt: torn ?? null,
  events: events.length,
  danglingToolCalls: [...calls.values()],
  metaSizes: metas.slice(-10),
  grep: grepArg === undefined ? undefined : { text: grepArg, hits: grepCount },
  userMessageSources,
}, null, 2))