const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const tools = import('../scripts/build-mac-app.mjs')

const config = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://projectref.supabase.co',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_abcdefghijklmnopqrstuv',
  NEXT_PUBLIC_ENABLE_PUBLIC_LAYER: 'true',
}
const jwt = payload => `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`

test('personal config accepts only public project credentials', async () => {
  const { validatePublicConfig } = await tools
  assert.deepEqual(validatePublicConfig(config), config)
  assert.equal(validatePublicConfig({ ...config, NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt({ role: 'anon', ref: 'projectref' }) }).NEXT_PUBLIC_SUPABASE_URL, config.NEXT_PUBLIC_SUPABASE_URL)
  for (const key of ['sb_secret_abcdefghijklmnopqrstuv', jwt({ role: 'service_role' }), jwt({ role: 'authenticated' }), 'not-a-key']) {
    assert.throws(() => validatePublicConfig({ ...config, NEXT_PUBLIC_SUPABASE_ANON_KEY: key }), /public|publishable|privileged/)
  }
  assert.throws(() => validatePublicConfig({ ...config, SUPABASE_SERVICE_KEY: 'never-package-this' }), /Only public/)
  assert.throws(() => validatePublicConfig({ ...config, NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt({ role: 'anon', ref: 'other-project' }) }), /different Supabase project/)
})

test('project URL cannot redirect credentials or use plaintext connections', async () => {
  const { validatePublicConfig } = await tools
  for (const url of ['http://projectref.supabase.co', 'https://projectref.supabase.co.attacker.test', 'https://user:pass@projectref.supabase.co', 'https://projectref.supabase.co/rest/v1', 'https://projectref.supabase.co?x=1', 'https://projectref.supabase.co:8080']) {
    assert.throws(() => validatePublicConfig({ ...config, NEXT_PUBLIC_SUPABASE_URL: url }), /HTTPS Supabase|origin/)
  }
  assert.throws(() => validatePublicConfig({ ...config, NEXT_PUBLIC_ENABLE_PUBLIC_LAYER: true }), /string "true"/)
})

test('build environment excludes inherited credentials and Node injection options', async () => {
  const { buildEnvironment } = await tools
  const env = buildEnvironment(config, { HOME: '/tmp/home', PATH: '/unsafe', SUPABASE_SERVICE_KEY: 'private', FUNCTION_SECRET: 'private', NODE_OPTIONS: '--require attack.cjs', NEXT_PUBLIC_OTHER_SECRET: 'private' }, '/opt/node/bin/node')
  assert.equal(env.HOME, '/tmp/home')
  assert.equal(env.PATH, '/opt/node/bin:/usr/bin:/bin:/usr/sbin:/sbin')
  assert.equal(env.VECTOR_DESKTOP_BUILD, 'true')
  for (const key of ['SUPABASE_SERVICE_KEY', 'FUNCTION_SECRET', 'NODE_OPTIONS', 'NEXT_PUBLIC_OTHER_SECRET']) assert.equal(env[key], undefined)
})

test('disk environment files are rejected before Next can load them', async () => {
  const { assertNoEnvFiles } = await tools
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vectorwa-env-test-'))
  try {
    assert.doesNotThrow(() => assertNoEnvFiles(directory))
    fs.writeFileSync(path.join(directory, '.env.production.local'), 'SUPABASE_SERVICE_KEY=private')
    assert.throws(() => assertNoEnvFiles(directory), /Move these app environment files/)
  } finally { fs.rmSync(directory, { recursive: true, force: true }) }
})
