import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fetchLatestApk, parseBuild, parseCachedLatestApk, parseLatestApk } from '../src/apkVersion.ts'
import { isDownloadedBuildInstallable, nextDisplayedDownloadProgress } from '../src/appUpdateLogic.ts'

test('Android release build numbers parse from CI tags and names', () => {
  assert.equal(parseBuild('android-v123'), 123)
  assert.equal(parseBuild('Android APK build 456'), 456)
  assert.equal(parseBuild('android-current'), null)
  assert.equal(parseBuild(null), null)
})

test('cached Android release metadata is accepted only when complete and valid', () => {
  assert.deepEqual(parseCachedLatestApk('{"build":123,"publishedAt":500}'), { build: 123, publishedAt: 500 })
  assert.equal(parseCachedLatestApk('{"build":null,"publishedAt":null}'), null)
  assert.equal(parseCachedLatestApk('{"build":0,"publishedAt":500}'), null)
  assert.equal(parseCachedLatestApk('{"build":123}'), null)
  assert.equal(parseCachedLatestApk('not-json'), null)
})

test('deployed Android release metadata requires a complete positive build', () => {
  assert.deepEqual(parseLatestApk({ build: 57, publishedAt: 500 }), { build: 57, publishedAt: 500 })
  assert.equal(parseLatestApk({ build: null, publishedAt: 500 }), null)
  assert.equal(parseLatestApk({ build: 0, publishedAt: 500 }), null)
  assert.equal(parseLatestApk({ build: 57, publishedAt: null }), null)
  assert.equal(parseLatestApk('not-json'), null)
})

test('release metadata preserves the exact APK digest and rejects damaged digests', () => {
  const release = { build: 82, publishedAt: 500, sha256: 'a1'.repeat(32) }
  assert.deepEqual(parseLatestApk(release), release)
  assert.deepEqual(parseCachedLatestApk(JSON.stringify(release)), release)
  assert.equal(parseLatestApk({ ...release, sha256: 'x'.repeat(64) }), null)
  assert.equal(parseLatestApk({ ...release, sha256: '' }), null)
  assert.equal(parseLatestApk({ ...release, build: 2 ** 32 }), null)
})

test('release notes survive offline use and malformed copy cannot hide a valid APK', () => {
  const apk = { build: 83, publishedAt: 500, sha256: 'a1'.repeat(32) }
  const release = { ...apk, notes: 'Updates download on Wi-Fi. You choose when to install.' }
  assert.deepEqual(parseCachedLatestApk(JSON.stringify(release)), release)
  for (const notes of [42, {}, '', ' ', 'x'.repeat(181), '<b>Install</b>', '## Heading', 'A\nB', 'a\u202eb']) {
    assert.deepEqual(parseLatestApk({ ...apk, notes }), apk)
  }
})

test('GitHub fallback reads only the marked paragraph for the official Android tag', async t => {
  const apk = { build: 83, publishedAt: 500, sha256: 'ab'.repeat(32) }
  const { after, text: notes } = JSON.parse(readFileSync('android/release-note.json', 'utf8'))
  assert.match(after, /^android-v[1-9]\d*$/)
  assert.ok(notes)
  const release = {
    tag_name: 'android-v83', name: 'Android APK build 83', published_at: new Date(500).toISOString(),
    assets: [{ name: 'app-debug.apk', digest: 'sha256:' + apk.sha256 }],
    body: "## What's new in Android build 83\r\n\r\n" + notes + '\r\n\r\nCommit: internal details',
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json(release))
  assert.deepEqual(await fetchLatestApk(), { ...apk, notes })
  release.body = release.body.replace('build 83', 'build 82')
  assert.deepEqual(await fetchLatestApk(), apk)
  release.body = 'Fitness Hub Android debug build 83.\n\nChange: internal details'
  assert.deepEqual(await fetchLatestApk(), apk)
  release.tag_name = 'unrelated-v83'
  assert.equal(await fetchLatestApk(), null)
})

test('the Android tile never offers an installed or older APK as an update', () => {
  assert.equal(isDownloadedBuildInstallable({ status: 'ready', build: 11 }, 11, 12), false)
  assert.equal(isDownloadedBuildInstallable({ status: 'ready', build: 12 }, 12, 12), false)
  assert.equal(isDownloadedBuildInstallable({ status: 'ready', build: 12 }, null, 12), false)
})

test('only the latest downloaded Android build can be installed as an update', () => {
  assert.equal(isDownloadedBuildInstallable({ status: 'ready', build: 12 }, 12, 11), true)
  assert.equal(isDownloadedBuildInstallable({ status: 'permission-required', build: 12 }, 12, 11), true)
  assert.equal(isDownloadedBuildInstallable({ status: 'ready', build: 11 }, 12, 11), false)
  assert.equal(isDownloadedBuildInstallable({ status: 'ready' }, 12, 11), false)
  assert.equal(isDownloadedBuildInstallable({ status: 'downloading', build: 12 }, 12, 11), false)
  assert.equal(isDownloadedBuildInstallable({ status: 'ready', build: 13 }, null, 12), true)
  assert.equal(isDownloadedBuildInstallable({ status: 'ready', build: 11 }, null, 12), false)
  assert.equal(isDownloadedBuildInstallable({ status: 'ready', build: 12 }, null, null), false)
})

test('displayed download progress advances smoothly without exceeding real progress', () => {
  assert.equal(nextDisplayedDownloadProgress(0, 100), 4)
  assert.equal(nextDisplayedDownloadProgress(20, 100), 24)
  assert.equal(nextDisplayedDownloadProgress(20, 22), 22)
  assert.equal(nextDisplayedDownloadProgress(80, 75), 80)
  assert.equal(nextDisplayedDownloadProgress(-5, 150), 4)
})
