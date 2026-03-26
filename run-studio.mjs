#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const root = __dirname
const pidFile = path.join(root, '.studio.pid')
const logFile = path.join(root, 'studio.log')
const buildHtmlCandidates = [
  path.join(root, 'public-studio', 'studio.html'),
  path.join(root, 'studio.html'),
]
const port = process.env.PORT || '3000'

function isRunning(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function ensurePortAvailable(portToCheck) {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        reject(new Error(`Port ${portToCheck} is already in use.`))
        return
      }
      reject(error)
    })
    server.once('listening', () => {
      server.close(() => resolve())
    })
    server.listen(portToCheck, '127.0.0.1')
  })
}

async function openBrowser(url) {
  const spawnDetached = (command, args) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' })
    child.on('error', () => {})
    child.unref()
  }

  const platform = process.platform
  if (platform === 'darwin') {
    spawnDetached('open', [url])
    return
  }
  if (platform === 'win32') {
    spawnDetached('cmd', ['/c', 'start', '', url])
    return
  }
  spawnDetached('xdg-open', [url])
}

async function main() {
  const hasBuild = buildHtmlCandidates.some((filepath) => fs.existsSync(filepath))
  if (!hasBuild) {
    console.error('Build not found. Run install-studio first.')
    process.exit(1)
  }

  if (fs.existsSync(pidFile)) {
    const existingPid = Number(fs.readFileSync(pidFile, 'utf8').trim())
    if (existingPid && isRunning(existingPid)) {
      console.log(`Studio is already running on PID ${existingPid}`)
      console.log(`Open http://localhost:${port}`)
      process.exit(0)
    }
    fs.rmSync(pidFile, { force: true })
  }

  await ensurePortAvailable(port)

  const logStream = fs.openSync(logFile, 'a')
  const child = spawn('node', ['server.studio.cjs'], {
    cwd: root,
    detached: true,
    stdio: ['ignore', logStream, logStream],
    env: { ...process.env, PORT: port, LOCAL_STUDIO_MODE: '1', LOCAL_STUDIO_ONLY: '1' },
  })

  fs.writeFileSync(pidFile, String(child.pid))
  child.unref()

  const url = `http://localhost:${port}`
  console.log(`Studio started on ${url}`)
  console.log(`PID: ${child.pid}`)
  console.log(`Log: ${logFile}`)

  setTimeout(() => {
    openBrowser(url).catch(() => {})
  }, 1200)
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
