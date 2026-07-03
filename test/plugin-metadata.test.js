import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';

import plugin from '../index.js';
import { PROVIDER_ID } from '../src/provider.js';

const ROOT = new URL('../', import.meta.url);

test('OpenClaw package metadata exposes only the Doubao realtime provider plugin', async () => {
  const pkg = JSON.parse(await readFile(new URL('package.json', ROOT), 'utf8'));

  assert.equal(pkg.name, 'openclaw-doubao-realtime');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.private, undefined);
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.main, './index.js');
  assert.equal(pkg.exports['.'].default, './index.js');
  assert.deepEqual(pkg.files, [
    '.env.example',
    'index.js',
    'LICENSE',
    'openclaw.plugin.json',
    'src/',
    'patches/',
    'README.md',
  ]);
  assert.deepEqual(pkg.openclaw.extensions, ['./index.js']);
  assert.deepEqual(pkg.openclaw.runtimeExtensions, ['./index.js']);
  assert.equal(pkg.openclaw.providers, undefined);
  assert.equal(pkg.openclaw.tools, undefined);
  assert.equal(pkg.openclaw.compat.pluginApi, '>=2026.6.8');
  assert.equal(pkg.openclaw.compat.minGatewayVersion, '2026.6.8');
  assert.equal(pkg.openclaw.build.openclawVersion, '2026.6.8');
  assert.equal(pkg.openclaw.build.pluginSdkVersion, '2026.6.8');
});

test('manifest and entrypoint are provider-only and aligned', async () => {
  const manifest = JSON.parse(await readFile(new URL('openclaw.plugin.json', ROOT), 'utf8'));

  assert.equal(plugin.id, 'doubao-realtime');
  assert.equal(plugin.name, 'Doubao Realtime');
  assert.equal(manifest.id, 'doubao-realtime');
  assert.equal(manifest.name, 'Doubao Realtime');
  assert.equal(manifest.providers, undefined);
  assert.deepEqual(manifest.setup.providers.map((entry) => entry.id), [PROVIDER_ID]);
  assert.deepEqual(manifest.contracts.realtimeVoiceProviders, [PROVIDER_ID]);
  assert.equal(manifest.contracts.tools, undefined);
  assert.equal(manifest.skills, undefined);
  assert.equal(manifest.activation.onStartup, true);
  assert.equal(manifest.enabledByDefault, true);
});

test('native picker patch artifact is published with the plugin', async () => {
  const patch = await readFile(new URL('patches/openclaw-realtime-provider-catalog.patch', ROOT), 'utf8');

  assert.match(patch, /diff --git a\/src\/plugins\/types\.ts/);
  assert.match(patch, /diff --git a\/src\/gateway\/server-methods\/talk\.ts/);
  assert.match(patch, /diff --git a\/ui\/src\/ui\/views\/chat\.ts/);
  assert.match(patch, /diff --git a\/apps\/ios\/Sources\/Voice\/TalkModeGatewayConfig\.swift/);
});

test('manifest config schema contains provider fields and no Telegram surface', async () => {
  const manifest = JSON.parse(await readFile(new URL('openclaw.plugin.json', ROOT), 'utf8'));
  const properties = manifest.configSchema.properties;

  for (const field of [
    'appId',
    'accessKey',
    'appKey',
    'resourceId',
    'url',
    'model',
    'speaker',
    'voice',
    'apiKey',
    'asrEndSmoothWindowMs',
    'endSmoothWindowMs',
    'end_smooth_window_ms',
    'tts2Model',
    'tts20Model',
    'tts_2_0_model',
    'tts_2.0_model',
    'speechRate',
    'loudnessRate',
    'emotionTagging',
  ]) {
    assert.ok(properties[field], `missing provider config ${field}`);
  }

  for (const forbidden of [
    'telegramBotToken',
    'telegramChatId',
    'telegramAccountId',
    'telegramMirrorReplies',
    'callProfiles',
    'publicBaseUrl',
    'configFile',
  ]) {
    assert.equal(properties[forbidden], undefined, `unexpected Telegram config ${forbidden}`);
  }
});

test('manifest marks credential fields as sensitive', async () => {
  const manifest = JSON.parse(await readFile(new URL('openclaw.plugin.json', ROOT), 'utf8'));

  assert.equal(manifest.uiHints.accessKey.sensitive, true);
  assert.equal(manifest.uiHints.apiKey.sensitive, true);
  assert.equal(manifest.uiHints.appKey.sensitive, true);
  assert.equal(manifest.uiHints['emotionTagging.apiKey'].sensitive, true);
});

test('publishable package files do not contain local paths or literal credentials', async () => {
  const pkg = JSON.parse(await readFile(new URL('package.json', ROOT), 'utf8'));
  const files = await expandPackageFiles(pkg.files);
  const forbidden = [
    [/\/home\/[^/\s]+/, 'local home path'],
    [/\.openclaw/, 'local OpenClaw workspace path'],
    [/AccessKeyID|SecretAccessKey|Access Token|Secret Key/, 'credential label'],
    [/AKLT[A-Za-z0-9]+/, 'Volcengine IAM access key id'],
    [/VOLCENGINE_REALTIME_(?:ACCESS_KEY|APP_KEY)=["']?[^"'<\s]+/, 'literal Volcengine credential assignment'],
    [/DASHSCOPE_API_KEY=["']?[^"'<\s]+/, 'literal DashScope credential assignment'],
  ];

  for (const file of files) {
    const content = await readFile(new URL(file, ROOT), 'utf8');
    for (const [pattern, label] of forbidden) {
      assert.doesNotMatch(content, pattern, `${file} contains ${label}`);
    }
  }
});

async function expandPackageFiles(entries) {
  const files = new Set(['package.json']);
  for (const entry of entries) {
    await addPackageEntry(files, entry);
  }
  return [...files].sort();
}

async function addPackageEntry(files, entry) {
  const relative = entry.replace(/\/+$/, '');
  const info = await stat(new URL(relative, ROOT));
  if (info.isDirectory()) {
    for (const child of await readdir(new URL(relative, ROOT))) {
      await addPackageEntry(files, `${relative}/${child}`);
    }
    return;
  }
  files.add(relative);
}
