import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseGitHubApk } from '../src/apkVersion.ts'

const repository = process.env.GITHUB_REPOSITORY
const token = process.env.GITHUB_TOKEN
const expectedBuild = Number(process.env.ANDROID_BUILD || 0)

if (!repository || !token) {
  throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN are required.')
}
if (!Number.isInteger(expectedBuild) || expectedBuild < 0 || expectedBuild > 2_100_000_000) {
  throw new Error('Invalid expected Android build.')
}

let latest

for (let attempt = 0; attempt < 6; attempt += 1) {
  const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'fitness-hub-pages-build',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    cache: 'no-store',
  })

  if (!response.ok) {
    throw new Error(`Latest Android release lookup failed with HTTP ${response.status}.`)
  }

  latest = parseGitHubApk(await response.json())
  if (latest && latest.build >= expectedBuild) {
    break
  }
  await new Promise((resolve) => setTimeout(resolve, 2000))
}

if (!latest) {
  throw new Error('Latest Android release metadata is malformed.')
}
if (latest.build < expectedBuild) {
  throw new Error(`Expected Android build ${expectedBuild}, but latest release is build ${latest.build}.`)
}

const target = path.join(process.cwd(), 'public', 'android-release.json')
await writeFile(target, `${JSON.stringify(latest)}\n`, 'utf8')
console.log(`Wrote Android build ${latest.build} metadata to ${target}`)
