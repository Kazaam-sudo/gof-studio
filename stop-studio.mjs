#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const root = path.resolve(__dirname, '..')
const pidFile = path.join(root, '.studio.pid')

if (!fs.existsSync(pidFile)) {
  console.log('Studio is not running.')
  process.exit(0)
}

const pid = Number(fs.readFileSync(pidFile, 'utf8').trim())

try {
  process.kill(pid)
  console.log(`Stopped Studio process ${pid}`)
} catch {
  console.log(`Studio process ${pid} was not running`)
}

fs.rmSync(pidFile, { force: true })
