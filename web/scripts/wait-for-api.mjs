import { setTimeout as delay } from 'node:timers/promises'

const pid = Number(process.argv[2])
const port = process.env.PORT || '8080'
const endpoint = `http://127.0.0.1:${port}/api/health`

function checkProcess() {
  try {
    process.kill(pid, 0)
  } catch {
    throw new Error('The Headroom API stopped during startup. Check the Go server output above.')
  }
}

async function waitForApi() {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    checkProcess()
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(400) }).catch(() => null)
    if (response?.ok && (await response.json().catch(() => null))?.ok === true) {
      checkProcess()
      return
    }
    await delay(100)
  }
  throw new Error(`The Headroom API did not respond at ${endpoint}.`)
}

try {
  await waitForApi()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
